package app;

import com.google.adk.models.*;
import com.google.adk.models.chat.ChatCompletionsHttpClient;
import com.google.adk.models.chat.ChatCompletionsClient;
import com.google.genai.types.HttpOptions;
import io.reactivex.rxjava3.core.Flowable;
import io.reactivex.rxjava3.schedulers.Schedulers;
import java.util.Map;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;

final class SarvamModel extends BaseLlm implements AutoCloseable {
    private final java.util.concurrent.ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
    private final ChatCompletionsClient client;
    private final ModelPermits permits;
    private final io.reactivex.rxjava3.core.Scheduler waits =
        Schedulers.from(executor, true);

    SarvamModel(String key, int limit) {
        this(key, limit, null);
    }

    SarvamModel(String key, int limit, ChatCompletionsClient provider) {
        super("deepseekv4.1-flash-1214");
        if (limit < 1) throw new IllegalArgumentException("Invalid model limit");
        permits = new ModelPermits(limit);
        client = provider != null ? provider : new ChatCompletionsHttpClient(HttpOptions.builder()
            .baseUrl("https://api.sarvam.ai/v2/")
            .headers(Map.of("Authorization", "Bearer " + key))
            .timeout(60000).build(), executor);
    }

    void resize(int nextLimit) {
        permits.resize(nextLimit);
    }

    private static final class ModelPermits extends Semaphore {
        private int limit;

        ModelPermits(int limit) {
            super(limit, true);
            this.limit = limit;
        }

        synchronized void resize(int nextLimit) {
            if (nextLimit < 1) throw new IllegalArgumentException("Invalid model limit");
            // Keep the same fair queue. A negative balance drains as active calls finish.
            if (nextLimit < limit) reducePermits(limit - nextLimit);
            if (nextLimit > limit) release(nextLimit - limit);
            limit = nextLimit;
        }
    }

    @Override public Flowable<LlmResponse> generateContent(LlmRequest request, boolean stream) {
        return invoke(request, null, null, "MODEL");
    }

    BaseLlm traced(Memory memory, java.util.UUID run, String kind) {
        return traced(memory,run,kind,Integer.MAX_VALUE);
    }

    BaseLlm traced(Memory memory, java.util.UUID run, String kind, int remaining) {
        var calls = new AtomicInteger(remaining);
        return new BaseLlm(model()) {
            @Override public Flowable<LlmResponse> generateContent(LlmRequest request, boolean stream) {
                // Reserve the last dispatch for synthesis. Another tool request could
                // otherwise consume the entire budget with no turn left for an answer.
                if (calls.decrementAndGet()==0) {
                    var last = request.toBuilder().tools(Map.of());
                    request.config().ifPresent(c -> last.config(c.toBuilder().tools(List.of()).build()));
                    request = last.appendInstructions(List.of(
                        "This is the final call. Answer from verified results for the current request. "
                        + "If evidence is insufficient, explain the limitation without guessing.")).build();
                }
                return invoke(request, memory, run, kind);
            }
            @Override public BaseLlmConnection connect(LlmRequest request) {
                return SarvamModel.this.connect(request);
            }
        };
    }

    private Flowable<LlmResponse> invoke(LlmRequest request, Memory memory, java.util.UUID run, String kind) {
        long waiting = memory == null ? 0 : memory.begin(run, "WAIT", "model permit", "");
        // Eager cleanup releases before downstream agents schedule another call.
        return io.reactivex.rxjava3.core.Single.using(
            () -> { permits.acquire(); return permits; },
            lock -> {
                if (memory != null) memory.end(waiting, "COMPLETED", "");
                long span = memory == null ? 0 : memory.begin(run, kind, model(),
                    request.contents().stream().map(c -> c.role().orElse("message")+": "+
                        ChatAgent.visible(c)).collect(java.util.stream.Collectors.joining("\n")));
                return client.complete(request.toBuilder().model(model()).build(), false).singleOrError()
                    .doOnSuccess(response -> {
                        if (memory == null) return;
                        String tokens = response.usageMetadata().flatMap(u -> u.totalTokenCount())
                            .map(n -> n+" tokens · ").orElse("");
                        String output = response.content().map(c -> {
                            var tools = c.parts().orElse(java.util.List.of()).stream()
                                .flatMap(p -> p.functionCall().stream())
                                .map(f -> f.name().orElse("tool")).toList();
                            return tools.isEmpty() ? ChatAgent.visible(c) : "Requested "+tools;
                        }).orElse("");
                        memory.end(span,"COMPLETED",tokens+output);
                    });
            },
            Semaphore::release, true).subscribeOn(waits).toFlowable();
    }

    @Override public void close() { executor.close(); }

    @Override public BaseLlmConnection connect(LlmRequest request) {
        throw new UnsupportedOperationException("Live audio not supported");
    }
}
