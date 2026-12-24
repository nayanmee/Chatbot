package app;

import com.google.adk.models.chat.ChatCompletionsClient;
import java.io.IOException;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.core.env.Environment;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** One local workspace. Only status and an opaque concurrency token leave the server. */
@RestController
@RequestMapping("/api/settings/api-key")
final class ApiKeySettings {
    record Status(boolean configured, String source, String revision, boolean hasEnvironment) {}
    private record Active(Status status, ChatCompletionsClient client, ModelCatalog catalog) {}
    private final Path file;
    private final ProviderModel model;
    private final ModelCatalog.Lookup lookup;
    private final ModelCatalog environment;
    private final boolean offline;
    private volatile Active active;

    ApiKeySettings(Environment env, ProviderModel model, ObjectProvider<ModelCatalog.Lookup> lookups,
                   ObjectProvider<ChatCompletionsClient> providers) throws IOException {
        this.model = model;
        file = Path.of(env.getProperty("RUN_DB", "runs.db") + ".sarvam-key").toAbsolutePath();
        offline = providers.getIfAvailable() != null;
        lookup = lookups.getIfAvailable(() -> ModelCatalog::request);
        environment = new ModelCatalog(offline ? null : env.getProperty("STRAND_API_KEY"), lookup);
        active = fallback();
        if (!offline && Files.exists(file, LinkOption.NOFOLLOW_LINKS)) {
            if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS))
                throw new IOException("Expected a regular workspace key file");
            String key = Files.readString(file).strip();
            if (valid(key)) active = saved(key, new ModelCatalog(key, lookup));
        }
    }

    private Active fallback() {
        return new Active(status(model.defaultClient == null ? "none" : "environment"),
            model.defaultClient, environment);
    }

    private Active saved(String key, ModelCatalog catalog) {
        return new Active(status("saved"), model.clientFor(key), catalog);
    }

    private Status status(String source) {
        return new Status(!"none".equals(source), source, UUID.randomUUID().toString(),
            model.defaultClient != null);
    }

    ChatCompletionsClient client() { return active.client(); }
    ModelCatalog catalog() { return active.catalog(); }

    @GetMapping
    ResponseEntity<Status> get() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(active.status());
    }

    private static boolean valid(String key) {
        return !key.isEmpty() && key.length() <= 1024 && key.chars().allMatch(c -> c >= 33 && c <= 126);
    }

    // Only mutations serialize. A slow verification never blocks a chat submission.
    @PostMapping(consumes = "application/json")
    synchronized ResponseEntity<Status> save(@RequestBody Map<String,Object> body) {
        if (!active.status().revision().equals(body.get("revision"))) return ResponseEntity.status(409).build();
        String key = body.get("apiKey") instanceof String s ? s.strip() : "";
        if (!valid(key)) return ResponseEntity.badRequest().build();
        if (offline) return ResponseEntity.status(503).build();
        var catalog = new ModelCatalog(key, lookup);
        int result = catalog.verify();
        if (result != 200) return ResponseEntity.status(result).build();
        var next = saved(key, catalog);
        try {
            var ownerOnly = PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"));
            Path temp = Files.createTempFile(file.getParent(), ".sarvam-key-", ".tmp", ownerOnly);
            try {
                Files.writeString(temp, key);
                Files.move(temp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(temp);
            }
        } catch (IOException | UnsupportedOperationException e) {
            return ResponseEntity.internalServerError().build();
        }
        active = next;
        return get();
    }

    @DeleteMapping
    synchronized ResponseEntity<Status> remove(@RequestHeader("If-Match") String revision) {
        if (!active.status().revision().equals(revision)) return ResponseEntity.status(409).build();
        if (!active.status().source().equals("saved")) return get();
        try {
            Files.deleteIfExists(file);
        } catch (IOException e) {
            return ResponseEntity.internalServerError().build();
        }
        active = fallback();
        return get();
    }
}
