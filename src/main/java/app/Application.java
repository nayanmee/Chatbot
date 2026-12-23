package app;

import com.google.adk.agents.LlmAgent;
import com.google.adk.agents.RunConfig;
import com.google.adk.models.chat.ChatCompletionsClient;
import com.google.adk.runner.InMemoryRunner;
import com.google.adk.tools.mcp.*;
import com.google.genai.types.Content;
import com.google.genai.types.Part;
import java.util.Map;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.core.env.Environment;

@SpringBootApplication
public class Application {
    public static void main(String[] args) {
        var app = new SpringApplication(Application.class);
        app.setDefaultProperties(Map.of("server.address", "127.0.0.1"));
        app.run(args);
    }

    @Bean RunStore store(Environment env) {
        return new RunStore(env.getProperty("RUN_DB", "runs.db"));
    }

    @Bean SarvamModel model(Environment env, ObjectProvider<ChatCompletionsClient> providers) {
        var provider = providers.getIfAvailable();
        return new SarvamModel(provider == null ? env.getRequiredProperty("SARVAM_API_KEY") : null,
            env.getProperty("MODEL_LIMIT", Integer.class, 2), provider);
    }

    @Bean RunApi.Agent agent(SarvamModel model, Environment env) {
        return question -> {
            var builder = LlmAgent.builder().name("data_chat").model(model)
                .instruction("Discover tables and columns before querying. Calculate with read-only SQL. "
                    + "Use tool results to answer. Compare in Markdown tables with units.");
            if (!env.matchesProfiles("offline")) {
                var params = StreamableHttpServerParameters.builder()
                    .url(env.getProperty("MCP_URL", "http://127.0.0.1:8787/mcp"))
                    .headers(Map.of("X-Dataset-ID", "support",
                        "X-Service-Token", env.getRequiredProperty("MCP_TOKEN"))).build();
                builder.tools(new McpToolset(params));
            }
            var runner = new InMemoryRunner(builder.build(), "chat");
            try {
                var session = runner.sessionService().createSession("chat", "local").blockingGet();
                return runner.runAsync("local", session.id(), Content.fromParts(Part.fromText(question)),
                        RunConfig.builder().maxLlmCalls(10).build())
                    .filter(e -> e.finalResponse() && e.errorCode().isEmpty())
                    .map(e -> e.stringifyContent()).lastOrError().blockingGet();
            } finally {
                runner.close().blockingAwait();
            }
        };
    }
}
