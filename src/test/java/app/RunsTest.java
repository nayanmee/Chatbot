package app;

import com.fasterxml.jackson.databind.*;
import com.google.adk.models.LlmResponse;
import com.google.adk.models.chat.ChatCompletionsClient;
import com.google.genai.types.Content;
import com.google.genai.types.Part;
import io.reactivex.rxjava3.core.Flowable;
import java.net.URI;
import java.net.http.*;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.server.servlet.context.ServletWebServerApplicationContext;
import static java.util.concurrent.TimeUnit.SECONDS;
import static org.junit.jupiter.api.Assertions.*;

@Timeout(40)
class RunsTest {
    static final ObjectMapper json = new ObjectMapper();
    static final HttpClient client = HttpClient.newHttpClient();
    @TempDir Path dir;
    ServletWebServerApplicationContext server;
    URI runs;
    final BlockingQueue<CompletableFuture<String>> entered = new LinkedBlockingQueue<>();
    final AtomicInteger active = new AtomicInteger(), peak = new AtomicInteger(), calls = new AtomicInteger();

    // Independently count at the actual transport seam, below the production semaphore.
    final ChatCompletionsClient fake = (request, stream) -> Flowable.fromCallable(() -> {
        calls.incrementAndGet();
        peak.accumulateAndGet(active.incrementAndGet(), Math::max);
        var gate = new CompletableFuture<String>();
        entered.add(gate);
        try {
            String text = gate.get(20, SECONDS);
            return LlmResponse.builder().content(Content.builder().role("model")
                .parts(List.of(Part.fromText(text))).build()).build();
        } finally {
            active.decrementAndGet();
        }
    });

    void boot(int cap) {
        server = (ServletWebServerApplicationContext) new SpringApplicationBuilder(Application.class)
            .profiles("offline").initializers(ctx -> ctx.getBeanFactory().registerSingleton("fake", fake))
            .run("--server.port=0", "--server.address=127.0.0.1", "--spring.main.banner-mode=off",
                 "--logging.level.root=WARN","--RUN_DB=" + dir.resolve("history.db"), "--MODEL_LIMIT=" + cap);
        runs = URI.create("http://127.0.0.1:" + server.getWebServer().getPort() + "/api/runs");
    }

    @AfterEach void stop() { if (server != null) server.close(); }

