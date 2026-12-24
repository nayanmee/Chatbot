package app;

import com.google.adk.models.*;
import com.google.adk.models.chat.ChatCompletionsHttpClient;
import com.google.adk.models.chat.ChatCompletionsClient;
import com.google.genai.types.Content;
import com.google.genai.types.HttpOptions;
import io.reactivex.rxjava3.core.Flowable;
import io.reactivex.rxjava3.schedulers.Schedulers;
import java.util.Map;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;

final class ProviderModel extends BaseLlm implements AutoCloseable {
    static final String MODEL_ID = "deepseekv4.1-flash-1214";
    static final String API = "https://api.sarvam.ai/v2/";
    private final java.util.concurrent.ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
    final ChatCompletionsClient defaultClient;
    private final ModelPermits permits;
    private final io.reactivex.rxjava3.core.Scheduler waits =
        Schedulers.from(executor, true);

    ProviderModel(String key, int limit) {
        this(key, limit, null);
    }

    ProviderModel(String key, int limit, ChatCompletionsClient provider) {
        super(MODEL_ID);
        if (limit < 1) throw new IllegalArgumentException("Invalid model limit");
        permits = new ModelPermits(limit);
        defaultClient = provider != null ? provider : clientFor(key);
    }

    ChatCompletionsClient clientFor(String key) {
        if (key == null || key.isBlank()) return null;
        return new ChatCompletionsHttpClient(HttpOptions.builder()
            .baseUrl(API)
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
        return invoke(defaultClient,request, null, null, "MODEL", null);
    }

    BaseLlm traced(ChatCompletionsClient client, Memory memory, java.util.UUID run, String kind, int remaining,
                   AnswerChecks checks) {
        var calls = new AtomicInteger(remaining);
        return new BaseLlm(model()) {
            @Override public Flowable<LlmResponse> generateContent(LlmRequest request, boolean stream) {
                // Reserve the last dispatch for synthesis. Another tool request could
                // otherwise consume the entire budget with no turn left for an answer.
                int left = calls.decrementAndGet();
                if (left==1) {
                    request = request.toBuilder().appendInstructions(List.of(
                        "Last tool opportunity. If the meaning is still ambiguous, call ask_user alone. "
                        + "Otherwise prioritize the requested calculation. The next call can only write an answer.")).build();
                } else if (left==0) {
                    var last = request.toBuilder().tools(Map.of());
                    request.config().ifPresent(c -> last.config(c.toBuilder().tools(List.of()).build()));
                    request = last.appendInstructions(List.of(
                        "This is the final call. Tools are disabled. Return only a Markdown answer, never "
                        + "tool calls or their arguments. Use verified results for the current request. "
                        + "If evidence is insufficient, explain what is missing without guessing.")).build();
                }
                // A correction reuses the ADK session. Keep genuine tool calls and results,
                // but do not send a rejected text payload back as an example to imitate.
                var contents = request.contents().stream().map(ProviderModel::safeContext).toList();
                return invoke(client,request.toBuilder().contents(contents).build(), memory, run, kind, checks);
            }
            @Override public BaseLlmConnection connect(LlmRequest request) {
                return ProviderModel.this.connect(request);
            }
        };
    }

    private static Content safeContext(Content content) {
        if (content.role().orElse("").equals("model") && AnswerChecks.hasToolText(ChatAgent.visible(content))
                && content.parts().orElse(List.of()).stream().noneMatch(p -> p.functionCall().isPresent()))
            return ChatAgent.message("model","[Invalid tool request omitted]");
        return content;
    }

    private Flowable<LlmResponse> invoke(ChatCompletionsClient client, LlmRequest request, Memory memory,
                                        java.util.UUID run, String kind, AnswerChecks checks) {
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
                        Integer prompt = response.usageMetadata().flatMap(u -> u.promptTokenCount())
                            .filter(n -> n > 0).orElse(null);
                        String tokens = response.usageMetadata().flatMap(u -> u.totalTokenCount())
                            .map(n -> n+" tokens · ").orElse("");
                        String output = response.content().map(c -> {
                            var tools = c.parts().orElse(java.util.List.of()).stream()
                                .flatMap(p -> p.functionCall().stream())
                                .map(f -> f.name().orElse("tool")).toList();
                            if (!tools.isEmpty()) return "Requested "+tools;
                            String draft = ChatAgent.visible(c);
                            // SSE exposes this span before the agent accepts a final answer.
                            if (checks != null && AnswerChecks.invalidDraft(draft) == null
                                    && checks.fallback(Memory.clean(draft)) != null)
                                return "No supporting dataset result. Draft withheld.";
                            return draft;
                        }).orElse("");
                        var invalid = AnswerChecks.invalidDraft(output);
                        if (invalid == null) memory.end(span,"COMPLETED",tokens+output,prompt);
                        else memory.end(span,"FAILED",tokens+invalid.failure,prompt);
                    });
            },
            Semaphore::release, true).subscribeOn(waits).toFlowable();
    }

    @Override public void close() { executor.close(); }

    @Override public BaseLlmConnection connect(LlmRequest request) {
        throw new UnsupportedOperationException("Live audio not supported");
    }
}
