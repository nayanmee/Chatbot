package app;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.adk.models.chat.ChatCompletionsClient;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.sql.DriverManager;
import java.util.*;
import java.util.concurrent.*;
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
        return send(multipart(file, "datasets", null), status);
    }

    private HttpRequest multipart(Path file, String route, String revision) throws Exception {
        String field = revision == null ? "" :
            "--strand\r\nContent-Disposition: form-data; name=\"revision\"\r\n\r\n" + revision + "\r\n";
        String start = "--strand\r\nContent-Disposition: form-data; name=\"file\"; filename=\""
            + file.getFileName() + "\"\r\nContent-Type: application/octet-stream\r\n\r\n";
        return HttpRequest.newBuilder(api.resolve(route))
            .header("Content-Type", "multipart/form-data; boundary=strand")
            .POST(concat(ofString(field + start), ofFile(file), ofString("\r\n--strand--\r\n"))).build();
    }

    private HttpRequest update(JsonNode dataset, Path file) throws Exception {
        return multipart(file, "datasets/" + dataset.get("id").asText() + "/update",
            dataset.get("revision").asText());
    }

    private Path sample(String name, int value) throws Exception {
        Path path = dir.resolve(name);
        try (var db = DriverManager.getConnection("jdbc:sqlite:" + path);
             var statement = db.createStatement()) {
            statement.execute("CREATE TABLE orders(id INTEGER, total INTEGER)");
            statement.execute("INSERT INTO orders VALUES(1," + value + ")");
        }
        return path;
    }

    @Test void updateKeepsIdentityAndRejectsUnsafeReplacements() throws Exception {
        Path original = sample("sales.db", 1);
        JsonNode first = upload(original, 200), second = upload(original, 200);
        String id = first.get("id").asText();
        Path stored = dir.resolve("datasets/" + id + ".db");
        Path changed = sample("new-sales.sqlite", 2);
        send(multipart(changed, "datasets/support/update", "demo"), 409);
        send(multipart(changed, "datasets/missing/update", "missing"), 404);
        send(multipart(changed, "datasets/" + id + "/update", null), 400);
        send(update(first, Files.writeString(dir.resolve("bad.db"), "invalid")), 400);
        configure(1,1);
        send(update(first, changed), 400);
        configure(1,2);
        send(update(first, Files.write(dir.resolve("large.db"),new byte[1_048_577])), 413);
        Path journal = Files.createFile(Path.of(stored + "-wal"));
        send(update(first, changed), 409);
        Files.delete(journal);
        assertEquals(-1, Files.mismatch(original, stored));
        assertEquals(first, get("datasets").get(1));
        JsonNode updated = send(update(first, changed), 200);
        assertEquals(id, updated.get("id").asText());
        assertEquals("sales.db", updated.get("name").asText());
        assertNotEquals(first.get("revision"), updated.get("revision"));
        send(update(first, original), 409);
        assertEquals(-1, Files.mismatch(changed, stored));
        assertEquals(-1, Files.mismatch(original, dir.resolve("datasets/" + second.get("id").asText() + ".db")));
        assertEquals(3, get("datasets").size());
        try (var files = Files.list(stored.getParent())) {
            assertEquals(2, files.count(), "No staged files or historical database copies");
        }
    }

    @Test void updatesRespectWebCliAndPendingRunsOnlyOnTheTargetDataset() throws Exception {
        Path file = sample("orders.db", 1), changed = sample("new.db", 2);
        var target = upload(file,200);
        var other = upload(file,200);
        var chat = server.getBean(Datasets.class).bind(target.get("id").asText()).chatId();
        var store = server.getBean(RunStore.class);
        var web = store.accept(new RunStore.Request(UUID.randomUUID(),chat,"Total?",null,RunStore.Source.WEB)).run();
        send(update(target, changed),409);
        assertTrue(store.start(web.id()));
        send(update(target, changed),409);
        send(update(other, changed),200);
        store.finish(web.id(),"1",null);
        var saved = store.save(chat,web.question(),web.id());
        var req = new RunStore.Request(UUID.randomUUID(),null,null,saved.id(),RunStore.Source.CLI);
        var cli = store.accept(req).run();
        assertTrue(store.start(cli.id()));
        store.memory.pause(cli.id(), new Memory.Prompt("call","Which field?",List.of()),
            store.memory.begin(cli.id(),"TOOL","ask_user",""));
        assertTrue(send(update(target,changed),409).path("error").asText().contains("active runs"));
        store.memory.reply(cli.id(),"call","total");
        send(update(target, changed),409);
        assertTrue(store.start(cli.id()));
        store.finish(cli.id(),"1",null);
        var history = store.snapshot(cli.id());
        send(update(target, changed),200);
        assertFalse(store.accept(req).fresh());
        assertEquals(history, store.snapshot(cli.id()));
        assertEquals(saved, store.questions().getFirst());
    }

    @Test void competingUpdatesCannotOverwriteTheWinner() throws Exception {
        var target = upload(sample("orders.db",1),200);
        Path a = sample("a.sqlite",2), b = sample("b.sqlite",3);
        var first = http.sendAsync(update(target,a), HttpResponse.BodyHandlers.ofString());
        var second = http.sendAsync(update(target,b), HttpResponse.BodyHandlers.ofString());
        var one = first.get(10,TimeUnit.SECONDS);
        var two = second.get(10,TimeUnit.SECONDS);
        assertEquals(Set.of(200,409), new HashSet<>(List.of(one.statusCode(),two.statusCode())));
        Path winner = one.statusCode() == 200 ? a : b;
        assertEquals(-1, Files.mismatch(winner, dir.resolve("datasets/" + target.get("id").asText() + ".db")));
        assertEquals(json.readTree((one.statusCode()==200 ? one : two).body()), get("datasets").get(1));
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
