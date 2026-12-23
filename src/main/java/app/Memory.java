package app;

import app.RunStore.Run;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.*;

/** Durable conversation projections. No model credentials or hidden reasoning in events. */
final class Memory {
    record Trace(long seq, String kind, String name, String status, String input,
                 String output, long started, Long ended) {}
    record Prompt(String callId, String question) {}
    record Snapshot(Run run, List<Trace> trace, Prompt pending) {}
    record Chat(UUID id, Map<String,String> preferences, List<Run> turns, String summary) {}
    record Turn(long seq, String question, String answer) {}
    private final JdbcTemplate db;
    private final TransactionTemplate tx;

    Memory(JdbcTemplate db, TransactionTemplate tx) {
        this.db = db;
        this.tx = tx;
        db.execute("""
            CREATE TABLE IF NOT EXISTS trace(
              seq INTEGER PRIMARY KEY, run TEXT, kind TEXT, name TEXT, status TEXT,
              input TEXT, output TEXT, started INTEGER, ended INTEGER)
            """);
        db.execute("CREATE INDEX IF NOT EXISTS by_run ON trace(run,seq)");
        db.execute("""
            CREATE TABLE IF NOT EXISTS clarifications(
              run TEXT, call TEXT, prompt TEXT, reply TEXT, span INTEGER, PRIMARY KEY(run,call))
            """);
        db.execute("""
            CREATE TABLE IF NOT EXISTS preferences(
              chat TEXT, name TEXT, value TEXT, PRIMARY KEY(chat,name))
            """);
        db.execute("CREATE TABLE IF NOT EXISTS summaries(chat TEXT PRIMARY KEY, upto INTEGER, summary TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS saved_context(saved TEXT PRIMARY KEY, meanings TEXT)");
        db.update("UPDATE trace SET status='INTERRUPTED', ended=? WHERE ended IS NULL", System.currentTimeMillis());
    }

    static String clean(String text) {
        if (text == null) return "";
        for (String name : List.of("SARVAM_API_KEY", "MCP_TOKEN")) {
            var secret = System.getenv(name);
            if (secret != null && !secret.isBlank()) text = text.replace(secret, "[redacted]");
        }
        return text.replaceAll("(?i)sk[-_][a-z0-9_-]{8,}", "[redacted]")
            .replaceAll("(?i)(bearer|api[_-]?key|token|password|authorization)[\\s\"':=]+(?:bearer\\s+)?[^,\\s}]+", "[redacted]");
    }

    private static String preview(String value) {
        String safe = clean(value);
        return safe.length() > 2000 ? safe.substring(0,2000) + "… [truncated]" : safe;
    }

    long begin(UUID id, String kind, String name, String input) {
        return db.queryForObject("""
            INSERT INTO trace(run,kind,name,status,input,started)
            VALUES(?,?,?,'RUNNING',?,?) RETURNING seq
            """, Long.class, id.toString(), kind, clean(name), preview(input), System.currentTimeMillis());
    }

    void end(long span, String status, String output) {
        db.update("UPDATE trace SET status=?,output=?,ended=? WHERE seq=? AND ended IS NULL",
            status,preview(output),System.currentTimeMillis(),span);
    }

    void failOpen(UUID run) {
        db.update("UPDATE trace SET status='FAILED',ended=?,output='Execution failed' WHERE run=? AND ended IS NULL",
            System.currentTimeMillis(),run.toString());
    }

    List<Trace> trace(UUID run) {
        return db.query("SELECT * FROM trace WHERE run=? ORDER BY seq", (r,i) ->
            new Trace(r.getLong("seq"),r.getString("kind"),r.getString("name"),r.getString("status"),
                r.getString("input"),r.getString("output"),r.getLong("started"),r.getObject("ended")==null ? null : r.getLong("ended")),
            run.toString());
    }

