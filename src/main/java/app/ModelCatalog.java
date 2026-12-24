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
    private Info current = new Info(ProviderModel.MODEL_ID, 1_048_576);
    @FunctionalInterface interface Lookup {
        HttpResponse<String> get(String key) throws IOException, InterruptedException;
    }
    private final String key;
    private final Lookup lookup;
    private Instant refreshAt = Instant.MIN;

    ModelCatalog(String key, Lookup lookup) {
        this.key = key;
        this.lookup = lookup;
    }

    static HttpResponse<String> request(String key) throws IOException, InterruptedException {
        var request = HttpRequest.newBuilder(URI.create(ProviderModel.API + "models"))
            .timeout(Duration.ofSeconds(5)).header("Authorization","Bearer " + key).GET().build();
        try (var client = HttpClient.newHttpClient()) {
            return client.send(request, HttpResponse.BodyHandlers.ofString());
        }
    }

    synchronized Info get() {
        if (key != null && !key.isBlank() && !Instant.now().isBefore(refreshAt)) verify();
        return current;
    }

    // A new credential must pass a fresh lookup. Only the context meter may
    // use cached or published metadata when the provider is unavailable.
    synchronized int verify() {
        refreshAt = Instant.now().plus(Duration.ofMinutes(5));
        try {
            var response = lookup.get(key);
            int code = response.statusCode();
            if (code == 401) return 400;
            if (code == 403) return response.body().contains("invalid_api_key_error") ? 400 : 403;
            if (code == 402 || code == 429) return code;
            if (code != 200) return 503;
            Integer length = contextLength(response.body());
            if (length == null) return 503;
            current = new Info(ProviderModel.MODEL_ID,length);
            refreshAt = Instant.now().plus(Duration.ofHours(6));
            return 200;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (IOException | IllegalArgumentException ignored) {
            // Do not propagate provider errors, which may contain the submitted key.
        }
        return 503;
    }

    static Integer contextLength(String catalog) throws IOException {
        for (var entry : new ObjectMapper().readTree(catalog).path("data")) {
            var length = entry.path("context_length");
            if (ProviderModel.MODEL_ID.equals(entry.path("id").asText()) &&
                    length.isIntegralNumber() && length.canConvertToInt() && length.intValue() > 0)
                return length.intValue();
        }
        return null;
    }
}
