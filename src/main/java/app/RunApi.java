package app;

import com.google.adk.models.chat.ChatCompletionsClient;
import java.util.List;
import java.util.Set;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.http.ResponseEntity;
import app.RunStore.*;

@RestController
@RequestMapping("/api")
final class RunApi implements AutoCloseable {
    private final RunStore store;
    private final ChatAgent agent;
    private final Datasets datasets;
    private final WorkspaceSettings settings;
    private final ApiKeySettings keys;
    // Every step and clarification in a run uses the same account and limits.
    private record Execution(WorkspaceSettings.Values limits, ChatTools tools, ChatCompletionsClient client) {}
    private final ConcurrentMap<UUID,Execution> executions = new ConcurrentHashMap<>();
    private final ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();

    RunApi(RunStore store, ChatAgent agent, WorkspaceSettings settings, ApiKeySettings keys, Datasets datasets) {
        this.datasets = datasets;
        this.store = store;
        this.agent = agent;
        this.settings = settings;
        this.keys = keys;
    }

    @GetMapping("/model")
    ModelCatalog.Info model() { return keys.catalog().get(); }

    record Save(UUID chatId, String question, UUID runId) {}

    @ExceptionHandler(Busy.class)
    ResponseEntity<?> busy(Busy conflict) {
        return ResponseEntity.status(409).body(java.util.Map.of(
            "error", "Chat already active", "activeRunId", conflict.activeRunId));
    }

    @PostMapping("/questions")
    Question save(@RequestBody Save input) {
        return store.save(input.chatId(), input.question(), input.runId());
    }

    @PostMapping("/runs")
    ResponseEntity<Run> submit(@RequestBody Request input) {
        var client = keys.client();
        var accepted = store.accept(input,client != null);
        var run = accepted.run();
        if (!accepted.fresh()) return ResponseEntity.ok(run);
        executions.put(run.id(),new Execution(settings.values(),new ChatTools(store.memory,run),client));
        dispatch(run);
        return ResponseEntity.accepted().body(run);
    }

    private void dispatch(Run run) {
        try {
            workers.execute(() -> execute(run));
        } catch (RejectedExecutionException e) {
            executions.remove(run.id());
            store.finish(run.id(), null, "Executor unavailable. Retry as a new run.");
        }
    }

    private void execute(Run run) {
        boolean paused = false;
        try {
            if (!store.start(run.id())) return;
            var execution = executions.get(run.id());
            String answer = ChatHelp.reply(run.question(), () -> datasets.schema(store.memory.dataset(run.chatId())));
            if (answer == null) answer = agent.answer(run,execution.limits(),execution.tools(),execution.client());
            if (answer == null) {
                paused = true;
                return;
            }
            if (answer.isBlank()) throw new IllegalStateException();
            store.finish(run.id(), answer, null);
        } catch (ChatAgent.UnverifiedAnswer e) {
            store.finish(run.id(), null, e.getMessage());
        } catch (RuntimeException e) {
            store.memory.failOpen(run.id());
            store.finish(run.id(), null, "Agent execution failed. Check model and MCP availability, then retry.");
        } finally {
            if (!paused) executions.remove(run.id());
        }
    }

    @GetMapping("/runs")
    List<Run> history() { return store.history(); }

    @GetMapping("/runs/{id}")
    Run get(@PathVariable("id") UUID id) { return store.get(id); }

    @GetMapping("/chats/{id}")
    Memory.Chat chat(@PathVariable("id") UUID id) { return store.chat(id); }

    @GetMapping("/runs/{id}/snapshot")
    Memory.Snapshot snapshot(@PathVariable("id") UUID id) { return store.snapshot(id); }

    record Branch(UUID requestId) {}

    @PostMapping("/runs/{id}/branch")
    Binding branch(@PathVariable("id") UUID id, @RequestBody Branch input) {
        return store.branch(id, input.requestId());
    }

    record Reply(String callId, String answer) {}

    @PostMapping("/runs/{id}/reply")
    ResponseEntity<Run> reply(@PathVariable("id") UUID id, @RequestBody Reply input) {
        store.memory.reply(id,input.callId(),input.answer());
        var run = store.get(id);
        dispatch(run);
        return ResponseEntity.accepted().body(run);
    }

    @GetMapping(value="/runs/{id}/events",produces="text/event-stream")
    SseEmitter events(@PathVariable("id") UUID id) {
        var initial = store.snapshot(id);
        var emitter = new SseEmitter(0L);
        var closed = new java.util.concurrent.atomic.AtomicBoolean();
        emitter.onCompletion(() -> closed.set(true));
        emitter.onError(e -> closed.set(true));
        workers.submit(() -> {
            try {
                var snapshot = initial;
                Memory.Snapshot last = null;
                long heartbeat = System.nanoTime();
                while (!closed.get()) {
                    if (!snapshot.equals(last)) {
                        emitter.send(SseEmitter.event().name("snapshot").data(snapshot));
                        last = snapshot;
                    }
                    if (Set.of("COMPLETED","FAILED","INTERRUPTED","CANCELLED").contains(snapshot.run().status())) {
                        emitter.complete();
                        return;
                    }
                    if (System.nanoTime()-heartbeat > TimeUnit.SECONDS.toNanos(10)) {
                        emitter.send(SseEmitter.event().comment("keepalive"));
                        heartbeat = System.nanoTime();
                    }
                    Thread.sleep(150);
                    snapshot = store.snapshot(id);
                }
            } catch (IOException ignored) {
                // Servlet container handles the disconnect. The run continues independently.
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                emitter.complete();
            } catch (RuntimeException e) {
                emitter.completeWithError(e);
            }
        });
        return emitter;
    }

    @Override public void close() { workers.shutdownNow(); }
}
