package app;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;

/** Only the configured model's public metadata crosses the browser boundary. */
final class ModelCatalog {
    record Info(String id, int contextLength) {}
    // Published window for DeepSeek V4.1 Flash 1214, also used by offline runs.
    private Info current = new Info(SarvamModel.MODEL_ID, 1_048_576);
    private final HttpRequest request;
    private Instant refreshAt = Instant.MIN;

    ModelCatalog(String key) {
        request = key == null || key.isBlank() ? null :
            HttpRequest.newBuilder(URI.create(SarvamModel.API + "models"))
                .timeout(Duration.ofSeconds(3)).header("Authorization","Bearer " + key).GET().build();
    }

    // This optional lookup runs only on the metadata route. Never block a chat
    // submission on it or expose the provider's error response in a trace.
    synchronized Info get() {
        if (request == null || Instant.now().isBefore(refreshAt)) return current;
        refreshAt = Instant.now().plus(Duration.ofMinutes(5));
        try (var client = HttpClient.newHttpClient()) {
            var response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 200) {
                Integer length = contextLength(response.body());
                if (length != null) {
                    current = new Info(SarvamModel.MODEL_ID,length);
                    refreshAt = Instant.now().plus(Duration.ofHours(6));
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (IOException ignored) {
            // Keep the last known window on timeout, outage or invalid JSON.
        }
        return current;
    }

    static Integer contextLength(String catalog) throws IOException {
        for (var entry : new ObjectMapper().readTree(catalog).path("data")) {
            var length = entry.path("context_length");
            if (SarvamModel.MODEL_ID.equals(entry.path("id").asText()) &&
                    length.isIntegralNumber() && length.canConvertToInt() && length.intValue() > 0)
                return length.intValue();
        }
        return null;
    }
}
