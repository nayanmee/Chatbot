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
    record Request(UUID requestId, UUID chatId, String question, UUID savedQuestionId, Source source) {}
    record Run(UUID id, UUID requestId, UUID chatId, String question, UUID savedQuestionId,
               Source source, String status, String createdAt, String startedAt, String finishedAt,
               String answer, String error) {}
    record Question(UUID id, UUID chatId, String text) {}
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
        var q = new Question(UUID.randomUUID(), chat, Memory.clean(text));
        transaction.executeWithoutResult(t -> {
            db.update("INSERT INTO questions VALUES(?,?,?)", q.id().toString(), chat.toString(), q.text());
            memory.capture(q, sourceRun);
        });
        return q;
    }

    private Question question(UUID id) {
        return db.query("SELECT * FROM questions WHERE id=?", (r,i) ->
            new Question(id, UUID.fromString(r.getString("chat")), r.getString("question")),
            id.toString()).stream().findFirst().orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
    }

    Accepted accept(Request req) {
        if (req.requestId() == null || req.source() == null)
            throw new ResponseStatusException(BAD_REQUEST);
        var saved = req.savedQuestionId();
        if (saved != null && (req.chatId() != null || req.question() != null))
            throw new ResponseStatusException(BAD_REQUEST);
        var q = saved == null ? new Question(null, req.chatId(), Memory.clean(req.question())) : question(saved);
        if (q.chatId() == null || q.text() == null || q.text().isBlank())
            throw new ResponseStatusException(BAD_REQUEST);
        // First transactional statement acquires the SQLite writer lock. Check the
        // UUID before the busy-chat constraint, even when retrying a finished turn.
        return transaction.execute(tx -> {
            int inserted = db.update("""
                INSERT INTO runs(id,request,chat,question,saved,source,status,created)
                SELECT ?,?,?,?,?,?,'QUEUED',? WHERE NOT EXISTS(SELECT 1 FROM runs WHERE request=?)
                ON CONFLICT DO NOTHING
                """, UUID.randomUUID().toString(), req.requestId().toString(), q.chatId().toString(),
                q.text(), saved == null ? null : saved.toString(), req.source().name(), now(),
                req.requestId().toString());
            Run run = db.query("SELECT * FROM runs WHERE request=?", RunStore::map,
                req.requestId().toString()).stream().findFirst().orElseThrow(() ->
                    new Busy(db.queryForObject("""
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
        return new Run(UUID.fromString(r.getString("id")), UUID.fromString(r.getString("request")),
            UUID.fromString(r.getString("chat")), r.getString("question"),
            saved == null ? null : UUID.fromString(saved), Source.valueOf(r.getString("source")),
            r.getString("status"), r.getString("created"), r.getString("started"),
            r.getString("finished"), r.getString("answer"), r.getString("error"));
    }

    Memory.Chat chat(UUID id) {
        return new Memory.Chat(id, memory.preferences(id), db.query(
            "SELECT * FROM runs WHERE chat=? ORDER BY rowid", RunStore::map, id.toString()),memory.summary(id));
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
        return db.update("UPDATE runs SET status='RUNNING', started=coalesce(started,?) WHERE id=? AND status='QUEUED'",
            now(), id.toString()) == 1;
    }

    void finish(UUID id, String answer, String error) {
        db.update("""
            UPDATE runs SET status=?,answer=?,error=?,finished=?
            WHERE id=? AND status IN ('QUEUED','RUNNING')
            """, error == null ? "COMPLETED" : "FAILED", answer, error, now(), id.toString());
    }
}
