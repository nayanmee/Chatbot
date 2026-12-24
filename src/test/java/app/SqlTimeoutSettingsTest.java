package app;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import static org.junit.jupiter.api.Assertions.*;

class SqlTimeoutSettingsTest {
    @TempDir Path dir;
    private final ProviderModel model = new ProviderModel(null, 2, (request, stream) -> {
        throw new AssertionError("Settings must never call the model");
    });

    @AfterEach void stop() { model.close(); }

    private RunStore store() { return new RunStore(dir.resolve("history.db").toString()); }

    private WorkspaceSettings open(String timeout) {
        var env = new StandardEnvironment();
        var sources = env.getPropertySources();
        sources.remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
        sources.remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
        if (timeout != null)
            sources.addFirst(new MapPropertySource("test", Map.of("SQL_TIMEOUT_SECONDS", timeout)));
        return new WorkspaceSettings(store(), model, env);
    }

    private int save(WorkspaceSettings settings, Object timeout) {
        var current = settings.get();
        var fields = new ObjectMapper().convertValue(current.values(), new TypeReference<Map<String,Object>>() {});
        fields.put("sqlTimeoutSeconds", timeout);
        return settings.save(Map.of("version", current.version(), "values", fields)).getStatusCode().value();
    }

    @Test void migratesLegacySettingsWithoutLosingOverrides() {
        var db = store().db;
        db.execute("""
            CREATE TABLE workspace_settings(
              id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL,
              model_limit INTEGER, max_calls INTEGER, upload_mb INTEGER,
              max_columns INTEGER, compact_tokens INTEGER, recent_turns INTEGER)
            """);
        db.update("INSERT INTO workspace_settings VALUES(1,9,3,12,-1,700,9000,4)");
        var migrated = open("15");
        assertEquals(9, migrated.get().version());
        assertEquals(new WorkspaceSettings.Values(3,12,-1,700,9000,4,15), migrated.values());
        assertNull(db.queryForObject("SELECT sql_timeout_seconds FROM workspace_settings", Integer.class));
        assertEquals(migrated.get(), open("15").get());
        assertEquals(200, save(migrated, 30));
        var restarted = open("10");
        assertEquals(10, restarted.get().version());
        assertEquals(new WorkspaceSettings.Values(3,12,-1,700,9000,4,30), restarted.values());
    }

    @Test void rejectsInvalidTimeoutsAtomically() {
        var settings = open(null);
        var initial = settings.get();
        for (Object invalid : new Object[]{0, -1, 61, 1.5, "20", null}) {
            assertEquals(400, save(settings, invalid));
            assertEquals(initial, settings.get());
        }
        assertThrows(IllegalArgumentException.class, () -> open("61"));
        assertEquals(initial, open(null).get());
    }

    @Test void timeoutPersistsAndResetFollowsEnvironment() {
        var settings = open(null);
        assertEquals(20, settings.values().sqlTimeoutSeconds());
        assertEquals(new WorkspaceSettings.Range(1,60), settings.get().bounds().get("sqlTimeoutSeconds"));
        var stale = open(null);
        assertEquals(200, save(settings, 60));
        assertEquals(409, save(stale, 5));
        var restarted = open("1");
        assertEquals(60, restarted.values().sqlTimeoutSeconds());
        assertEquals(1, restarted.get().defaults().sqlTimeoutSeconds());
        assertEquals(200, save(restarted, restarted.get().defaults().sqlTimeoutSeconds()));
        assertEquals(1, restarted.values().sqlTimeoutSeconds());
        var reset = open("17");
        assertEquals(17, reset.values().sqlTimeoutSeconds());
        assertEquals(2, reset.get().version());
    }
}
