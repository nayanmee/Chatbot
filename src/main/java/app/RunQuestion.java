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
        var input = new java.io.BufferedReader(new java.io.InputStreamReader(System.in));
        var seen = new java.util.HashSet<String>();
        var stream = HttpRequest.newBuilder(URI.create(endpoint + "/" + id + "/events"))
            .header("Accept","text/event-stream").GET().build();
        var response = HTTP.send(stream,HttpResponse.BodyHandlers.ofLines());
        try (var lines = response.body()) {
            if (response.statusCode()!=200) throw new IllegalStateException("SSE HTTP "+response.statusCode());
            for (var it = lines.iterator(); it.hasNext();) {
                String line = it.next();
                if (!line.startsWith("data:")) continue;
                var snapshot = JSON.readTree(line.substring(5));
                for (var span : snapshot.path("trace")) {
                    String state = span.path("status").asText();
                    if (seen.add(span.path("seq").asText()+":"+state))
                        System.err.println(span.path("name").asText()+" "+state+" "
                            +span.path("input").asText("")+" "+span.path("output").asText(""));
                }
                var run = snapshot.path("run");
                switch (run.path("status").asText()) {
                    case "QUEUED", "RUNNING" -> {}
                    case "WAITING_FOR_USER" -> {
                        var prompt = snapshot.path("pending");
                        String call = prompt.path("callId").asText();
                        if (!seen.add("prompt:"+call)) continue;
                        System.err.println(prompt.path("question").asText());
                        var options = prompt.path("options");
                        for (int i=0; i<options.size(); i++)
                            System.err.println("  "+(i+1)+". "+options.get(i).asText());
                        if (options.size()>0) System.err.println("Enter an option number or your own answer.");
                        String answer = input.readLine();
                        if (answer == null) return;
                        for (int i=0; i<options.size(); i++)
                            if (answer.strip().equals(String.valueOf(i+1))) {
                                answer = options.get(i).asText();
                                break;
                            }
                        send(HttpRequest.newBuilder(URI.create(endpoint+"/"+id+"/reply"))
                            .header("Content-Type","application/json").POST(HttpRequest.BodyPublishers.ofString(
                                JSON.writeValueAsString(Map.of("callId",call,"answer",answer)))).build());
                    }
                    case "COMPLETED" -> { System.out.println(run.path("answer").asText()); return; }
                    default -> throw new IllegalStateException(run.path("error").asText());
                }
            }
        }
        throw new IllegalStateException("Stream closed. Reconnect using request UUID " + key);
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
            throw new IllegalStateException("Add a Sarvam API key in Strand Settings, then retry.");
        if (response.statusCode() / 100 != 2) throw new IllegalStateException("HTTP " + response.statusCode());
        return response.body();
    }
}
