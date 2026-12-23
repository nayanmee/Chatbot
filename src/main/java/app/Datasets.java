package app;

import java.io.IOException;
import java.nio.file.*;
import java.sql.*;
import java.util.*;
import org.springframework.core.env.Environment;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.*;

@RestController
@RequestMapping("/api")
final class Datasets {
    record Dataset(String id, String name) {}
    record Column(String tableName, String name, String type) {}
    record Binding(UUID chatId, String datasetId) {}
    private final RunStore store;
    private final Path root;

    Datasets(RunStore store, Environment env) {
        this.store = store;
        root = Path.of(env.getProperty("DATASET_ROOT","target/fixtures")).toAbsolutePath();
    }

    @GetMapping("/datasets")
    List<Dataset> list() {
        return store.db.query("SELECT * FROM datasets ORDER BY rowid",
            (r,i) -> new Dataset(r.getString(1),r.getString(2)));
    }

    @GetMapping("/questions")
    List<RunStore.Question> questions() {
        return store.db.query("SELECT * FROM questions ORDER BY rowid DESC",
            (r,i) -> new RunStore.Question(UUID.fromString(r.getString(1)),UUID.fromString(r.getString(2)),r.getString(3)));
    }

    @GetMapping("/bindings")
    List<Binding> bindings() {
        // Older support chats predate the upload registry. Resolve them on the server
        // so an incomplete browser cache never needs to guess ownership.
        return store.db.query("""
            SELECT chat,dataset FROM bindings
            UNION ALL
            SELECT chat,'support' FROM (SELECT chat FROM runs UNION SELECT chat FROM questions) AS history
            WHERE NOT EXISTS (SELECT 1 FROM bindings b WHERE b.chat=history.chat)
            """, (r,i) ->
            new Binding(UUID.fromString(r.getString(1)),r.getString(2)));
    }

    @PostMapping("/datasets/{id}/chats")
    Binding bind(@PathVariable("id") String id) {
        UUID chat = UUID.randomUUID();
        if (store.db.update("INSERT INTO bindings SELECT ?,id FROM datasets WHERE id=?",chat.toString(),id)==0)
            throw new ResponseStatusException(NOT_FOUND);
        return new Binding(chat,id);
    }

    @GetMapping("/datasets/{id}/schema")
    List<Column> schema(@PathVariable("id") String id) {
        if (list().stream().noneMatch(d -> d.id().equals(id))) throw new ResponseStatusException(NOT_FOUND);
        return inspect(root.resolve(id+".db"));
    }

    private List<Column> inspect(Path path) {
        List<Column> columns = new ArrayList<>();
        try (var c = DriverManager.getConnection("jdbc:sqlite:"+path.toUri()+"?mode=ro&immutable=1");
             var statement = c.createStatement()) {
            statement.execute("PRAGMA trusted_schema=OFF");
            statement.setQueryTimeout(4);
            try (var result = statement.executeQuery("""
                SELECT t.name,p.name,p.type FROM pragma_table_list t JOIN pragma_table_info(t.name) p
                WHERE t.schema='main' AND t.type='table' AND t.name NOT LIKE 'sqlite_%' LIMIT 501
                """)) {
                while (result.next()) columns.add(new Column(result.getString(1),result.getString(2),result.getString(3)));
            }
        } catch (SQLException e) {
            throw new ResponseStatusException(BAD_REQUEST,"Cannot read SQLite schema");
        }
        if (columns.isEmpty() || columns.size()>500) throw new ResponseStatusException(BAD_REQUEST);
        return columns;
    }

    @PostMapping("/datasets")
    Dataset upload(@RequestParam("file") MultipartFile file) throws IOException {
        String name = Objects.toString(file.getOriginalFilename(),"");
        if (!name.matches("(?i)[^/\\\\]{1,120}\\.(db|sqlite|sqlite3)")) throw new ResponseStatusException(BAD_REQUEST);
        String id = UUID.randomUUID().toString();
        Files.createDirectories(root);
        var temp = Files.createTempFile(root,"upload-",".part");
        var dest = root.resolve(id+".db");
        try {
            file.transferTo(temp);
            inspect(temp);
            Files.move(temp,dest,StandardCopyOption.ATOMIC_MOVE);
            try {
                store.db.update("INSERT INTO datasets VALUES(?,?)",id,name);
            } catch (RuntimeException e) {
                Files.deleteIfExists(dest);
                throw e;
            }
            return new Dataset(id,name);
        } finally {
            Files.deleteIfExists(temp);
        }
    }
}
