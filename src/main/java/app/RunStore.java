package app;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;
import org.sqlite.SQLiteDataSource;
import static org.springframework.http.HttpStatus.*;

final class RunStore {
    enum Source { WEB, CLI }
    record Request(UUID requestId, UUID chatId, String question, UUID savedQuestionId, Source source,
                   Boolean coalesce) {
        Request(UUID requestId, UUID chatId, String question, UUID savedQuestionId, Source source) {
            this(requestId, chatId, question, savedQuestionId, source, false);
        }
    }
    record Run(UUID id, UUID requestId, UUID chatId, String question, UUID savedQuestionId,
               Source source, String status, String createdAt, String startedAt, String finishedAt,
               String answer, String error) {}
    record Question(UUID id, UUID chatId, String text, UUID runId) {}
    record Binding(UUID chatId, String datasetId, UUID branchRunId) {}
    static final class Busy extends ResponseStatusException {
        final String activeRunId;
        Busy(String id) {
            super(CONFLICT, "Chat already active");
            activeRunId = id;
        }
    }
    record Accepted(Run run, boolean fresh) {}
    final JdbcTemplate db;
    final Memory memory;
    private final TransactionTemplate transaction;

    RunStore(String path) {
        var source = new SQLiteDataSource();
        source.setUrl("jdbc:sqlite:" + path + "?busy_timeout=10000");
        db = new JdbcTemplate(source);
        transaction = new TransactionTemplate(new DataSourceTransactionManager(source));
        db.execute("PRAGMA journal_mode=WAL");
        db.execute("CREATE TABLE IF NOT EXISTS datasets(id TEXT PRIMARY KEY,name TEXT NOT NULL)");
        db.execute("INSERT OR IGNORE INTO datasets VALUES('support','Customer support')");
        db.execute("CREATE TABLE IF NOT EXISTS bindings(chat TEXT PRIMARY KEY,dataset TEXT NOT NULL)");
        memory = new Memory(db,transaction);
        db.execute("""
            CREATE TABLE IF NOT EXISTS questions(
              id TEXT PRIMARY KEY, chat TEXT NOT NULL, question TEXT NOT NULL)
            """);
        db.execute("""
            CREATE TABLE IF NOT EXISTS runs(
              id TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL, chat TEXT NOT NULL,
              question TEXT NOT NULL, saved TEXT, source TEXT NOT NULL,
              status TEXT NOT NULL, created TEXT NOT NULL, started TEXT, finished TEXT,
              answer TEXT, error TEXT)
            """);
        db.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS active_chat ON runs(chat)
            WHERE saved IS NULL AND status IN ('QUEUED','RUNNING','WAITING_FOR_USER')
            """);
        db.execute("CREATE TABLE IF NOT EXISTS joined_requests(request TEXT PRIMARY KEY, run TEXT NOT NULL)");
        db.execute("""
            CREATE TABLE IF NOT EXISTS branches(
              request TEXT PRIMARY KEY, run TEXT NOT NULL, chat TEXT UNIQUE NOT NULL)
            """);
        // Single-instance deployment. Recovery completes before accepting submissions.
        db.update("""
            UPDATE runs SET status='INTERRUPTED',finished=?,error='Service restarted. Retry as a new run.'
            WHERE status IN ('QUEUED','RUNNING','WAITING_FOR_USER')
            """, now());
    }

    private static String now() { return Instant.now().toString(); }

    Question save(UUID chat, String text) {
        return save(chat, text, null);
    }

    Question save(UUID chat, String text, UUID sourceRun) {
        if (chat == null || text == null || text.isBlank()) throw new ResponseStatusException(BAD_REQUEST);
        var q = new Question(UUID.randomUUID(), chat, Memory.clean(text), sourceRun);
        transaction.executeWithoutResult(t -> {
            db.update("INSERT INTO questions VALUES(?,?,?)", q.id().toString(), chat.toString(), q.text());
            memory.capture(q);
        });
        return q;
    }

    private static final String QUESTIONS = """
        SELECT q.id,q.chat,q.question,o.run FROM questions q LEFT JOIN saved_origins o ON o.saved=q.id
        """;

    private static Question question(ResultSet r, int row) throws SQLException {
        var origin = r.getString("run");
        return new Question(UUID.fromString(r.getString("id")), UUID.fromString(r.getString("chat")),
            r.getString("question"), origin == null ? null : UUID.fromString(origin));
    }

    List<Question> questions() {
        return db.query(QUESTIONS + " ORDER BY q.rowid DESC", RunStore::question);
    }

    private Question question(UUID id) {
        return db.query(QUESTIONS + " WHERE q.id=?", RunStore::question, id.toString())
            .stream().findFirst().orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
    }

    Accepted accept(Request req) { return accept(req,true); }

    // Serialize admission with the final idle check and file swap in Datasets.
    // Only submission holds this monitor. Model and tool execution remain concurrent.
    synchronized Accepted accept(Request req, boolean configured) {
        if (req.requestId() == null || req.source() == null)
            throw new ResponseStatusException(BAD_REQUEST);
        var saved = req.savedQuestionId();
        if (saved != null && (req.chatId() != null || req.question() != null))
            throw new ResponseStatusException(BAD_REQUEST);
        var q = saved == null ? new Question(null, req.chatId(), Memory.clean(req.question()), null) : question(saved);
        if (q.chatId() == null || q.text() == null || q.text().isBlank())
            throw new ResponseStatusException(BAD_REQUEST);
        // First transactional statement acquires the SQLite writer lock. Check the
        // UUID before the busy-chat constraint, even when retrying a finished turn.
        return transaction.execute(tx -> {
            String key = req.requestId().toString();
            // A second web tab can race the first. Remember its key as an alias,
            // so retrying it after completion still returns the same result.
            if (saved != null && Boolean.TRUE.equals(req.coalesce())) {
                db.update("""
                    INSERT OR IGNORE INTO joined_requests(request,run)
                    SELECT ?,id FROM runs WHERE saved=? AND status IN ('QUEUED','RUNNING','WAITING_FOR_USER')
                    AND NOT EXISTS(SELECT 1 FROM runs WHERE request=?) ORDER BY rowid DESC LIMIT 1
                    """, key, saved.toString(), key);
            }
            // A missing key blocks new work but must leave idempotent retries available.
            int inserted = configured ? db.update("""
                INSERT INTO runs(id,request,chat,question,saved,source,status,created)
                SELECT ?,?,?,?,?,?,'QUEUED',? WHERE NOT EXISTS(SELECT 1 FROM runs WHERE request=?)
                AND NOT EXISTS(SELECT 1 FROM joined_requests WHERE request=?)
                ON CONFLICT DO NOTHING
                """, UUID.randomUUID().toString(), key, q.chatId().toString(),
                q.text(), saved == null ? null : saved.toString(), req.source().name(), now(), key, key) : 0;
            Run run = db.query("""
                SELECT * FROM runs WHERE request=? OR id=(SELECT run FROM joined_requests WHERE request=?)
                """, RunStore::map, key, key).stream().findFirst().orElseThrow(() ->
                    !configured ? new ResponseStatusException(PRECONDITION_REQUIRED, "Add a Sarvam API key in Settings")
                    : new Busy(db.queryForObject("""
                        SELECT id FROM runs WHERE chat=? AND saved IS NULL
                        AND status IN ('QUEUED','RUNNING','WAITING_FOR_USER')
                        """, String.class, q.chatId().toString())));
            if (!q.chatId().equals(run.chatId()) || !q.text().equals(run.question())
                    || !java.util.Objects.equals(saved, run.savedQuestionId()))
                throw new ResponseStatusException(CONFLICT, "Request ID reused for different input");
            return new Accepted(run, inserted == 1);
        });
    }

    private static Run map(ResultSet r, int row) throws SQLException {
        String saved = r.getString("saved");
        // Older versions accepted raw model calls. Preserve the stored row and its trace.
        String status = r.getString("status"), answer = r.getString("answer");
        var invalid = "COMPLETED".equals(status) ? AnswerChecks.invalidDraft(answer) : null;
        if (invalid != null) {
            status = "FAILED";
            answer = null;
        }
        return new Run(UUID.fromString(r.getString("id")), UUID.fromString(r.getString("request")),
            UUID.fromString(r.getString("chat")), r.getString("question"),
            saved == null ? null : UUID.fromString(saved), Source.valueOf(r.getString("source")),
            status, r.getString("created"), r.getString("started"), r.getString("finished"),
            answer, invalid != null ? invalid.failure : r.getString("error"));
    }

    Memory.Chat chat(UUID id) {
        return new Memory.Chat(id, memory.preferences(id), db.query(
            "SELECT * FROM runs WHERE chat=? AND saved IS NULL ORDER BY rowid",
            RunStore::map, id.toString()), memory.summary(id));
    }

    Binding branch(UUID id, UUID request) {
        if (request == null) throw new ResponseStatusException(BAD_REQUEST);
        return transaction.execute(tx -> {
            // Reserve a single target under the SQLite writer lock. Validation
            // failures roll back both the reservation and any copied turns.
            UUID chat = UUID.randomUUID();
            int created = db.update("INSERT OR IGNORE INTO branches(request,run,chat) VALUES(?,?,?)",
                request.toString(), id.toString(), chat.toString());
            if (created == 0) {
                var existing = db.queryForList("SELECT chat FROM branches WHERE request=? AND run=?",
                    String.class, request.toString(), id.toString());
                if (existing.isEmpty()) throw new ResponseStatusException(CONFLICT, "Branch request ID reused");
                UUID previous = UUID.fromString(existing.getFirst());
                return new Binding(previous, memory.dataset(previous), id);
            }

            Run selected = get(id);
            if (selected.savedQuestionId() == null || !selected.status().equals("COMPLETED"))
                throw new ResponseStatusException(CONFLICT, "Choose a completed saved run");
            Question saved = question(selected.savedQuestionId());
            String dataset = memory.dataset(saved.chatId());
            db.update("INSERT INTO bindings(chat,dataset) VALUES(?,?)", chat.toString(), dataset);
            db.update("INSERT INTO preferences SELECT ?,name,value FROM run_preferences WHERE run=?",
                chat.toString(), id.toString());

            // Only the exact original turn defines the boundary. Text-only
            // saves have no baseline. Never infer one by matching question text.
            if (saved.runId() != null) {
                var prefix = db.query("""
                    SELECT * FROM runs WHERE chat=? AND saved IS NULL AND status='COMPLETED'
                    AND rowid < (SELECT rowid FROM runs WHERE id=?) ORDER BY rowid
                    """, RunStore::map, saved.chatId().toString(), saved.runId().toString());
                for (var earlier : prefix)
                    if (earlier.status().equals("COMPLETED")) copyTurn(chat, earlier.id(), null);
            }
            copyTurn(chat, id, saved);
            return new Binding(chat, dataset, id);
        });
    }

    private void copyTurn(UUID chat, UUID from, Question replacement) {
        UUID copy = UUID.randomUUID();
        db.update("""
            INSERT INTO runs(id,request,chat,question,source,status,created,started,finished,answer)
            SELECT ?,?,?,question,source,status,created,started,finished,answer FROM runs WHERE id=?
            """, copy.toString(), UUID.randomUUID().toString(), chat.toString(), from.toString());
        memory.inherit(copy, from, replacement);
    }

    Memory.Snapshot snapshot(UUID id) {
        return transaction.execute(t -> {
            var run = get(id);
            return new Memory.Snapshot(run, memory.trace(id),
                run.status().equals("WAITING_FOR_USER") ? memory.pending(id) : null);
        });
    }

    List<Run> history() {
        return db.query("SELECT * FROM runs ORDER BY rowid DESC", RunStore::map);
    }

    Run get(UUID id) {
        return db.query("SELECT * FROM runs WHERE id=?", RunStore::map, id.toString())
            .stream().findFirst().orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
    }

    boolean start(UUID id) {
        return transaction.execute(tx -> {
            memory.snapshotPreferences(id);
            return db.update("UPDATE runs SET status='RUNNING', started=coalesce(started,?) WHERE id=? AND status='QUEUED'",
                now(), id.toString()) == 1;
        });
    }

    void finish(UUID id, String answer, String error) {
        db.update("""
            UPDATE runs SET status=?,answer=?,error=?,finished=?
            WHERE id=? AND status IN ('QUEUED','RUNNING')
            """, error == null ? "COMPLETED" : "FAILED", answer, error, now(), id.toString());
    }
}
