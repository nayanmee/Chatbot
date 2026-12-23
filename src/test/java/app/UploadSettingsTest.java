package app;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.adk.models.chat.ChatCompletionsClient;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.sql.DriverManager;
import java.util.Map;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.server.servlet.context.ServletWebServerApplicationContext;
import static java.net.http.HttpRequest.BodyPublishers.*;
import static org.junit.jupiter.api.Assertions.*;

@Timeout(40)
class UploadSettingsTest {
    private static final ObjectMapper json = new ObjectMapper();
    private static final HttpClient http = HttpClient.newHttpClient();
    @TempDir Path dir;
    private ServletWebServerApplicationContext server;
    private URI api;

    @BeforeEach void start() {
        ChatCompletionsClient fake = (request, stream) -> {
            throw new AssertionError("Uploading datasets must not call the model");
        };
        server = (ServletWebServerApplicationContext) new SpringApplicationBuilder(Application.class)
            .profiles("offline").initializers(ctx -> ctx.getBeanFactory().registerSingleton("fake", fake))
            .run("--server.address=127.0.0.1", "--server.port=0", "--spring.main.banner-mode=off",
                 "--logging.level.root=WARN", "--RUN_DB=" + dir.resolve("history.db"),
                 "--DATASET_ROOT=" + dir.resolve("datasets"), "--UPLOAD_MB=32", "--MAX_COLUMNS=500");
        api = URI.create("http://127.0.0.1:" + server.getWebServer().getPort() + "/api/");
    }

    @AfterEach void stop() { if (server != null) server.close(); }

    private JsonNode send(HttpRequest request, int status) throws Exception {
        var response = http.send(request, HttpResponse.BodyHandlers.ofString());
        assertEquals(status, response.statusCode(), response.body());
        return json.readTree(response.body());
    }

    private JsonNode get(String route) throws Exception {
        return send(HttpRequest.newBuilder(api.resolve(route)).GET().build(), 200);
    }

    private void configure(int mb, int columns) throws Exception {
        var current = get("settings");
        var values = (ObjectNode) current.get("values");
        values.put("uploadMb", mb).put("maxColumns", columns);
        var changes = Map.of("version", current.get("version"), "values", values);
        send(HttpRequest.newBuilder(api.resolve("settings")).header("Content-Type", "application/json")
            .POST(ofString(json.writeValueAsString(changes))).build(), 200);
    }

    private JsonNode upload(Path file, int status) throws Exception {
        String start = "--strand\r\nContent-Disposition: form-data; name=\"file\"; filename=\""
            + file.getFileName() + "\"\r\nContent-Type: application/octet-stream\r\n\r\n";
        return send(HttpRequest.newBuilder(api.resolve("datasets"))
            .header("Content-Type", "multipart/form-data; boundary=strand")
            .POST(concat(ofString(start), ofFile(file), ofString("\r\n--strand--\r\n"))).build(), status);
    }

    @Test void uploadLimitsApplyToNewDatasetsOnly() throws Exception {
        Path file = dir.resolve("large.sqlite3");
        try (var db = DriverManager.getConnection("jdbc:sqlite:" + file);
             var statement = db.createStatement()) {
            statement.execute("CREATE TABLE media(id INTEGER, payload BLOB)");
            statement.execute("CREATE TABLE labels(id INTEGER, label TEXT)");
            statement.execute("INSERT INTO media VALUES (1, zeroblob(33554432))");
        }
        assertTrue(Files.size(file) > 32L * 1024 * 1024);
        assertTrue(upload(file, 413).path("error").asText().contains("32 MB"));
        configure(1024, 4);
        String id = upload(file, 200).get("id").asText();
        configure(33, 3);
        assertTrue(upload(file, 400).path("error").asText().contains("3 columns"));
        configure(1, 3);
        assertTrue(upload(file, 413).path("error").asText().contains("1 MB"));
        assertEquals(4, get("datasets/" + id + "/schema").size());
        assertEquals(2, get("datasets").size());
        try (var files = Files.list(dir.resolve("datasets"))) {
            assertEquals(1, files.count(), "Failed uploads must leave no temporary files");
        }
    }

    @Test void diskOnlyModeAndStagingCapacity() throws Exception {
        assertEquals(500, UploadGuard.capacity(1000, 1000, true));
        assertEquals(800, UploadGuard.capacity(800, 1000, false));
        assertEquals(700, UploadGuard.capacity(1000, 700, false));
        configure(WorkspaceSettings.DISK_ONLY,500);
        assertEquals(-1, get("settings").at("/values/uploadMb").asInt());
        assertTrue(get("settings").at("/bounds/uploadMb/max").isNull());
        assertEquals(Long.MAX_VALUE,server.getBean(WorkspaceSettings.class).values().uploadBytes());
        Path file = dir.resolve("sample.db");
        try (var db = DriverManager.getConnection("jdbc:sqlite:" + file)) {
            db.createStatement().execute("CREATE TABLE sample(name TEXT)");
        }
        assertTrue(upload(file,200).has("id"));
    }

    @Test void invalidUploadsExplainWhatToChange() throws Exception {
        var name = upload(Files.createFile(dir.resolve("bad.txt")), 400);
        assertTrue(name.path("error").asText().contains(".sqlite3"));
        var empty = upload(Files.createFile(dir.resolve("empty.db")), 400);
        assertTrue(empty.path("error").asText().contains("readable table"));
        var invalid = upload(Files.writeString(dir.resolve("invalid.sqlite"), "Invalid SQLite content"), 400);
        assertTrue(invalid.path("error").asText().contains("standalone"));
        assertEquals(1, get("datasets").size());
    }
}
