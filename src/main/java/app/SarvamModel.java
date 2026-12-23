package app;

import com.google.adk.models.*;
import com.google.adk.models.chat.ChatCompletionsHttpClient;
import com.google.adk.models.chat.ChatCompletionsClient;
import com.google.genai.types.HttpOptions;
import io.reactivex.rxjava3.core.Flowable;
import io.reactivex.rxjava3.schedulers.Schedulers;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;

final class SarvamModel extends BaseLlm implements AutoCloseable {
    private final java.util.concurrent.ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
    private final ChatCompletionsClient client;
    private final Semaphore permits;
    private final io.reactivex.rxjava3.core.Scheduler waits =
        Schedulers.from(executor, true);

    SarvamModel(String key, int limit) {
        this(key, limit, null);
    }

    SarvamModel(String key, int limit, ChatCompletionsClient provider) {
        super("deepseekv4.1-flash-1214");
        if (limit < 1) throw new IllegalArgumentException("Invalid model limit");
        permits = new Semaphore(limit, true);
        client = provider != null ? provider : new ChatCompletionsHttpClient(HttpOptions.builder()
            .baseUrl("https://api.sarvam.ai/v2/")
            .headers(Map.of("Authorization", "Bearer " + key))
            .timeout(60000).build(), executor);
    }

    @Override public Flowable<LlmResponse> generateContent(LlmRequest request, boolean stream) {
        // Eager cleanup releases before downstream agents schedule another call.
        return io.reactivex.rxjava3.core.Single.using(
            () -> { permits.acquire(); return permits; },
            lock -> client.complete(request.toBuilder().model(model()).build(), false).singleOrError(),
            Semaphore::release, true).subscribeOn(waits).toFlowable();
    }

    @Override public void close() { executor.close(); }

    @Override public BaseLlmConnection connect(LlmRequest request) {
        throw new UnsupportedOperationException("Live audio not supported");
    }
}
