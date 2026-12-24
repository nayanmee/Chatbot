package app;

import com.google.adk.agents.LlmAgent;
import com.google.adk.agents.RunConfig;
import com.google.adk.runner.InMemoryRunner;
import com.google.adk.tools.mcp.*;
import com.google.genai.types.Content;
import com.google.genai.types.Part;
import java.util.Map;
import java.util.Objects;

public final class Smoke {
    public static void main(String[] args) {
        var model = new ProviderModel(Objects.requireNonNull(System.getenv("STRAND_API_KEY")),
            Integer.parseInt(System.getenv().getOrDefault("MODEL_LIMIT","2")));
        var params = StreamableHttpServerParameters.builder()
            .url("http://127.0.0.1:" + System.getenv().getOrDefault("MCP_PORT","8787") + "/mcp")
            .headers(Map.of("X-Dataset-ID", "support", "X-Service-Token", System.getenv("MCP_TOKEN")))
            .build();
        try (model; var tools = new McpToolset(params)) {
            var agent = LlmAgent.builder().name("data_chat").model(model).tools(tools)
                .instruction("Discover tables using list_tables, then describe relevant tables. "
                    + "Use execute_readonly_sql to compute answers from current data. "
                    + "Answer only from results. Lead with a Markdown table with labeled units for comparisons.")
                .build();
            var runner = new InMemoryRunner(agent, "smoke");
            try {
                var session = runner.sessionService().createSession("smoke", "local").blockingGet();
                var message = Content.fromParts(Part.fromText(
                    "For each queue, what percentage of chats received their first human reply within five minutes? "
                    + "Show met and total counts. Count unanswered chats as misses."));
                var pending = new java.util.HashMap<String, String>();
                var called = new java.util.HashSet<String>();
                var answered = new java.util.concurrent.atomic.AtomicBoolean();
                runner.runAsync("local", session.id(), message, RunConfig.builder().maxLlmCalls(10).build())
                    .blockingForEach(event -> {
                        event.functionCalls().forEach(f -> {
                            if (pending.put(f.id().orElseThrow(), f.name().orElseThrow()) != null)
                                throw new IllegalStateException("Duplicate pending call");
                            System.out.println("CALL " + f.name().orElseThrow());
                        });
                        event.functionResponses().forEach(f -> {
                            var name = f.name().orElseThrow();
                            if (!name.equals(pending.remove(f.id().orElseThrow())))
                                throw new IllegalStateException("Unmatched tool response");
                            called.add(name);
                            System.out.println("RESULT " + name + " " + f.response().orElseThrow());
                        });
                        if (event.finalResponse() && !event.stringifyContent().isBlank()) {
                            answered.set(true);
                            System.out.println(event.stringifyContent());
                        }
                    });
                if (!pending.isEmpty() || !answered.get() || !called.containsAll(java.util.List.of(
                        "list_tables", "describe_table", "execute_readonly_sql"))) {
                    throw new IllegalStateException("Incomplete tool sequence or missing answer");
                }
            } finally {
                runner.close().blockingAwait();
            }
        }
    }
}
