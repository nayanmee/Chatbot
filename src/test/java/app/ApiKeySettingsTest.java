package app;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.*;
import javax.net.ssl.SSLSession;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.server.servlet.context.ServletWebServerApplicationContext;
import static org.junit.jupiter.api.Assertions.*;

@Timeout(40)
class ApiKeySettingsTest {
    private static final String KEYS = "settings/api-key";
    private static final String MARKER = "synthetic_settings_";
    private static final String SAVED = MARKER + "valid";
    private static final String ENV = MARKER + "environment";
    private static final String INVALID = MARKER + "invalid";
    private static final String OUTAGE = MARKER + "unavailable";
    private static final ObjectMapper json = new ObjectMapper();
    private static final HttpClient client = HttpClient.newHttpClient();
    @TempDir Path dir;
    private ServletWebServerApplicationContext server;
    private URI api;

    // Simulate provider errors that echo credentials. No completion client is injected.
    private final ModelCatalog.Lookup lookup = key -> {
        if (INVALID.equals(key))
            return new Reply(403, "{\"error\":{\"code\":\"invalid_api_key_error\",\"message\":\"Rejected " + key + "\"}}");
        if ((MARKER + "denied").equals(key)) return new Reply(403, "{\"error\":{\"code\":\"access_denied\"}}");
        if ((MARKER + "limited").equals(key)) return new Reply(429, "");
        if ((MARKER + "empty").equals(key)) return new Reply(200, "{\"data\":[]}");
        if (OUTAGE.equals(key)) throw new IOException("Unavailable for " + key);
        int window = switch (key) {
            case SAVED -> 131072;
            case ENV -> 65536;
            default -> throw new AssertionError("Unexpected catalog credential");
        };
        return new Reply(200, """
            {"data":[{"id":"%s","context_length":%d}]}
            """.formatted(ProviderModel.MODEL_ID, window));
    };

    private record Reply(int statusCode, String body) implements HttpResponse<String> {
        public HttpRequest request() { throw new UnsupportedOperationException(); }
        public Optional<HttpResponse<String>> previousResponse() { return Optional.empty(); }
        public HttpHeaders headers() { return HttpHeaders.of(Map.of(), (name, value) -> true); }
        public Optional<SSLSession> sslSession() { return Optional.empty(); }
        public URI uri() { return URI.create("http://127.0.0.1/"); }
        public HttpClient.Version version() { return HttpClient.Version.HTTP_1_1; }
    }

    private void boot(String environmentKey) {
        server = (ServletWebServerApplicationContext) new SpringApplicationBuilder(Application.class)
            .profiles("offline").initializers(ctx -> ctx.getBeanFactory().registerSingleton("testLookup", lookup))
            .run("--server.port=0", "--server.address=127.0.0.1", "--spring.main.banner-mode=off",
                "--logging.level.root=WARN", "--RUN_DB=" + dir.resolve("history.db"),
                "--STRAND_API_KEY=" + environmentKey);
        api = URI.create("http://127.0.0.1:" + server.getWebServer().getPort() + "/api/");
    }

    @AfterEach void stop() { if (server != null) server.close(); }

    private Path keyFile() { return dir.resolve("history.db.sarvam-key"); }

    private JsonNode send(HttpRequest.Builder request, int status) throws Exception {
        var response = client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        assertFalse(response.body().contains(MARKER), "Response exposed a credential");
        assertFalse(response.headers().toString().contains(MARKER), "Header exposed a credential");
        assertEquals(status, response.statusCode());
        return json.readTree(response.body());
    }

    private JsonNode get(String path) throws Exception {
        return send(HttpRequest.newBuilder(api.resolve(path)).GET(), 200);
    }