    void pause(UUID run, Prompt prompt, long span) {
        tx.executeWithoutResult(t -> {
            int changed = db.update("UPDATE runs SET status='WAITING_FOR_USER' WHERE id=? AND status='RUNNING'",run.toString());
            if (changed != 1) throw new IllegalStateException();
            db.update("INSERT INTO clarifications(run,call,prompt,span) VALUES(?,?,?,?)",
                run.toString(),prompt.callId(),clean(prompt.question()),span);
            db.update("UPDATE trace SET status='WAITING_FOR_USER' WHERE seq=?",span);
        });
    }

    Prompt pending(UUID run) {
        return db.query("SELECT call,prompt FROM clarifications WHERE run=? AND reply IS NULL",
            (r,i) -> new Prompt(r.getString(1),r.getString(2)),run.toString()).stream().findFirst().orElse(null);
    }

    void reply(UUID run, String call, String text) {
        if (text == null || text.isBlank() || text.length()>4000) throw new ResponseStatusException(BAD_REQUEST);
        tx.executeWithoutResult(t -> {
            int changed = db.update("""
                UPDATE runs SET status='QUEUED' WHERE id=? AND status='WAITING_FOR_USER'
                AND EXISTS(SELECT 1 FROM clarifications WHERE run=? AND call=? AND reply IS NULL)
                """, run.toString(),run.toString(),call);
            if (changed != 1) throw new ResponseStatusException(CONFLICT,"No matching pending question");
            db.update("UPDATE clarifications SET reply=? WHERE run=? AND call=?",clean(text),run.toString(),call);
            end(db.queryForObject("SELECT span FROM clarifications WHERE run=? AND call=?",Long.class,
                run.toString(),call),"COMPLETED",text);
        });
    }

    String meanings(UUID chat, UUID current) {
        return String.join("\n",db.query("""
            SELECT prompt,reply FROM clarifications c JOIN runs r ON r.id=c.run
            WHERE reply IS NOT NULL AND ((chat=? AND saved IS NULL AND status='COMPLETED') OR r.id=?)
            ORDER BY c.rowid
            """,(r,i) -> r.getString(1)+" → "+r.getString(2),
            chat == null ? null : chat.toString(), current == null ? null : current.toString()));
    }

    String context(Run run) {
        if (run.savedQuestionId()==null) return meanings(run.chatId(),run.id());
        var saved = db.queryForList("SELECT meanings FROM saved_context WHERE saved=?",String.class,
            run.savedQuestionId().toString());
        return String.join("\n",saved)+"\n"+meanings(null,run.id());
    }

    String dataset(UUID chat) {
        return db.queryForList("SELECT dataset FROM bindings WHERE chat=?", String.class, chat.toString())
            .stream().findFirst().orElse("support");
    }

    void remember(UUID chat, String name, String value) {
        db.update("INSERT OR REPLACE INTO preferences VALUES(?,?,?)",chat.toString(),name,preview(value));
    }

    Map<String,String> preferences(UUID chat) {
        Map<String,String> result = new TreeMap<>();
        db.query("SELECT name,value FROM preferences WHERE chat=?", r -> {
            result.put(r.getString(1),r.getString(2));
        },chat.toString());
        return result;
    }

    String summary(UUID chat) {
        return db.queryForList("SELECT summary FROM summaries WHERE chat=?",String.class,chat.toString())
            .stream().findFirst().orElse("");
    }

    void compact(UUID chat, long upto, String summary) {
        db.update("INSERT OR REPLACE INTO summaries VALUES(?,?,?)",chat.toString(),upto,clean(summary));
    }

    List<Turn> recent(UUID chat) {
        return db.query("""
            SELECT rowid,question,answer FROM runs WHERE chat=? AND saved IS NULL AND status='COMPLETED'
            AND rowid>coalesce((SELECT upto FROM summaries WHERE chat=?),0) ORDER BY rowid
            """,(r,i) -> new Turn(r.getLong(1),r.getString(2),r.getString(3)),chat.toString(),chat.toString());
    }
}
