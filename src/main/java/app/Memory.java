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
                 String output, long started, Long ended, Integer promptTokens) {}
    record Prompt(String callId, String question, List<String> options) {
        static Prompt parse(String id, Map<String,Object> args) {
            if (!(args.get("question") instanceof String q) || q.isBlank() || q.length()>2000 ||
                !(args.get("options") instanceof List<?> raw) || raw.size()>12) return null;
            var choices = new ArrayList<String>();
            for (var item : raw) {
                if (!(item instanceof String s) || s.isBlank() || s.length()>500 || s.lines().count()!=1) return null;
                String label = clean(s.strip());
                if (choices.stream().anyMatch(label::equalsIgnoreCase)) return null;
                choices.add(label);
            }
            return new Prompt(id,clean(q.strip()),List.copyOf(choices));
        }
    }
    record Snapshot(Run run, List<Trace> trace, Prompt pending) {}
    record Chat(UUID id, Map<String,String> preferences, List<Run> turns, String summary) {}
    record Turn(long seq, String question, String answer) {
        boolean valid() { return AnswerChecks.invalidDraft(answer) == null; }
    }
    private final JdbcTemplate db;
    private final TransactionTemplate tx;

    Memory(JdbcTemplate db, TransactionTemplate tx) {
        this.db = db;
        this.tx = tx;
        db.execute("""
            CREATE TABLE IF NOT EXISTS trace(
              seq INTEGER PRIMARY KEY, run TEXT, kind TEXT, name TEXT, status TEXT,
              input TEXT, output TEXT, started INTEGER, ended INTEGER, prompt_tokens INTEGER)
            """);
        // Old traces have only the total as text. Their input count is unknown.
        if (db.queryForObject("SELECT count(*) FROM pragma_table_info('trace') WHERE name='prompt_tokens'",
                Integer.class) == 0)
            db.execute("ALTER TABLE trace ADD COLUMN prompt_tokens INTEGER");
        db.execute("CREATE INDEX IF NOT EXISTS by_run ON trace(run,seq)");
        db.execute("""
            CREATE TABLE IF NOT EXISTS clarifications(
              run TEXT, call TEXT, prompt TEXT, reply TEXT, span INTEGER, PRIMARY KEY(run,call))
            """);
        db.execute("""
            CREATE TABLE IF NOT EXISTS clarification_options(
              run TEXT, call TEXT, position INTEGER, label TEXT, PRIMARY KEY(run,call,position))
            """);
        db.execute("""
            CREATE TABLE IF NOT EXISTS preferences(
              chat TEXT, name TEXT, value TEXT, PRIMARY KEY(chat,name))
            """);
        db.execute("""
            CREATE TABLE IF NOT EXISTS run_preferences(
              run TEXT, name TEXT, value TEXT, PRIMARY KEY(run,name))
            """);
        db.execute("""
            CREATE TABLE IF NOT EXISTS inherited_turns(
              run TEXT PRIMARY KEY, trace_run TEXT NOT NULL, meanings TEXT NOT NULL)
            """);
        db.execute("CREATE TABLE IF NOT EXISTS summaries(chat TEXT PRIMARY KEY, upto INTEGER, summary TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS saved_context(saved TEXT PRIMARY KEY, meanings TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS definitions(run TEXT, value TEXT, PRIMARY KEY(run,value))");
        db.execute("CREATE TABLE IF NOT EXISTS saved_origins(saved TEXT PRIMARY KEY, run TEXT, requests TEXT)");
        db.update("UPDATE trace SET status='INTERRUPTED', ended=? WHERE ended IS NULL", System.currentTimeMillis());
    }

    static String clean(String text) {
        if (text == null) return "";
        for (String name : List.of("STRAND_API_KEY", "SARVAM_API_KEY", "MCP_TOKEN")) {
            var secret = System.getenv(name);
            if (secret != null && !secret.isBlank()) text = text.replace(secret, "[redacted]");
        }
        // A key starts at a boundary. Ordinary identifiers like task_description
        // and phrases such as "token count" must reach the model unchanged.
        return text.replaceAll("(?i)(?<![\\p{L}\\p{N}_])sk[-_][a-z0-9_-]{8,}", "[redacted]")
            .replaceAll("(?i)\\b(?:(?:api[_-]?key|token|password|authorization)[\"']?\\s*[:=]\\s*[\"']?(?:bearer\\s+)?"
                + "|bearer\\s+|(?:api[_-]?key|token|password|authorization)\\s+(?=[^,\\s}]{12,}))[^,\\s}]+", "[redacted]");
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
        end(span,status,output,null);
    }

    void end(long span, String status, String output, Integer promptTokens) {
        db.update("UPDATE trace SET status=?,output=?,ended=?,prompt_tokens=? WHERE seq=? AND ended IS NULL",
            status,preview(output),System.currentTimeMillis(),promptTokens,span);
    }

    void failOpen(UUID run) {
        db.update("UPDATE trace SET status='FAILED',ended=?,output='Execution failed' WHERE run=? AND ended IS NULL",
            System.currentTimeMillis(),run.toString());
    }

    List<Trace> trace(UUID run) {
        return db.query("""
            SELECT * FROM trace WHERE run=coalesce((SELECT trace_run FROM inherited_turns WHERE run=?),?)
            ORDER BY seq
            """, (r,i) ->
            new Trace(r.getLong("seq"),r.getString("kind"),r.getString("name"),r.getString("status"),
                r.getString("input"),r.getString("output"),r.getLong("started"),r.getObject("ended")==null ? null : r.getLong("ended"),
                r.getObject("prompt_tokens")==null ? null : r.getInt("prompt_tokens")),
            run.toString(), run.toString());
    }

    void pause(UUID run, Prompt prompt, long span) {
        tx.executeWithoutResult(t -> {
            int changed = db.update("UPDATE runs SET status='WAITING_FOR_USER' WHERE id=? AND status='RUNNING'",run.toString());
            if (changed != 1) throw new IllegalStateException();
            db.update("INSERT INTO clarifications(run,call,prompt,span) VALUES(?,?,?,?)",
                run.toString(),prompt.callId(),prompt.question(),span);
            for (int i=0; i<prompt.options().size(); i++)
                db.update("INSERT INTO clarification_options(run,call,position,label) VALUES(?,?,?,?)",
                    run.toString(),prompt.callId(),i,prompt.options().get(i));
            db.update("UPDATE trace SET status='WAITING_FOR_USER' WHERE seq=?",span);
        });
    }

    Prompt pending(UUID run) {
        return db.query("""
            SELECT c.call,c.prompt,o.label FROM clarifications c
            LEFT JOIN clarification_options o ON o.run=c.run AND o.call=c.call
            WHERE c.run=? AND c.reply IS NULL ORDER BY o.position
            """, r -> {
                if (!r.next()) return null;
                String id = r.getString(1), question = r.getString(2);
                var options = new ArrayList<String>();
                do {
                    if (r.getString(3)!=null) options.add(r.getString(3));
                } while (r.next());
                return new Prompt(id,question,options);
            },run.toString());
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

    void define(UUID run, String value) {
        db.update("INSERT OR IGNORE INTO definitions(run,value) VALUES(?,?)", run.toString(), clean(value));
    }

    // Interleave clarifications and explicit changes by turn. A failed turn cannot
    // replace a confirmed meaning. Saved executions can clarify only for themselves.
    private String meanings(UUID chat, long through, UUID current) {
        return String.join("\n", db.queryForList("""
            WITH facts AS (
                SELECT run, 0 AS kind, rowid AS seq, prompt || ' → ' || reply AS fact
                  FROM clarifications WHERE reply IS NOT NULL
                UNION ALL
                SELECT run, 1, rowid, 'Standing definition: ' || value FROM definitions
                UNION ALL
                SELECT run, 2, rowid, meanings FROM inherited_turns WHERE meanings<>''
            )
            SELECT fact FROM facts JOIN runs r ON r.id=facts.run
            WHERE (r.chat=? AND r.saved IS NULL AND r.status='COMPLETED' AND r.rowid<=?) OR r.id=?
            ORDER BY r.rowid,kind,seq
            """, String.class, chat == null ? null : chat.toString(), through,
            current == null ? null : current.toString()));
    }

    // Omit completed social turns from model history and saved references, including inherited
    // turns. Keep them visible in the UI. Neither prompt text nor a requested tool is proof.
    private static final String EXCLUDE_CONVERSATION = """
        AND NOT EXISTS (SELECT 1 FROM trace t
            WHERE t.run=coalesce((SELECT trace_run FROM inherited_turns WHERE run=runs.id),runs.id)
            AND t.kind='TOOL' AND t.status='COMPLETED' AND t.name=?)
        ORDER BY rowid
        """;

    // Called inside the save transaction. The UI identifies a specific historical
    // turn. A text-only API save is a new question in the chat's current context.
    void capture(RunStore.Question q) {
        UUID source = q.runId();
        String chat = q.chatId().toString();
        long through = Long.MAX_VALUE;
        if (source != null) {
            var match = db.query("""
                SELECT rowid,question,answer FROM runs WHERE id=? AND chat=? AND question=?
                AND status='COMPLETED' AND saved IS NULL
                """, Memory::turn, source.toString(), chat, q.text());
            if (match.isEmpty() || !match.getFirst().valid())
                throw new ResponseStatusException(BAD_REQUEST, "Invalid source turn");
            through = match.getFirst().seq();
        }
        // Preserve only the user's requests through the selected turn. Keep the
        // original task plus the newest requests when a very long chat must be cut.
        String references = db.query("""
            SELECT question FROM runs WHERE chat=? AND status='COMPLETED' AND saved IS NULL
            AND rowid<?
            """ + EXCLUDE_CONVERSATION, rows -> {
                var tail = new ArrayDeque<String>();
                int size = 0;
                boolean omitted = false;
                while (rows.next()) {
                    String prompt = preview(rows.getString(1));
                    size += prompt.length()+1;
                    tail.addLast(prompt);
                    while (size > 16000) {
                        String first = tail.removeFirst();
                        size -= tail.removeFirst().length()+1;
                        tail.addFirst(first);
                        omitted = true;
                    }
                }
                if (source == null && q.text().equals(tail.peekLast())) tail.removeLast();
                if (!omitted) return String.join("\n",tail);
                return tail.removeFirst()+"\n[Some requests omitted. Clarify unresolved references.]\n"
                    +String.join("\n",tail);
            }, chat, through, ChatHelp.TOOL);
        String id = q.id().toString();
        db.update("INSERT INTO saved_context VALUES(?,?)", id, meanings(q.chatId(), through, null));
        db.update("INSERT INTO saved_origins VALUES(?,?,?)", id,
            source == null ? null : source.toString(), references);
    }

    private String savedMeanings(String id) {
        return String.join("\n", db.queryForList(
            "SELECT meanings FROM saved_context WHERE saved=?", String.class, id));
    }

    // Keep facts on their own turns so saving an earlier turn in a branch
    // cannot pick up later meanings. Traces are immutable and can be shared.
    void inherit(UUID copy, UUID source, RunStore.Question replacement) {
        String facts = meanings(null, 0, source);
        if (replacement != null) {
            String original = replacement.runId() == null ? savedMeanings(replacement.id().toString())
                : meanings(null, 0, replacement.runId());
            facts = (original + "\n" + facts).strip();
        }
        db.update("""
            INSERT INTO inherited_turns(run,trace_run,meanings)
            VALUES(?,coalesce((SELECT trace_run FROM inherited_turns WHERE run=?),?),?)
            """, copy.toString(), source.toString(), source.toString(), facts);
    }

    String context(Run run) {
        if (run.savedQuestionId()==null) return meanings(run.chatId(), Long.MAX_VALUE, run.id());
        return (savedMeanings(run.savedQuestionId().toString())+"\n"+meanings(null,0,run.id())).strip();
    }

    // Previous prompts can resolve a reference but do not constitute a confirmed definition.
    String earlierRequests(Run run) {
        if (run.savedQuestionId()==null) return "";
        var references = db.queryForList("SELECT requests FROM saved_origins WHERE saved=?", String.class,
            run.savedQuestionId().toString());
        return references.isEmpty() || references.getFirst().isBlank() ? "" :
            "\nEarlier user requests for resolving references only (oldest first):\n"+references.getFirst();
    }

    String dataset(UUID chat) {
        return db.queryForList("SELECT dataset FROM bindings WHERE chat=?", String.class, chat.toString())
            .stream().findFirst().orElse("support");
    }

    void remember(UUID chat, String name, String value) {
        db.update("INSERT OR REPLACE INTO preferences VALUES(?,?,?)",chat.toString(),name,preview(value));
    }

    // Only the first QUEUED → RUNNING transition can take this snapshot.
    // A clarification resume must retain even an initially empty preference set.
    void snapshotPreferences(UUID id) {
        db.update("""
            INSERT INTO run_preferences(run,name,value)
            SELECT r.id,p.name,p.value FROM runs r JOIN preferences p ON r.chat=p.chat
            WHERE r.id=? AND r.saved IS NOT NULL AND r.started IS NULL AND r.status='QUEUED'
            """,id.toString());
    }

    Map<String,String> preferences(Run run) {
        return run.savedQuestionId() == null ? preferences(run.chatId())
            : preferences("SELECT name,value FROM run_preferences WHERE run=?", run.id());
    }

    Map<String,String> preferences(UUID chat) {
        return preferences("SELECT name,value FROM preferences WHERE chat=?", chat);
    }

    private Map<String,String> preferences(String query, UUID owner) {
        Map<String,String> result = new TreeMap<>();
        db.query(query, r -> {
            result.put(r.getString(1),r.getString(2));
        },owner.toString());
        return result;
    }

    String summary(UUID chat) {
        return db.queryForList("SELECT summary FROM summaries WHERE chat=?",String.class,chat.toString())
            .stream().filter(s -> !AnswerChecks.hasToolText(s)).findFirst().orElse("");
    }

    void compact(UUID chat, long upto, String summary) {
        db.update("INSERT OR REPLACE INTO summaries VALUES(?,?,?)",chat.toString(),upto,clean(summary));
    }

    private static Turn turn(java.sql.ResultSet r, int row) throws java.sql.SQLException {
        return new Turn(r.getLong(1),r.getString(2),r.getString(3));
    }

    String previousEvidence(Run run, Turn turn) {
        if (run.savedQuestionId()!=null) return "";
        // Only the immediately preceding interactive run can authorize a presentation change.
        boolean ok = Boolean.TRUE.equals(db.queryForObject("""
            SELECT EXISTS (SELECT 1 FROM runs r JOIN trace t
            ON t.run=coalesce((SELECT trace_run FROM inherited_turns WHERE run=r.id),r.id)
            WHERE r.chat=? AND r.rowid=? AND r.saved IS NULL AND r.status='COMPLETED'
            AND r.rowid=(SELECT max(rowid) FROM runs WHERE chat=r.chat AND saved IS NULL
                        AND rowid<(SELECT rowid FROM runs WHERE id=?))
            AND t.kind='TOOL' AND t.status='COMPLETED' AND t.name IN ('execute_readonly_sql','preview_table'))
            """,Boolean.class,run.chatId().toString(),turn.seq(),run.id().toString()));
        return ok ? turn.answer() : "";
    }

    List<Turn> recent(UUID chat) {
        return db.query("""
            SELECT rowid,question,answer FROM runs WHERE chat=? AND saved IS NULL AND status='COMPLETED'
            AND rowid>coalesce((SELECT upto FROM summaries WHERE chat=?),0)
            """ + EXCLUDE_CONVERSATION, Memory::turn, chat.toString(),chat.toString(),ChatHelp.TOOL)
            .stream().filter(Turn::valid).toList();
    }
}
