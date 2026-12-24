package app;

import com.google.adk.tools.Annotations.Schema;
import com.google.adk.tools.ToolContext;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/** One per invocation. Only the backend can write the terminal reply. */
public final class ChatHelp {
    static final String TOOL = "respond_conversationally";
    private static final String HELP = "I can explore the selected dataset, compare groups and summarize records. "
        + "You can inspect the steps behind an answer, then save the question and rerun it when the data changes.";

    public enum Intent { GREETING, THANKS, HELP }

    private final Supplier<List<Datasets.Column>> schema;
    private volatile String answer;

    ChatHelp(Supplier<List<Datasets.Column>> schema) {
        this.schema = schema;
    }

    static boolean valid(Map<String,Object> args) {
        if (args.size() != 1 || !(args.get("intent") instanceof String value)) return false;
        for (var intent : Intent.values()) if (intent.name().equals(value)) return true;
        return false;
    }

    @Schema(description="End this turn with a built-in greeting, thanks acknowledgement or product help. "
        + "Only for standalone social or capability requests. Call alone, without prose.")
    public Map<String,Object> respond_conversationally(
            @Schema(name="intent",description="The sole conversational intent") Intent intent,
            @Schema(name="toolContext") ToolContext context) {
        context.eventActions().setSkipSummarization(true);
        answer = switch (intent) {
            case GREETING -> "Hi! What would you like to explore in this dataset? Try asking “What tables are available?”";
            case THANKS -> "You’re welcome!";
            case HELP -> examples(schema);
        };
        return Map.of("intent",intent.name());
    }

    String answer() { return answer; }

    static String examples(Supplier<List<Datasets.Column>> schema) {
        try {
            for (var column : schema.get()) {
                String table = column.tableName();
                if (!safe(table) || !safe(column.name())) continue;
                return HELP + "\n\nTry asking\n\n- How many rows are in `" + table + "`?"
                    + "\n- Which values of `" + column.name() + "` occur most often in `" + table + "`?";
            }
        } catch (Datasets.InvalidDataset unavailable) {
            // General product guidance remains useful without readable metadata.
        }
        return HELP + "\n\nTry asking “What tables and columns are available?”";
    }

    private static boolean safe(String name) {
        return name.matches("[\\p{L}_][\\p{L}\\p{N}_ ]{0,47}") && Memory.clean(name).equals(name);
    }
}
