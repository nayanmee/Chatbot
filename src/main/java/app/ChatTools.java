package app;

import com.google.adk.tools.Annotations.Schema;
import java.util.Map;
import java.util.Set;

public final class ChatTools {
    private final Memory memory;
    private final RunStore.Run run;

    ChatTools(Memory memory, RunStore.Run run) {
        this.memory = memory;
        this.run = run;
    }

    @Schema(description="Pause to ask the user one clarification. Call alone.")
    public Map<String,Object> ask_user(@Schema(name="question") String question) {
        return null; // ADK long-running tool. Response arrives via the run API.
    }

    @Schema(description="Save an explicit ongoing presentation preference for this chat only.")
    public Map<String,Object> save_preference(
            @Schema(name="key",description="format, precision, units or language") String key,
            @Schema(name="value") String value) {
        if (!Set.of("format","precision","units","language").contains(key)
                || value.isBlank() || value.length()>120)
            return Map.of("status","error","message","Unsupported preference");
        memory.remember(run.chatId(),key,value);
        return Map.of("status","saved");
    }
}
