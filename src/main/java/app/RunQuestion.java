package app;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.*;
import java.util.Map;
import java.util.UUID;

/** Shared HTTP API. Keep the printed UUID when retrying a lost acknowledgement. */
public final class RunQuestion {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    public static void main(String[] args) throws Exception {
        if (args.length < 1 || args.length > 2)
            throw new IllegalArgumentException("Usage: RunQuestion <saved-id> [request-uuid]");
        var key = args.length == 2 ? UUID.fromString(args[1]) : UUID.randomUUID();
        System.err.println("Request UUID: " + key);
        var endpoint = URI.create(System.getenv().getOrDefault("CHAT_URL", "http://127.0.0.1:8080") + "/api/runs");
        var id = submit(endpoint, UUID.fromString(args[0]), key);
        System.err.println("Run: " + id);
        var poll = HttpRequest.newBuilder(URI.create(endpoint + "/" + id)).GET().build();
        while (true) {
            var run = JSON.readTree(send(poll));
            switch (run.path("status").asText()) {
                case "QUEUED", "RUNNING" -> Thread.sleep(250);
                case "COMPLETED" -> { System.out.println(run.path("answer").asText()); return; }
                default -> throw new IllegalStateException(run.path("error").asText());
            }
        }
    }

    static UUID submit(URI endpoint, UUID savedId, UUID key) throws Exception {
        var body = JSON.writeValueAsString(Map.of("requestId", key, "savedQuestionId", savedId, "source", "CLI"));
        var request = HttpRequest.newBuilder(endpoint).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body)).build();
        return UUID.fromString(JSON.readTree(send(request)).get("id").asText());
    }

    private static String send(HttpRequest request) throws Exception {
        var response = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() / 100 != 2) throw new IllegalStateException("HTTP " + response.statusCode());
        return response.body();
    }
}