    JsonNode post(URI url, Object data, int status) throws Exception {
        var request = HttpRequest.newBuilder(url).header("Content-Type","application/json")
            .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(data))).build();
        var response = client.send(request, HttpResponse.BodyHandlers.ofString());
        assertEquals(status, response.statusCode(), response.body());
        return json.readTree(response.body());
    }

    JsonNode get(String suffix) throws Exception {
        return json.readTree(client.send(HttpRequest.newBuilder(URI.create(runs + suffix)).GET().build(),
            HttpResponse.BodyHandlers.ofString()).body());
    }

    UUID save() throws Exception {
        var q = post(runs.resolve("questions"), Map.of("chatId", UUID.randomUUID(),"question","Count chats"),200);
        return UUID.fromString(q.get("id").asText());
    }

    CompletableFuture<String> nextCall() throws Exception {
        var gate = entered.poll(8, SECONDS);
        assertNotNull(gate, () -> "No model call. History: " + server.getBean(RunStore.class).history());
        return gate;
    }

    JsonNode await(UUID id, String status) throws Exception {
        long until = System.nanoTime() + Duration.ofSeconds(6).toNanos();
        JsonNode row;
        do {
            row = get("/" + id);
            if (status.equals(row.path("status").asText())) return row;
            Thread.sleep(20);
        } while (System.nanoTime() < until);
        throw new AssertionError(row);
    }

    @Test void fiveDistinctRequestsAcrossBothClients() throws Exception {
        boot(2);
        var saved = save();
        var barrier = new CyclicBarrier(5);
        var ids = new HashSet<UUID>();
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<UUID>> futures = new ArrayList<>();
            for (int i = 0; i < 5; i++) {
                boolean cli = i % 2 == 0;
                futures.add(pool.submit(() -> {
                    barrier.await(5, SECONDS);
                    var key = UUID.randomUUID();
                    if (cli) return RunQuestion.submit(runs, saved, key);
                    return UUID.fromString(post(runs, Map.of("requestId", key,
                        "savedQuestionId", saved,"source","WEB"), 202).get("id").asText());
                }));
            }
            for (var f : futures) ids.add(f.get(8, SECONDS));
        }
        assertEquals(5, ids.size());
        var first = nextCall();
        var second = nextCall();
        var history = get("");
        assertEquals(5, history.size());
        for (var row : history) {
            assertTrue(ids.contains(UUID.fromString(row.get("id").asText())));
            assertTrue(Set.of("QUEUED","RUNNING").contains(row.get("status").asText()));
        }
        assertEquals(2, calls.get());
        assertEquals(2, active.get());
        first.complete("first");
        var third = nextCall();
        assertFalse(second.isDone());
        assertEquals(2, active.get());
        second.complete("second");
        third.complete("third");
        nextCall().complete("fourth");
        nextCall().complete("fifth");
        for (var id : ids) assertFalse(await(id,"COMPLETED").get("answer").asText().isBlank());
        assertEquals(5, calls.get());
        assertEquals(2, peak.get());
        assertEquals(0, active.get());
    }

    @Test void duplicateRaceLostResponseAndRestart() throws Exception {
        boot(2);
        var saved = save();
        var key = UUID.randomUUID();
        var barrier = new CyclicBarrier(10);
        var ids = new HashSet<UUID>();
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<UUID>> requests = new ArrayList<>();
            for (int i=0; i<10; i++) {
                requests.add(pool.submit(() -> {
                    barrier.await(5, SECONDS);
                    return RunQuestion.submit(runs, saved, key);
                }));
            }
            for (var f : requests) ids.add(f.get(8, SECONDS));
        }
        assertEquals(1, ids.size());
        var original = ids.iterator().next();
        var call = nextCall();
        assertEquals(original, RunQuestion.submit(runs, saved, key));
        assertEquals(1, get("").size());
        assertEquals(1, calls.get());
        post(runs, Map.of("requestId",key,"savedQuestionId",save(),"source","CLI"),409);
        call.complete("original result");
        var before = await(original,"COMPLETED");
        assertEquals("original result", before.path("answer").asText());
        server.close();
        boot(2);
        assertEquals(original, RunQuestion.submit(runs, saved, key));
        assertEquals(before, get("/" + original));
        assertEquals(1, calls.get());
        var rerun = RunQuestion.submit(runs, saved, UUID.randomUUID());
        assertNotEquals(original, rerun);
        nextCall().complete("changed result");
        assertEquals("changed result", await(rerun,"COMPLETED").get("answer").asText());
        assertEquals(before, get("/" + original));
        assertEquals(2, calls.get());
    }

    @Test void interactiveSlotAndFailureCleanupAtLimitOne() throws Exception {
        boot(1);
        var chat = UUID.randomUUID();
        var request = new RunStore.Request(UUID.randomUUID(), chat, "first", null, RunStore.Source.WEB);
        var first = post(runs, request, 202);
        var call = nextCall();
        var other = new RunStore.Request(UUID.randomUUID(), chat, "next", null, RunStore.Source.WEB);
        assertEquals(first.get("id"), post(runs, other, 409).get("activeRunId"));
        assertEquals(first.get("id"), post(runs, request, 200).get("id"));
        var independent = RunQuestion.submit(runs, save(), UUID.randomUUID());
        await(independent, "RUNNING");
        assertNull(entered.poll(200, TimeUnit.MILLISECONDS));
        call.completeExceptionally(new IllegalStateException("private provider detail"));
        var failure = await(UUID.fromString(first.get("id").asText()), "FAILED");
        assertFalse(failure.toString().contains("private provider detail"));
        nextCall().complete("released");
        await(independent,"COMPLETED");
        var second = post(runs, other, 202);
        nextCall().complete("next");
        await(UUID.fromString(second.get("id").asText()), "COMPLETED");
        assertEquals(1,peak.get());
    }

    @Test void recoverAbandonedRunsWithoutAutomaticReplay() throws Exception {
        // Write the same durable state left by a process that stopped without shutdown hooks.
        var store = new RunStore(dir.resolve("history.db").toString());
        var saved = store.save(UUID.randomUUID(),"count").id();
        var keys = List.of(UUID.randomUUID(), UUID.randomUUID());
        var abandoned = keys.stream().map(key -> store.accept(
            new RunStore.Request(key,null,null,saved, RunStore.Source.CLI)).run()).toList();
        assertTrue(store.start(abandoned.getFirst().id()));
        boot(2);
        for (var run : abandoned) {
            assertEquals(run.id(), RunQuestion.submit(runs, saved, run.requestId()));
            assertEquals("INTERRUPTED", get("/" + run.id()).get("status").asText());
        }
        assertEquals(0, calls.get());
    }
}
