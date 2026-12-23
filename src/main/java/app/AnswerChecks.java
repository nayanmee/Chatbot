package app;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/** Narrow checks for explicit list-only output and ungrounded count ratios. */
final class AnswerChecks {
    private static final Pattern LIST_ONLY = Pattern.compile(
        "(?i)\\b(?:list|show|return|display) (?:me )?only\\b");
    private static final Pattern NEEDS_PROSE = Pattern.compile(
        "(?i)\\b(?:why|explain|describe|reason|reasons|recommend|justify|summarize)\\b");
    private static final Pattern TABLE = Pattern.compile(
        "(?m)^\\h*\\|[^\\n]+\\|\\h*\\n\\h*\\|[ :|\\t-]*-[ :|\\t-]*\\|\\h*(?:\\n\\h*\\|[^\\n]+\\|\\h*)+");
    private static final Pattern RATIO = Pattern.compile(
        "(?i)(?<![\\w.])([0-9]+)\\s+(?:out\\s+)?of\\s+(?:the\\s+)?([0-9]+)(?![\\w]|\\.\\d)");
    private final Set<Long> values = ConcurrentHashMap.newKeySet();

    void observe(Object payload) {
        if (!(payload instanceof Map<?,?> result)) return;
        if (!(result.get("text_output") instanceof List<?> outputs)) return;
        for (var output : outputs) {
            if (!(output instanceof Map<?,?> table) || !(table.get("rows") instanceof List<?> rows)) continue;
            for (var row : rows) {
                if (row instanceof List<?> cells) for (var cell : cells) {
                    if (cell instanceof Number n && n.doubleValue()==n.longValue()) values.add(n.longValue());
                }
            }
        }
    }

    // An unsupported ratio is a reason to verify the draft, not proof it is false.
    boolean needsEvidence(String answer) {
        if (values.isEmpty()) return false;
        var ratio = RATIO.matcher(answer.replace("**","").replaceAll("(?<=\\d),(?=\\d{3}\\b)",""));
        while (ratio.find()) {
            try {
                long numerator = Long.parseLong(ratio.group(1)), denominator = Long.parseLong(ratio.group(2));
                if (!values.contains(numerator) || !values.contains(denominator)) return true;
            } catch (NumberFormatException ignored) {
                // Outside SQLite's signed integer range.
            }
        }
        return false;
    }

    static String present(String question, String answer) {
        if (!LIST_ONLY.matcher(question).find() || NEEDS_PROSE.matcher(question).find()) return answer;
        var table = TABLE.matcher(answer.replace("\r\n","\n"));
        if (!table.find()) return answer;
        String only = table.group().strip();
        return table.find() ? answer : only;
    }
}
