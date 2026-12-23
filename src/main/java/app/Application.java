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

    @Bean SarvamModel model(Environment env, ObjectProvider<ChatCompletionsClient> providers) {
        var provider = providers.getIfAvailable();
        return new SarvamModel(provider == null ? env.getRequiredProperty("SARVAM_API_KEY") : null,
            env.getProperty("MODEL_LIMIT", Integer.class, 2), provider);
    }

    @Bean ChatAgent agent(SarvamModel model, Environment env, RunStore store) {
        return new ChatAgent(model, env, store.memory);
    }
}
