package app;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.*;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.stream.Stream;

/** Shared HTTP API. Keep the printed UUID when retrying a lost acknowledgement. */
public final class RunQuestion {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    public static void main(String[] args) throws Exception {
        var ids = new java.util.ArrayList<>(java.util.List.of(args));
        boolean verbose = ids.remove("--verbose");
        if (ids.size() < 1 || ids.size() > 2 || ids.contains("--verbose"))
            throw new IllegalArgumentException("Usage: RunQuestion [--verbose] <saved-id> [request-uuid]");
        var saved = UUID.fromString(ids.get(0));
        var key = ids.size() == 2 ? UUID.fromString(ids.get(1)) : UUID.randomUUID();
        System.err.println("Request UUID: " + key);
        var endpoint = URI.create(System.getenv().getOrDefault("CHAT_URL", "http://127.0.0.1:8080") + "/api/runs");
        var id = submit(endpoint, saved, key);
        System.err.println("Run: " + id);
        if (!follow(URI.create(endpoint + "/" + id), key, verbose)) {
            System.err.println("Clarification pending. Resume with ./run-question " + saved + " " + key);
            System.exit(2);
        }
    }

    private sealed interface Event {}
    private record Snapshot(JsonNode data) implements Event {}
    private record Reply(String callId, String answer) implements Event {}
    private record Disconnected(Exception error) implements Event {}

    private static void readSnapshots(Stream<String> lines, BlockingQueue<Event> events, UUID key) {
        try {
            for (var it = lines.iterator(); it.hasNext();) {
                String line = it.next();
                if (line.startsWith("data:"))
                    events.add(new Snapshot(JSON.readTree(line.substring(5))));
            }
            events.add(new Disconnected(new IOException("Stream closed. Reconnect using request UUID " + key)));
        } catch (Exception e) {
            events.add(new Disconnected(e));
        }
    }

    static void printTrace(JsonNode trace, Set<String> seen, boolean verbose, java.io.PrintStream log) {
        for (var span : trace) {
            String state = span.path("status").asText();
            String kind = span.path("kind").asText();
            String name = span.path("name").asText();
            String id = span.path("seq").asText();
            if (!seen.add(id + ":" + state)) continue;
            if (verbose) {
                log.printf("[%s] %s  %s%n", id, name, state);
                // Model context can contain the entire conversation and the final answer.
                if (kind.equals("TOOL")) {
                    String input = span.path("input").asText("");
                    if (!input.isBlank() && seen.add("input:" + id)) log.println("  Input: " + input);
                    String output = span.path("output").asText("");
                    if (!output.isBlank()) log.println("  Output: " + output);
                } else if (span.hasNonNull("promptTokens")) {
                    log.println("  Prompt tokens: " + span.get("promptTokens"));
                }
            } else if (kind.equals("TOOL") && !state.equals("RUNNING") && !state.equals("WAITING_FOR_USER")) {
                String action = switch (name) {
                    case "list_tables" -> "List tables";
                    case "describe_table" -> "Inspect table schema";
                    case "execute_readonly_sql" -> "Run read-only SQL";
                    default -> name.replace('_', ' ');
                };
                long ordinal = seen.stream().filter(k -> k.startsWith("completed-tool:")).count() + 1;
                seen.add("completed-tool:" + id);
                log.println((state.equals("COMPLETED") ? "✓ " : "[" + state + "] ") + "Step " + ordinal + " · " + action);
            }
        }
    }

