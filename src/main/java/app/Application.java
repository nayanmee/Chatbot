package app;

import com.google.adk.models.chat.ChatCompletionsClient;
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

    @Bean ProviderModel model(Environment env, ObjectProvider<ChatCompletionsClient> providers) {
        var provider = providers.getIfAvailable();
        return new ProviderModel(provider == null ? env.getProperty("STRAND_API_KEY") : null,
            env.getProperty("MODEL_LIMIT", Integer.class, 2), provider);
    }

    @Bean ChatAgent agent(ProviderModel model, Environment env, RunStore store, Datasets datasets) {
        return new ChatAgent(model, env, store.memory, datasets);
    }
}
