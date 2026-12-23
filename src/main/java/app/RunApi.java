package app;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.http.ResponseEntity;
import app.RunStore.*;

@RestController
@RequestMapping("/api")
final class RunApi implements AutoCloseable {
    interface Agent { String answer(String question); }
    private final RunStore store;
    private final Agent agent;
    private final ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();

    RunApi(RunStore store, Agent agent) {
        this.store = store;
        this.agent = agent;
    }

    record Save(UUID chatId, String question) {}

    @ExceptionHandler(Busy.class)
    ResponseEntity<?> busy(Busy conflict) {
        return ResponseEntity.status(409).body(java.util.Map.of(
            "error", "Chat already active", "activeRunId", conflict.activeRunId));
    }

    @PostMapping("/questions")
    Question save(@RequestBody Save input) {
        return store.save(input.chatId(), input.question());
    }

    @PostMapping("/runs")
    ResponseEntity<Run> submit(@RequestBody Request input) {
        var accepted = store.accept(input);
        var run = accepted.run();
        if (!accepted.fresh()) return ResponseEntity.ok(run);
        try {
            workers.execute(() -> execute(run));
        } catch (RejectedExecutionException e) {
            store.finish(run.id(), null, "Executor unavailable. Retry as a new run.");
        }
        return ResponseEntity.accepted().body(run);
    }

    private void execute(Run run) {
        try {
            if (!store.start(run.id())) return;
            String answer = agent.answer(run.question());
            if (answer == null || answer.isBlank()) throw new IllegalStateException();
            store.finish(run.id(), answer, null);
        } catch (RuntimeException e) {
            store.finish(run.id(), null, "Agent execution failed. Check model and MCP availability, then retry.");
        }
    }

    @GetMapping("/runs")
    List<Run> history() { return store.history(); }

    @GetMapping("/runs/{id}")
    Run get(@PathVariable("id") UUID id) { return store.get(id); }

    @Override public void close() { workers.shutdownNow(); }
}