    // Keep receiving snapshots while stdin is blocked. Another client can answer
    // the pending question, in which case this process should still print the result.
    private static boolean follow(URI runUri, UUID key, boolean verbose) throws Exception {
        var input = new BufferedReader(new InputStreamReader(System.in));
        var seen = new java.util.HashSet<String>();
        var events = new LinkedBlockingQueue<Event>();
        var stream = HttpRequest.newBuilder(URI.create(runUri + "/events"))
            .header("Accept","text/event-stream").GET().build();
        var response = HTTP.send(stream,HttpResponse.BodyHandlers.ofLines());
        try (var lines = response.body()) {
            if (response.statusCode()!=200) throw new IllegalStateException("SSE HTTP "+response.statusCode());
            Thread.startVirtualThread(() -> readSnapshots(lines, events, key));
            JsonNode pending = null;
            boolean reading = false;
            while (true) {
                switch (events.take()) {
                    case Disconnected d -> throw d.error();
                    case Snapshot update -> {
                        var snapshot = update.data();
                        printTrace(snapshot.path("trace"), seen, verbose, System.err);
                        var run = snapshot.path("run");
                        switch (run.path("status").asText()) {
                            case "QUEUED", "RUNNING" -> pending = null;
                            case "WAITING_FOR_USER" -> {
                                var prompt = snapshot.path("pending");
                                String call = prompt.path("callId").asText(null);
                                if (call == null) throw new IOException("Missing clarification prompt");
                                if (seen.add("prompt:"+call)) {
                                    pending = prompt;
                                    printPrompt(prompt);
                                }
                            }
                            case "COMPLETED" -> {
                                String answer = run.path("answer").asText();
                                boolean terminal = "terminal".equals(System.getenv("CLI_STYLE"));
                                if (terminal) {
                                    System.err.println("\nResults");
                                    answer = TerminalTable.render(answer);
                                }
                                System.out.println(answer);
                                if (terminal && run.hasNonNull("finishedAt")) {
                                    var elapsed = java.time.Duration.between(
                                        java.time.Instant.parse(run.get("createdAt").asText()),
                                        java.time.Instant.parse(run.get("finishedAt").asText()));
                                    System.err.printf(java.util.Locale.ROOT, "%n✓ Completed in %.1f s%n", elapsed.toMillis()/1000.0);
                                }
                                return true;
                            }
                            default -> throw new IllegalStateException(run.path("error").asText());
                        }
                    }
                    case Reply reply -> {
                        reading = false;
                        if (pending == null) continue;
                        if (reply.answer() == null) return false;
                        if (!reply.callId().equals(pending.path("callId").asText())) {
                            System.err.println("That question was answered elsewhere. Reply to the current question.");
                        } else if (reply.answer().isBlank() || reply.answer().length() > 4000) {
                            System.err.println("Enter a nonblank answer of at most 4000 characters.");
                        } else {
                            sendReply(runUri, reply, key);
                            pending = null;
                        }
                    }
                }
                // Only one stdin reader, even if a different client advances to a new prompt.
                if (pending != null && !reading) {
                    reading = true;
                    var prompt = pending;
                    Thread.ofPlatform().daemon(true).start(() -> events.add(
                        new Reply(prompt.path("callId").asText(), readAnswer(input, prompt.path("options")))));
                }
            }
        }
    }

    private static void printPrompt(JsonNode prompt) {
        System.err.println(prompt.path("question").asText());
        var options = prompt.path("options");
        for (int i=0; i<options.size(); i++)
            System.err.println("  "+(i+1)+". "+options.get(i).asText());
        if (options.size()>0) System.err.println("Enter an option number or your own answer.");
    }

    private static String readAnswer(BufferedReader input, JsonNode options) {
        try {
            String answer = input.readLine();
            if (answer == null) return null;
            for (int i=0; i<options.size(); i++)
                if (answer.strip().equals(String.valueOf(i+1))) return options.get(i).asText();
            return answer;
        } catch (IOException e) {
            System.err.println("Could not read standard input.");
            return null;
        }
    }

    private static void sendReply(URI runUri, Reply reply, UUID key) throws Exception {
        var request = HttpRequest.newBuilder(URI.create(runUri + "/reply"))
            .header("Content-Type","application/json").POST(HttpRequest.BodyPublishers.ofString(
                JSON.writeValueAsString(reply))).build();
        var status = HTTP.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
        // A concurrent answer can win between the last snapshot and our POST.
        if (status != 409 && status / 100 != 2)
            throw new IOException("Reply HTTP " + status + ". Reconnect using request UUID " + key);
    }

    static UUID submit(URI endpoint, UUID savedId, UUID key) throws Exception {
        var body = JSON.writeValueAsString(Map.of("requestId", key, "savedQuestionId", savedId, "source", "CLI"));
        var request = HttpRequest.newBuilder(endpoint).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body)).build();
        return UUID.fromString(JSON.readTree(send(request)).get("id").asText());
    }

    private static String send(HttpRequest request) throws Exception {
        var response = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
        if (response.statusCode()==428)
            throw new IllegalStateException("Add an API key in Strand Settings, then retry.");
        if (response.statusCode() / 100 != 2) throw new IllegalStateException("HTTP " + response.statusCode());
        return response.body();
    }
}
