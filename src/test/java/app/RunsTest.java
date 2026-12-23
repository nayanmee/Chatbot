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

    final BlockingQueue<String> contexts = new LinkedBlockingQueue<>();
    final Queue<Boolean> offersTools = new ConcurrentLinkedQueue<>();
    final Queue<Part> scripted = new ConcurrentLinkedQueue<>();

    // Independently count at the actual transport seam, below the production semaphore.
    final ChatCompletionsClient fake = (request, stream) -> Flowable.fromCallable(() -> {
        contexts.add(request.contents().toString());
        offersTools.add(!request.tools().isEmpty() || !request.config().flatMap(c -> c.tools()).orElse(List.of()).isEmpty());
        calls.incrementAndGet();
        peak.accumulateAndGet(active.incrementAndGet(), Math::max);
        var gate = new CompletableFuture<String>();
        entered.add(gate);
        try {
            String text = gate.get(20, SECONDS);
            Part scriptedPart = scripted.poll();
            return LlmResponse.builder().content(Content.builder().role("model")
                .parts(List.of(scriptedPart == null ? Part.fromText(text) : scriptedPart)).build()).build();
        } finally {
            active.decrementAndGet();
        }
    });

    void boot(int cap) {
        server = (ServletWebServerApplicationContext) new SpringApplicationBuilder(Application.class)
            .profiles("offline").initializers(ctx -> ctx.getBeanFactory().registerSingleton("fake", fake))
            .run("--COMPACT_TOKENS=40","--server.port=0", "--server.address=127.0.0.1", "--spring.main.banner-mode=off",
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

    private JsonNode settings() throws Exception {
        var url = runs.resolve("settings");
        var request = HttpRequest.newBuilder(url).GET().build();
        return json.readTree(client.send(request, HttpResponse.BodyHandlers.ofString()).body());
    }

    private void changeModelLimit(int limit) throws Exception {
        var settings = settings();
        var values = settings.withObject("/values").put("modelLimit", limit);
        var updated = post(runs.resolve("settings"), Map.of("version", settings.get("version"), "values", values), 200);
        assertEquals(limit, updated.path("values").path("modelLimit").asInt());
    }

    @Test void settingsValidateAtomicallyAndSurviveRestart() throws Exception {
        boot(2);
        var url = runs.resolve("settings");
        var initial = settings();
        assertEquals(initial.get("values"), initial.get("defaults"));
        var changes = initial.withObject("/values").deepCopy().put("modelLimit",3);
        var update = Map.of("version", initial.get("version"), "values", changes);
        for (var key : WorkspaceSettings.BOUNDS.keySet()) {
            var max = initial.at("/bounds/"+key+"/max");
            changes.put(key, max.isNull() ? -2 : max.asInt()+1);
            post(url,update,400);
            changes.put(key, 1.5);
            post(url,update,400);
            changes.put(key, 0);
            post(url,update,400);
            changes.remove(key);
            post(url,update,400);
            changes.set(key,initial.get("values").get(key));
        }
        changes.put("unexpected",1);
        post(url,update,400);
        assertEquals(initial, settings());
        changes.remove("unexpected");
        changes.put("uploadMb",1024).put("modelLimit",3);
        var saved = post(url,update,200);
        changes.put("uploadMb",1);
        post(url,update,409);
        assertEquals(saved,settings());
        server.close();
        boot(2);
        assertEquals(saved,settings());
        assertEquals(1024,settings().at("/values/uploadMb").asInt());
        post(runs.resolve("settings"),Map.of("version",saved.get("version"),"values",saved.get("defaults")),200);
        server.close();
        boot(1);
        assertEquals(1,settings().at("/values/modelLimit").asInt());
        assertEquals(32,settings().at("/values/uploadMb").asInt());
        assertEquals(0,calls.get());
    }

    @Test void settingsRemainStableAcrossClarification() throws Exception {
        boot(2);
        var chat = UUID.randomUUID();
        var id = turn(chat,"What is the latency?");
        tool("ask_user",Map.of("question","Human or bot?","options",List.of()));
        nextCall().complete("ask");
        await(id,"WAITING_FOR_USER");
        var initial = settings();
        var fields = initial.withObject("/values").put("maxModelCalls",2)
            .put("compactTokens",1).put("recentTurns",1);
        post(runs.resolve("settings"),Map.of("version",initial.get("version"),"values",fields),200);
        var call = get("/"+id+"/snapshot").at("/pending/callId").asText();
        post(runs.resolve("runs/"+id+"/reply"),Map.of("callId",call,"answer","Human"),202);
        tool("save_preference",Map.of("key","format","value","short"));
        nextCall().complete("save");
        nextCall().complete("Original answer");
        await(id,"COMPLETED");
        assertEquals(3,calls.get());
        var second = turn(chat,"Next question");
        nextCall().complete("Next answer");
        await(second,"COMPLETED");
        contexts.clear();
        offersTools.clear();
        var third = turn(chat,"One more");
        nextCall().complete("Earlier summary");
        nextCall().complete("Final answer");
        await(third,"COMPLETED");
        assertTrue(contexts.remove().contains("Original answer"));
        var latest = contexts.remove();
        assertTrue(latest.contains("Next answer") && !latest.contains("Original answer"));
        assertEquals(2, offersTools.size());
        offersTools.remove();
        assertFalse(offersTools.remove(), "Compaction leaves only the final model call");
    }

    @Test void liveLimitAcrossClients() throws Exception {
        boot(1);
        var saved = save();
        var web = turn(UUID.randomUUID(), "First web request");
        var first = nextCall();
        var cli = RunQuestion.submit(runs, saved, UUID.randomUUID());
        await(cli, "RUNNING");
        assertNull(entered.poll(200, TimeUnit.MILLISECONDS));

        // Growing the limit releases a waiting CLI call before the web call finishes.
        changeModelLimit(3);
        var second = nextCall();
        var anotherWeb = turn(UUID.randomUUID(), "Another web request");
        var third = nextCall();
        assertEquals(3, active.get());

        var queuedCli = RunQuestion.submit(runs, saved, UUID.randomUUID());
        await(queuedCli, "RUNNING");
        changeModelLimit(1);
        assertEquals(3, active.get());
        first.complete("first");
        await(web, "COMPLETED");
        second.complete("second");
        await(cli, "COMPLETED");
        assertNull(entered.poll(200, TimeUnit.MILLISECONDS));
        assertEquals(1, active.get());
        third.complete("third");
        await(anotherWeb, "COMPLETED");

        // A fresh request still shares the lower limit with the previously queued CLI call.
        var fourth = nextCall();
        var lastWeb = turn(UUID.randomUUID(), "Last web request");
        await(lastWeb, "RUNNING");
        assertNull(entered.poll(200, TimeUnit.MILLISECONDS));
        fourth.complete("fourth");
        nextCall().complete("fifth");
        await(queuedCli, "COMPLETED");
        await(lastWeb, "COMPLETED");
        assertEquals(5, calls.get());
        assertEquals(3, peak.get());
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
    private void tool(String name, Map<String,Object> args) {
        scripted.add(Part.builder().functionCall(com.google.genai.types.FunctionCall.builder()
            .name(name).id(UUID.randomUUID().toString()).args(args).build()).build());
    }

    private UUID turn(UUID chat, String question) throws Exception {
        var req = new RunStore.Request(UUID.randomUUID(), chat, question, null, RunStore.Source.WEB);
        return UUID.fromString(post(runs,req,202).get("id").asText());
    }

    @Test void clarificationAndSessionSurviveReconnect() throws Exception {
        boot(1);
        var chat = UUID.randomUUID();
        var id = turn(chat,"Response time?");
        var initial = nextCall();
        var events = HttpRequest.newBuilder(URI.create(runs+"/"+id+"/events"))
            .header("Accept","text/event-stream").GET().build();
        try (var stream = client.send(events,HttpResponse.BodyHandlers.ofLines()).body()) {
            var first = stream.filter(line -> line.startsWith("data:")).findFirst().orElseThrow();
            assertTrue(first.contains("MODEL"));
            assertTrue(first.contains("RUNNING"));
        }
        tool("ask_user",Map.of("question","Human or bot?","options",List.of("Human only","Bot only")));
        initial.complete("ask");
        await(id,"WAITING_FOR_USER");
        var snap = get("/"+id+"/snapshot");
        assertEquals("Bot only",snap.at("/pending/options/1").asText());
        var call = snap.at("/pending/callId").asText();
        assertEquals("Human or bot?",snap.at("/pending/question").asText());
        post(runs, new RunStore.Request(UUID.randomUUID(),chat,"busy",null,RunStore.Source.WEB),409);
        var other = turn(UUID.randomUUID(),"Independent");
        nextCall().complete("Independent reply");
        await(other,"COMPLETED");
        var reply = URI.create(runs+"/"+id+"/reply");
        post(reply,Map.of("callId","wrong","answer","bot"),409);
        var input = Map.of("callId",call,"answer","Human only");
        post(reply,input,202);
        post(reply,input,409);
        tool("save_preference",Map.of("key","format","value","compact tables"));
        nextCall().complete("save");
        nextCall().complete("Answer one");
        await(id,"COMPLETED");
        assertTrue(contexts.stream().anyMatch(text -> text.contains("Human only")));
        var before = get("/"+id+"/snapshot");
        assertFalse(before.hasNonNull("pending"));
        for (var span : before.get("trace")) assertEquals("COMPLETED",span.get("status").asText());
        server.close();
        boot(1);
        assertEquals(before,get("/"+id+"/snapshot"));
        contexts.clear();
        var follow = turn(chat,"And last week?");
        nextCall().complete("Answer two");
        await(follow,"COMPLETED");
        String context = contexts.remove();
        for (var text : List.of("Answer one","Human only","compact tables","And last week?"))
            assertTrue(context.contains(text),context);
        assertFalse(context.contains("Independent reply"));
        var history = json.readTree(client.send(HttpRequest.newBuilder(runs.resolve("chats/"+chat)).GET().build(), HttpResponse.BodyHandlers.ofString()).body());
        assertEquals(2,history.path("turns").size());
    }

    @Test void malformedOptionsDoNotBecomePendingPrompts() {
        for (Object invalid : List.of("A, B", List.of("A","a"), List.of("A",12), List.of(" ")))
            assertNull(Memory.Prompt.parse("id",Map.of("question","Which?", "options",invalid)));
        assertNull(Memory.Prompt.parse("id",Map.of("question","Which?")));
        assertNull(Memory.Prompt.parse("id",Map.of("question"," ", "options",List.of())));
        assertEquals(List.of(),Memory.Prompt.parse("id",Map.of("question","When?","options",List.of())).options());
    }

    @Test void secretsNeverReachTrace() {
        assertFalse(Memory.clean("Authorization: Bearer exampleToken").contains("exampleToken"));
        assertFalse(Memory.clean("payload sk_synthetic_credential").contains("synthetic"));
    }

    @Test void compactionKeepsOriginalHistoryAndRecentTurns() throws Exception {
        boot(1);
        var chat = UUID.randomUUID();
        for (int i=0;i<3;i++) {
            var turn = turn(chat,"Long historical question about a particular time window "+i);
            nextCall().complete("answer "+i);
            await(turn,"COMPLETED");
        }
        contexts.clear();
        var id = turn(chat,"Follow-up");
        nextCall().complete("summary of oldest");
        nextCall().complete("final");
        await(id,"COMPLETED");
        assertTrue(contexts.remove().contains("answer 0"));
        String current = contexts.remove();
        assertTrue(current.contains("summary of oldest"));
        assertTrue(current.contains("answer 1"));
        assertFalse(current.contains("answer 0"));
        assertEquals(4,get("").size());
        assertTrue(get("/"+id+"/snapshot").toString().contains("COMPACTION"));
    }

    @Test void savedRunUsesConfirmedMeaningAndLatestFormatWithoutReplayingOldAnswers() throws Exception {
        boot(1);
        var chat = UUID.randomUUID();
        var id = turn(chat,"Average time?");
        tool("ask_user",Map.of("question","Which field?","options",List.of()));
        nextCall().complete("ask");
        await(id,"WAITING_FOR_USER");
        String call = get("/"+id+"/snapshot").at("/pending/callId").asText();
        post(URI.create(runs+"/"+id+"/reply"),Map.of("callId",call,"answer","human replies"),202);
        nextCall().complete("obsolete value");
        await(id,"COMPLETED");
        var saved = post(runs.resolve("questions"),Map.of("chatId",chat,"question","Average time?"),200);
        var pref = turn(chat,"Always give me a table");
        tool("save_preference",Map.of("key","format","value","table format"));
        nextCall().complete("save");
        nextCall().complete("saved");
        await(pref,"COMPLETED");
        contexts.clear();
        var rerun = RunQuestion.submit(runs,UUID.fromString(saved.get("id").asText()),UUID.randomUUID());
        nextCall().complete("fresh");
        await(rerun,"COMPLETED");
        String actual = contexts.remove();
        assertTrue(actual.contains("human replies"));
        assertTrue(actual.contains("table format"));
        assertFalse(actual.contains("obsolete value"));
    }

    @Test void savedFollowUpUsesOnlyPriorRequestsAndDefinitionsFromThatTurn() throws Exception {
        boot(1);
        var chat = UUID.randomUUID();
        String first = "Count active listings by region. Active means currently open.";
        var base = turn(chat, first);
        nextCall().complete("Old result 54321");
        await(base,"COMPLETED");
        String follow = "Same metric, just the north.";
        var north = turn(chat,follow);
        nextCall().complete("Old result 12345");
        await(north,"COMPLETED");
        var change = turn(chat,"From now on active means open in the past month.");
        tool("save_preference",Map.of("key","metric definition","value","Active means open in the past month"));
        nextCall().complete("remember");
        nextCall().complete("Changed");
        await(change,"COMPLETED");
        var endpoint = runs.resolve("questions");
        post(endpoint,Map.of("runId",north,"chatId",UUID.randomUUID(),"question",follow),400);
        post(endpoint,Map.of("runId",north,"chatId",chat,"question","mismatched"),400);
        var frozen = post(endpoint,Map.of("runId",north,"chatId",chat,"question",follow),200);
        var current = post(endpoint,Map.of("chatId",chat,"question","Count active listings."),200);
        assertEquals(2,server.getBean(RunStore.class).db.queryForObject("SELECT COUNT(*) FROM questions",Integer.class));
        server.close();
        boot(1);
        for (var q : List.of(frozen,current)) {
            contexts.clear();
            var rerun = RunQuestion.submit(runs,UUID.fromString(q.path("id").asText()),UUID.randomUUID());
            nextCall().complete("Fresh result");
            await(rerun,"COMPLETED");
            String input = contexts.remove();
            assertTrue(input.contains(first));
            assertFalse(input.contains("Old result"));
            assertEquals(q==current,input.contains("past month"));
            assertEquals(q==current,input.contains("Standing definition:"));
        }
    }

    @Test void ongoingFormattingAndMetricDefinitionsHaveDifferentLifetimes() {
        var store = new RunStore(dir.resolve("state.db").toString());
        var chat = UUID.randomUUID();
        var original = store.save(chat,"What is latency?");
        var change = store.accept(new RunStore.Request(UUID.randomUUID(),chat,
            "From now on use delivery latency.",null,RunStore.Source.WEB)).run();
        assertTrue(store.start(change.id()));
        var tools = new ChatTools(store.memory,change);
        assertEquals("saved",tools.save_preference("average time presentation","two decimals").get("status"));
        assertEquals("error",tools.save_preference("unrecognized","do not store").get("status"));
        assertEquals("saved",tools.save_preference("definition","latency means delivery delay").get("status"));
        store.finish(change.id(),"ok",null);
        assertEquals(Map.of("format","two decimals"),store.memory.preferences(chat));
        var later = store.save(chat,"What is latency?");
        for (var saved : List.of(original,later)) {
            var run = store.accept(new RunStore.Request(UUID.randomUUID(),null,null,saved.id(),RunStore.Source.CLI)).run();
            assertEquals(saved==later,store.memory.context(run).contains("latency means delivery delay"));
            assertEquals("error",new ChatTools(store.memory,run).save_preference("format","overwrite").get("status"));
        }
        assertEquals("two decimals",store.memory.preferences(chat).get("format"));
    }

    @Test void lastDispatchAfterClarificationIsReservedForAnAnswer() throws Exception {
        boot(1);
        var chat = UUID.randomUUID();
        var id = turn(chat,"How many events?");
        tool("ask_user",Map.of("question","Which type?","options",List.of()));
        nextCall().complete("ask");
        await(id,"WAITING_FOR_USER");
        var call = get("/"+id+"/snapshot").at("/pending/callId").asText();
        post(URI.create(runs+"/"+id+"/reply"),Map.of("callId",call,"answer","Completed"),202);
        for(int i=0;i<8;i++){
            tool("save_preference",Map.of("key","format","value","short"));
            nextCall().complete("step");
        }
        nextCall().complete("Final answer");
        assertEquals("Final answer",await(id,"COMPLETED").path("answer").asText());
        assertEquals(10,calls.get());
        for(int i=0;i<9;i++)assertTrue(offersTools.remove());
        assertFalse(offersTools.remove());
    }

    @Test void listOnlyKeepsOneMarkdownTableWithoutUnrequestedCommentary() {
        String query = "Which queues missed the target? List only the failing queues and their percentages.";
        String table = "| Queue | % within |\n|---|---|\n| Returns | 80% |\n| Delivery | 85% |";
        String prose = "Below target\n\n"+table+"\n\nPayments landed exactly at 90% and Orders at 95%.";
        assertEquals(table,AnswerChecks.present(query,prose));
        assertEquals(prose,AnswerChecks.present(query+" Explain why.",prose));
        assertEquals(prose,AnswerChecks.present("Compare all queues.",prose));
        String two = prose+"\n\n"+table;
        assertEquals(two,AnswerChecks.present(query,two));
        assertEquals("No matching rows.",AnswerChecks.present(query,"No matching rows."));
    }

    @Test void derivedCountsNeedQueryEvidence() {
        var checks = new AnswerChecks();
        checks.observe(Map.of("text_output", List.of(Map.of("rows",
            List.of(List.of("Returns",300,240),List.of("Delivery",300,255))))));
        assertTrue(checks.needsEvidence("Together they account for 105 of the 180 total misses (58%)."));
        assertFalse(checks.needsEvidence("240 of 300 conversations met the target."));
        assertTrue(checks.needsEvidence("**105** out of **150** misses"));
        checks.observe(Map.of("text_output",List.of(Map.of("rows",List.of(List.of(105,150,1200))))));
        assertFalse(checks.needsEvidence("105 of the 150 misses"));
        assertFalse(checks.needsEvidence("300 of 1,200 conversations"));
    }

    @Test void onlyInventedSumsOfDiscoveredAlternativesGetOneReconsideration() {
        var store = new RunStore(dir.resolve("state.db").toString());
        var schema = Map.of("text_output",List.of(Map.of("rows",List.of(
            List.of("email_seconds","",0),List.of("phone_seconds","",0)))));
        String prompt = "Use phone_seconds alone or " + "`email_seconds + phone_seconds`?";
        for (String question : List.of("Average phone delay?", "Average delay?", "Email and phone delay?",
            "Combined phone delay?", "Average wait for phone customers?")) {
            var run = store.accept(new RunStore.Request(UUID.randomUUID(),UUID.randomUUID(),question,
                null,RunStore.Source.WEB)).run();
            var tools = new ChatTools(store.memory,run);
            assertFalse(tools.rejectSum(prompt));
            tools.observeSchema(schema);
            assertFalse(tools.rejectSum("Which field, phone_seconds or email_seconds?"));
            assertFalse(tools.rejectSum("other_seconds + phone_seconds?"));
            boolean specific = question.equals("Average phone delay?") || question.equals("Average wait for phone customers?");
            assertEquals(specific,tools.rejectSum(prompt),question);
            assertFalse(tools.rejectSum(prompt));
        }
    }

    @Test void validatePercentagePointDirectionAndSizeAgainstOneQuery() {
        var checks = new AnswerChecks();
        checks.observe(Map.of("text_output", List.of(Map.of(
            "columns",List.of("queue","total","pct_within_5min"),
            "rows",List.of(List.of("Returns",300,80.0),List.of("Delivery",300,85.0))))));
        String intro = "- **Delivery** is second worst at 85.0% — 45 misses, including 23 unanswered. ";
        assertEquals(AnswerChecks.Issue.COMPARISON,checks.issue(intro+"It trails Returns by 5 percentage points."));
        assertEquals(AnswerChecks.Issue.COMPARISON,checks.issue("Returns leads Delivery by 5 pp."));
        assertEquals(AnswerChecks.Issue.COMPARISON,checks.issue("Delivery leads Returns by 6 percentage points."));
        assertNull(checks.issue(intro+"It leads Returns by 5 percentage points."));
        assertNull(checks.issue("Returns trails Delivery by 5 percentage points."));
        assertNull(checks.issue("Neither leads Returns by 5 percentage points."));
        assertNull(checks.issue("Delivery\n\nIt trails Returns by 5 percentage points."));
        assertNull(checks.issue("Delivery trails Returns by 5 seconds."));
        var other = new AnswerChecks();
        other.observe(Map.of("text_output", List.of(Map.of("columns",List.of("name","pct_a","pct_b"),
            "rows",List.of(List.of("A",20,40),List.of("B",30,30))))));
        assertNull(other.issue("A leads B by 10 percentage points."));
    }
}
