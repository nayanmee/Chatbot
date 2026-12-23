package app;

import com.google.adk.tools.Annotations.Schema;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

public final class ChatTools {
    private final Memory memory;
    private final RunStore.Run run;
    private static final Set<String> FORMATTING = Set.of("format", "precision", "units", "language");

    ChatTools(Memory memory, RunStore.Run run) {
        this.memory = memory;
        this.run = run;
    }

    @Schema(description="Pause to ask the user one clarification. Call alone.")
    public Map<String,Object> ask_user(@Schema(name="question") String question) {
        return null;
    }

    @Schema(description="Remember only an explicit ongoing user instruction. Use precision for rounding, "
        + "format for presentation, units or language for display, definition for a standing metric meaning.")
    public Map<String,Object> save_preference(
            @Schema(name="key",description="Exactly one of precision, format, units, language, definition") String key,
            @Schema(name="value",description="Short complete rule including what it applies to") String value) {
        if (run.savedQuestionId()!=null || value==null || value.isBlank() || value.length()>512)
            return Map.of("status","error","message","Use a nonempty rule up to 512 characters in an interactive chat.");
        String name = key == null ? "" : key.strip().toLowerCase(Locale.ROOT);
        // Never create arbitrary preference keys. Accept common qualified labels.
        if (name.endsWith(" definition")) name = "definition";
        if (name.equals("presentation") || name.endsWith(" presentation")) name = "format";
        if (name.equals("definition")) memory.define(run.id(), value.strip());
        else if (FORMATTING.contains(name)) memory.remember(run.chatId(), name, value.strip());
        else return Map.of("status","error","message","Retry with key precision, format, units, language or definition.");
        return Map.of("status","saved","key",name);
    }
}
