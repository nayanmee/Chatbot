package app;

import com.google.adk.tools.Annotations.Schema;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

public final class ChatTools {
    private final Memory memory;
    private final RunStore.Run run;
    private static final Set<String> FORMATTING = Set.of("format", "precision", "units", "language");
    private static final Pattern SUM = Pattern.compile("\\b([a-z]+)(_\\w+)\\s*\\+\\s*([a-z]+)\\2\\b");
    private static final Pattern COMBINE = Pattern.compile("\\+|\\b(?:add|sum|combine|combined|plus|together)\\b");
    private static final int MAX_HINT_CHARS = 4096;
    private record SchemaHint(String hint, Set<String> columns) {}
    private final LinkedHashMap<String,SchemaHint> schemas = new LinkedHashMap<>();
    private boolean rejected;

    ChatTools(Memory memory, RunStore.Run run) {
        this.memory = memory;
        this.run = run;
    }

    // One run only. Keep names and declared types from successful MCP discovery,
    // never sampled rows, SQL results, or truncated display traces.
    synchronized void observeSchema(String tool, Map<String,Object> args, Object payload) {
        boolean list = tool.equals("list_tables");
        if (!list && !tool.equals("describe_table")) return;
        String key = list ? "Tables" : "Table " + args.get("table");
        if (!(payload instanceof Map<?,?> result) || !(result.get("text_output") instanceof List<?> tables)) return;
        for (var table : tables) {
            if (!(table instanceof Map<?,?> t) || !(t.get("rows") instanceof List<?> rows)) continue;
            var fields = new ArrayList<String>();
            var names = new HashSet<String>();
            for (var row : rows) {
                if (!(row instanceof List<?> r) || r.isEmpty() || !(r.getFirst() instanceof String name)) continue;
                if (!list) names.add(name.toLowerCase(Locale.ROOT));
                String type = !list && r.size()>1 && r.get(1) instanceof String s ? s : "";
                fields.add(type.isBlank() ? name : name+" "+type);
            }
            if (fields.isEmpty()) continue;
            String hint = Memory.clean(key + ": " + String.join(", ",fields)).replaceAll("\\p{Cntrl}"," ");
            if (Boolean.TRUE.equals(t.get("truncated"))) hint += ", …";
            if (hint.length()>MAX_HINT_CHARS) hint = hint.substring(0,MAX_HINT_CHARS-1)+"…";
            schemas.putLast(key,new SchemaHint(hint,names));
            while (schemaHints().length() > MAX_HINT_CHARS)
                schemas.pollFirstEntry();
        }
    }

    synchronized String schemaHints() {
        return String.join("\n",schemas.values().stream().map(SchemaHint::hint).toList());
    }

    // Reject one invented A_unit + B_unit alternative only when the request singles
    // out one qualifier and both columns were discovered together. Never supply a user reply.
    synchronized boolean rejectSum(String prompt) {
        String request = run.question().toLowerCase(Locale.ROOT);
        if (rejected || COMBINE.matcher(request).find()) return false;
        var sum = SUM.matcher(prompt.toLowerCase(Locale.ROOT).replaceAll("[`\"*]", ""));
        if (!sum.find()) return false;
        var words = List.of(request.split("[^a-z0-9]+"));
        String a = sum.group(1), suffix = sum.group(2), b = sum.group(3);
        if (words.contains(a) == words.contains(b)) return false;
        if (schemas.values().stream().noneMatch(s -> s.columns().contains(a+suffix) && s.columns().contains(b+suffix))) return false;
        rejected = true;
        return true;
    }

    @Schema(description="Ask for a missing ranking criterion before data exploration, or resolve an ambiguous field. "
        + "Call alone. Put all choices in options, never in question.")
    public Map<String,Object> ask_user(
            @Schema(name="question",description="One short question without a list") String question,
            @Schema(name="options",description="Distinct, self-contained answers without numbering. Use [] for free text.") List<String> options) {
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