    private JsonNode post(String path, Map<String, ?> fields, int status) throws Exception {
        return send(HttpRequest.newBuilder(api.resolve(path)).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(fields))), status);
    }

    private JsonNode save(String key, String revision, int status) throws Exception {
        return post(KEYS, Map.of("apiKey", key, "revision", revision), status);
    }

    private JsonNode remove(String revision, int status) throws Exception {
        return send(HttpRequest.newBuilder(api.resolve(KEYS)).header("If-Match", revision).DELETE(), status);
    }

    private String checkStatus(JsonNode state, String source, boolean hasEnvironment) {
        assertEquals(source, state.required("source").asText());
        assertEquals(!source.equals("none"), state.required("configured").booleanValue());
        assertEquals(hasEnvironment, state.required("hasEnvironment").booleanValue());
        String revision = state.required("revision").textValue();
        assertNotNull(revision);
        assertFalse(revision.isBlank());
        return revision;
    }

    @Test void keylessStartBlocksNewRuns() throws Exception {
        boot("");
        String revision = checkStatus(get(KEYS), "none", false);
        save(INVALID, revision, 400);
        save("   ", revision, 400);
        save("invalid\r\nheader", revision, 400);
        assertFalse(Files.exists(keyFile()));
        assertEquals(revision, checkStatus(get(KEYS), "none", false));
        post("runs", Map.of("requestId", UUID.randomUUID(), "chatId", UUID.randomUUID(),
            "question", "Count tickets", "source", "WEB"), 428);
        assertEquals(json.createArrayNode(), get("runs"));
        // A request already accepted before key removal must still resolve by UUID.
        var db = server.getBean(RunStore.class);
        var req = new RunStore.Request(UUID.randomUUID(), UUID.randomUUID(), "Count tickets", null, RunStore.Source.WEB);
        var run = db.accept(req).run();
        assertTrue(db.start(run.id()));
        db.finish(run.id(), "1200", null);
        var recovered = post("runs", Map.of("requestId", req.requestId(), "chatId", req.chatId(),
            "question", req.question(), "source", "WEB"), 200);
        assertEquals(run.id().toString(), recovered.required("id").asText());
        assertEquals(1, get("runs").size());
    }

    @Test void verificationProtectsExistingKeyAndRejectsStaleChanges() throws Exception {
        boot("");
        String initial = checkStatus(get(KEYS), "none", false);
        var saved = save(SAVED, initial, 200);
        String current = checkStatus(saved, "saved", false);
        assertNotEquals(initial, current);
        assertEquals(131072, get("model").required("contextLength").intValue());
        byte[] original = Files.readAllBytes(keyFile());
        var keys = server.getBean(ApiKeySettings.class);
        var active = keys.client();
        assertNotNull(active);
        save(INVALID, current, 400);
        save(MARKER + "denied", current, 403);
        save(MARKER + "limited", current, 429);
        save(MARKER + "empty", current, 503);
        save(OUTAGE, current, 503);
        save(ENV, initial, 409);
        remove(initial, 409);
        assertArrayEquals(original, Files.readAllBytes(keyFile()));
        assertEquals(saved, get(KEYS));
        assertSame(active, keys.client());
        assertEquals(131072, get("model").required("contextLength").intValue());
        checkStatus(remove(current, 200), "none", false);
        assertNull(keys.client());
        assertFalse(Files.exists(keyFile()));
    }

    @Test void savedKeySurvivesRestartAndRemovalRestoresEnvironment() throws Exception {
        boot(ENV);
        String revision = checkStatus(get(KEYS), "environment", true);
        assertEquals(65536, get("model").required("contextLength").intValue());
        var keys = server.getBean(ApiKeySettings.class);
        var previous = keys.client();
        checkStatus(save(SAVED, revision, 200), "saved", true);
        assertNotSame(previous, keys.client());
        if (Files.getFileStore(keyFile()).supportsFileAttributeView("posix"))
            assertEquals(PosixFilePermissions.fromString("rw-------"), Files.getPosixFilePermissions(keyFile()));
        stop();
        boot(ENV);
        String persisted = checkStatus(get(KEYS), "saved", true);
        assertEquals(131072, get("model").required("contextLength").intValue());
        checkStatus(remove(persisted, 200), "environment", true);
        assertSame(server.getBean(ProviderModel.class).defaultClient, server.getBean(ApiKeySettings.class).client());
        assertFalse(Files.exists(keyFile()));
        assertEquals(65536, get("model").required("contextLength").intValue());
    }
}
