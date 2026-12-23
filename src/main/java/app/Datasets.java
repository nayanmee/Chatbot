package app;

import app.RunStore.Binding;
import java.io.IOException;
import java.nio.file.*;
import java.sql.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.core.env.Environment;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.*;

@RestController
@RequestMapping("/api")
final class Datasets {
    record Dataset(String id, String name, String revision) {}
    record Column(String tableName, String name, String type) {}
    private final RunStore store;
    private final Path root;
    private final WorkspaceSettings settings;
    // In this single-instance app a restart safely invalidates open update dialogs.
    private final Map<String,String> revisions = new ConcurrentHashMap<>();

    Datasets(RunStore store, Environment env, WorkspaceSettings settings) {
        this.store = store;
        this.settings = settings;
        root = Path.of(env.getProperty("DATASET_ROOT","target/fixtures")).toAbsolutePath();
    }

    @GetMapping("/datasets")
    List<Dataset> list() {
        return store.db.query("SELECT id,name FROM datasets ORDER BY rowid",
            (r,i) -> dataset(r.getString(1),r.getString(2)));
    }

    private Dataset dataset(String id, String name) {
        return new Dataset(id, name, id.equals("support") ? null :
            revisions.computeIfAbsent(id, key -> UUID.randomUUID().toString()));
    }

    @GetMapping("/questions")
    List<RunStore.Question> questions() {
        return store.questions();
    }

    @GetMapping("/bindings")
    List<Binding> bindings() {
        // Older support chats predate the upload registry. Resolve them on the server
        // so an incomplete browser cache never needs to guess ownership.
        return store.db.query("""
            SELECT b.chat,b.dataset,f.run FROM bindings b LEFT JOIN branches f ON b.chat=f.chat
            UNION ALL
            SELECT chat,'support',NULL FROM (SELECT chat FROM runs UNION SELECT chat FROM questions) AS history
            WHERE NOT EXISTS (SELECT 1 FROM bindings b WHERE b.chat=history.chat)
            """, (r,i) ->
            new Binding(UUID.fromString(r.getString(1)),r.getString(2),
                r.getString(3)==null ? null : UUID.fromString(r.getString(3))));
    }

    @PostMapping("/datasets/{id}/chats")
    Binding bind(@PathVariable("id") String id) {
        UUID chat = UUID.randomUUID();
        if (store.db.update("INSERT INTO bindings SELECT ?,id FROM datasets WHERE id=?",chat.toString(),id)==0)
            throw new ResponseStatusException(NOT_FOUND);
        return new Binding(chat,id,null);
    }

    @GetMapping("/datasets/{id}/schema")
    List<Column> schema(@PathVariable("id") String id) {
        if (list().stream().noneMatch(d -> d.id().equals(id))) throw new ResponseStatusException(NOT_FOUND);
        // A lower upload limit must not hide previously accepted databases.
        return inspect(root.resolve(id+".db"), WorkspaceSettings.MAX_COLUMNS, false);
    }

    static final class InvalidDataset extends RuntimeException {
        InvalidDataset(String reason) { super(reason); }
    }

    static final class UpdateConflict extends RuntimeException {
        UpdateConflict(String reason) { super(reason); }
    }

    private List<Column> inspect(Path path, int maxColumns, boolean replacing) {
        List<Column> columns = new ArrayList<>();
        try (var c = DriverManager.getConnection("jdbc:sqlite:"+path.toUri()+"?mode=ro&immutable=1");
             var statement = c.createStatement()) {
            statement.execute("PRAGMA trusted_schema=OFF");
            // A truncated file can still have a readable schema. Check it once before
            // replacing the user's only copy, never on ordinary reads or queries.
            if (replacing) {
                try (var check = statement.executeQuery("PRAGMA quick_check(1)")) {
                    if (!check.next() || !"ok".equals(check.getString(1)))
                        throw new InvalidDataset("SQLite integrity check failed. Choose a complete standalone database.");
                }
            }
            try (var schema = c.prepareStatement("""
                SELECT t.name,p.name,p.type FROM pragma_table_list t JOIN pragma_table_info(t.name) p
                WHERE t.schema='main' AND t.type='table' AND t.name NOT LIKE 'sqlite_%' LIMIT ?
                """)) {
                schema.setQueryTimeout(4);
                schema.setInt(1, maxColumns + 1);
                try (var result = schema.executeQuery()) {
                    while (result.next()) columns.add(new Column(result.getString(1),result.getString(2),result.getString(3)));
                }
            }
        } catch (SQLException e) {
            throw new InvalidDataset("Cannot read the database. Choose a standalone, unencrypted SQLite file.");
        }
        if (columns.isEmpty()) throw new InvalidDataset("Choose a SQLite database with at least one readable table.");
        if (columns.size() > maxColumns)
            throw new InvalidDataset("This database exceeds the limit of " + maxColumns + " columns across all tables. Adjust it in Settings under Dataset uploads.");
        return columns;
    }

