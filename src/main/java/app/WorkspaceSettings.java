package app;

import java.util.Map;
import java.util.Set;
import org.springframework.core.env.Environment;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;

/** One local workspace. Publish an immutable snapshot only after SQLite commits. */
@RestController
@RequestMapping("/api/settings")
final class WorkspaceSettings {
    static final int MAX_COLUMNS = 2000;
    static final int DISK_ONLY = -1;

    record Range(int min, Integer max) {
        boolean accepts(Object value) {
            return value instanceof Integer n && n >= min && (max == null || n <= max);
        }
    }
    static final Map<String,Range> BOUNDS = Map.of(
        "modelLimit", new Range(1,16), "maxModelCalls", new Range(2,50),
        "uploadMb", new Range(1,null), "maxColumns", new Range(1,MAX_COLUMNS),
        "compactTokens", new Range(1,64000), "recentTurns", new Range(1,20),
        "sqlTimeoutSeconds", new Range(1,60));

    record Values(int modelLimit, int maxModelCalls, int uploadMb, int maxColumns,
                  int compactTokens, int recentTurns, int sqlTimeoutSeconds) {
        long uploadBytes() {
            return uploadMb == DISK_ONLY ? Long.MAX_VALUE : uploadMb * 1024L * 1024;
        }

        static Values parse(Map<?,?> fields) {
            if (!fields.keySet().equals(BOUNDS.keySet()) ||
                !BOUNDS.entrySet().stream().allMatch(e -> e.getValue().accepts(fields.get(e.getKey()))
                    || (e.getKey().equals("uploadMb") && Integer.valueOf(DISK_ONLY).equals(fields.get("uploadMb")))))
                throw new IllegalArgumentException("Expected all limits as whole numbers within range.");
            return new Values((int) fields.get("modelLimit"), (int) fields.get("maxModelCalls"),
                (int) fields.get("uploadMb"), (int) fields.get("maxColumns"),
                (int) fields.get("compactTokens"), (int) fields.get("recentTurns"),
                (int) fields.get("sqlTimeoutSeconds"));
        }
    }
    record Snapshot(int version, Values values, Values defaults, Map<String,Range> bounds) {}

    private final JdbcTemplate db;
    private final ProviderModel model;
    private final Values defaults;
    private volatile Snapshot current;

    WorkspaceSettings(RunStore store, ProviderModel model, Environment env) {
        this.db = store.db;
        this.model = model;
        defaults = Values.parse(Map.of(
            "modelLimit", env.getProperty("MODEL_LIMIT", Integer.class, 2),
            "maxModelCalls", env.getProperty("MAX_MODEL_CALLS", Integer.class, 10),
            "uploadMb", env.getProperty("UPLOAD_MB", Integer.class, 32),
            "maxColumns", env.getProperty("MAX_COLUMNS", Integer.class, 500),
            "compactTokens", env.getProperty("COMPACT_TOKENS", Integer.class, 8000),
            "recentTurns", env.getProperty("RECENT_TURNS", Integer.class, 2),
            "sqlTimeoutSeconds", env.getProperty("SQL_TIMEOUT_SECONDS", Integer.class, 20)));
        // NULL means follow deployment defaults, even if the operator later changes them.
        db.execute("""
            CREATE TABLE IF NOT EXISTS workspace_settings(
              id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL,
              model_limit INTEGER, max_calls INTEGER, upload_mb INTEGER,
              max_columns INTEGER, compact_tokens INTEGER, recent_turns INTEGER,
              sql_timeout_seconds INTEGER)
            """);
        // Existing workspaces inherit the deployment timeout without changing their settings version.
        if (db.queryForObject("""
                SELECT count(*) FROM pragma_table_info('workspace_settings') WHERE name='sql_timeout_seconds'
                """, Integer.class) == 0)
            db.execute("ALTER TABLE workspace_settings ADD COLUMN sql_timeout_seconds INTEGER");
        db.update("INSERT OR IGNORE INTO workspace_settings(id,version) VALUES(1,0)");
        current = db.queryForObject("""
            SELECT version,coalesce(model_limit,?),coalesce(max_calls,?),coalesce(upload_mb,?),
              coalesce(max_columns,?),coalesce(compact_tokens,?),coalesce(recent_turns,?),
              coalesce(sql_timeout_seconds,?)
            FROM workspace_settings WHERE id=1
            """, (r,i) -> new Snapshot(r.getInt(1),
                new Values(r.getInt(2),r.getInt(3),r.getInt(4),r.getInt(5),r.getInt(6),r.getInt(7),r.getInt(8)),
                defaults, BOUNDS),
            defaults.modelLimit(),defaults.maxModelCalls(),defaults.uploadMb(),defaults.maxColumns(),
            defaults.compactTokens(),defaults.recentTurns(),defaults.sqlTimeoutSeconds());
        model.resize(current.values().modelLimit());
    }

    Values values() { return current.values(); }

    @GetMapping
    Snapshot get() { return current; }

    // Serialize writes and compare versions so two open tabs cannot silently clobber edits.
    @PostMapping(consumes="application/json")
    synchronized ResponseEntity<?> save(@RequestBody Map<String,Object> body) {
        if (!body.keySet().equals(Set.of("version","values")) ||
                !(body.get("version") instanceof Integer version) ||
                !(body.get("values") instanceof Map<?,?> fields))
            return ResponseEntity.badRequest().body(Map.of("error","A settings version and values are required."));
        Values v;
        try {
            v = Values.parse(fields);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error",e.getMessage()));
        }
        if (version != current.version() || db.update("""
            UPDATE workspace_settings SET version=version+1,model_limit=nullif(?,?),max_calls=nullif(?,?),
              upload_mb=nullif(?,?),max_columns=nullif(?,?),compact_tokens=nullif(?,?),recent_turns=nullif(?,?),
              sql_timeout_seconds=nullif(?,?)
            WHERE id=1 AND version=?
            """,v.modelLimit(),defaults.modelLimit(),v.maxModelCalls(),defaults.maxModelCalls(),
            v.uploadMb(),defaults.uploadMb(),v.maxColumns(),defaults.maxColumns(),
            v.compactTokens(),defaults.compactTokens(),v.recentTurns(),defaults.recentTurns(),
            v.sqlTimeoutSeconds(),defaults.sqlTimeoutSeconds(),version) != 1)
            return ResponseEntity.status(409).body(Map.of("error","Settings changed in another window. Reload to review them."));
        model.resize(v.modelLimit());
        current = new Snapshot(version+1,v,defaults,BOUNDS);
        return ResponseEntity.ok(current);
    }
}
