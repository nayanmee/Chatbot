package app;

import com.google.adk.models.chat.ChatCompletionsHttpClient;
import com.google.genai.types.HttpOptions;
import java.util.Map;
import org.springframework.boot.builder.SpringApplicationBuilder;

/** Test classpath only. Real ADK + MCP, with an isolated loopback inference transport. */
public final class EvaluationServer {
    public static void main(String[] args) {
        int port = Integer.parseInt(System.getenv("EVAL_PROVIDER_PORT"));
        var client = new ChatCompletionsHttpClient(HttpOptions.builder()
            .baseUrl("http://127.0.0.1:" + port + "/v2/")
            .headers(Map.of("X-Test-Token", System.getenv("EVAL_TOKEN")))
            .timeout(Integer.parseInt(System.getenv("EVAL_TIMEOUT_MS"))).build());
        new SpringApplicationBuilder(Application.class)
            .initializers(ctx -> ctx.getBeanFactory().registerSingleton("transport", client))
            .run(args);
    }
}