    @PostMapping("/datasets")
    Dataset upload(@RequestParam("file") MultipartFile file) throws IOException {
        return publish(file, null);
    }

    @PostMapping("/datasets/{id}/update")
    Dataset update(@PathVariable("id") String id, @RequestParam("revision") String revision,
                   @RequestParam("file") MultipartFile file) throws IOException {
        Dataset target = list().stream().filter(d -> d.id().equals(id)).findFirst()
            .orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
        if (target.revision() == null)
            throw new UpdateConflict("The bundled demo uses its own update command. Add this file separately.");
        if (!target.revision().equals(revision)) throw stale();
        return publish(file, target);
    }

    private UpdateConflict stale() {
        return new UpdateConflict("The dataset changed or the service restarted. Refresh and review the dataset before updating.");
    }

    private Dataset publish(MultipartFile file, Dataset target) throws IOException {
        var limits = settings.values();
        long maxBytes = limits.uploadBytes();
        if (file.getSize() > maxBytes) throw new MaxUploadSizeExceededException(maxBytes);
        String name = Objects.toString(file.getOriginalFilename(),"");
        if (!name.matches("(?i)[^/\\\\]{1,120}\\.(db|sqlite|sqlite3)"))
            throw new InvalidDataset("Use a filename of 1–120 characters followed by .db, .sqlite or .sqlite3.");
        String id = target == null ? UUID.randomUUID().toString() : target.id();
        Files.createDirectories(root);
        var temp = Files.createTempFile(root,"upload-",".part");
        var dest = root.resolve(id+".db");
        try {
            file.transferTo(temp);
            inspect(temp, limits.maxColumns(), target != null);
            if (target != null) return replace(target, temp, dest);
            Files.move(temp,dest,StandardCopyOption.ATOMIC_MOVE);
            try {
                store.db.update("INSERT INTO datasets VALUES(?,?)",id,name);
            } catch (RuntimeException e) {
                Files.deleteIfExists(dest);
                throw e;
            }
            return dataset(id,name);
        } finally {
            Files.deleteIfExists(temp);
        }
    }

    private Dataset replace(Dataset target, Path temp, Path dest) throws IOException {
        // Staging and validation happen outside this lock. A run must see the same
        // file across all its tool calls, even when it pauses for clarification.
        synchronized (store) {
            String id = target.id();
            if (!target.revision().equals(revisions.get(id))) throw stale();
            if (store.db.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM runs r JOIN bindings b ON b.chat=r.chat
                    WHERE b.dataset=? AND r.status IN ('QUEUED','RUNNING','WAITING_FOR_USER'))
                """, Boolean.class, id))
                throw new UpdateConflict("This dataset has active runs. Finish them, including pending clarifications, before updating.");
            for (String suffix : List.of("-wal","-shm","-journal"))
                if (!Files.notExists(Path.of(dest + suffix), LinkOption.NOFOLLOW_LINKS))
                    throw new UpdateConflict("The database has SQLite sidecar files. Close other connections before updating.");
            Files.move(temp, dest, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            revisions.put(id, UUID.randomUUID().toString());
            return dataset(id, target.name());
        }
    }
}

// The servlet can reject a multipart request before Spring selects the controller.
@RestControllerAdvice
final class UploadErrors {
    private final WorkspaceSettings settings;

    UploadErrors(WorkspaceSettings settings) { this.settings = settings; }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    @ResponseStatus(CONTENT_TOO_LARGE)
    Map<String,String> tooLarge(MaxUploadSizeExceededException error) {
        long bytes = error.getMaxUploadSize();
        long mb = bytes > 0 ? bytes / (1024L * 1024) : settings.values().uploadMb();
        return Map.of("error", mb > 0 ? "This file exceeds the current upload limit of " + mb
            + " MB. Adjust it in Settings under Dataset uploads." : "The server rejected the upload size.");
    }

    @ExceptionHandler(Datasets.InvalidDataset.class)
    @ResponseStatus(BAD_REQUEST)
    Map<String,String> invalid(Datasets.InvalidDataset error) {
        return Map.of("error", error.getMessage());
    }

    @ExceptionHandler(Datasets.UpdateConflict.class)
    @ResponseStatus(CONFLICT)
    Map<String,String> conflict(Datasets.UpdateConflict error) {
        return Map.of("error", error.getMessage());
    }
}
