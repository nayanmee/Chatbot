package app;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.regex.Pattern;

/** Per-invocation checks over the current tool results. */
final class AnswerChecks {
    static final String SCOPE = "I can only answer questions supported by the selected dataset. "
        + "Try asking about its tables, columns, or records.";
    static final String SAVED = "I’ve saved your preference for this chat.";
    private final AnswerEvidence evidence;
    private boolean emptyResult, nullResult, saved, unchanged, attempted;
    private String readError;

    AnswerChecks() { this("",""); }
    AnswerChecks(String question, String prior) { evidence = new AnswerEvidence(question,prior); }

    // ADK may finish sibling calls concurrently. Only actual results in this invocation
    // count, never a requested tool, a historical trace, or the model's own description.
    synchronized void completed(String tool, Map<String,Object> args, Object payload) {
        if (!(payload instanceof Map<?,?> result)) return;
        if (tool.equals("save_preference")) {
            saved |= "saved".equals(result.get("status"));
            unchanged |= "unchanged".equals(result.get("status"));
            return;
        }
        boolean schema = tool.equals("list_tables") || tool.equals("describe_table");
        if (!schema && !tool.equals("execute_readonly_sql") && !tool.equals("preview_table")) return;
        attempted = true;
        if (!(result.get("text_output") instanceof List<?> outputs)) return;
        for (var output : outputs) {
            if (!(output instanceof Map<?,?> table) || !(table.get("columns") instanceof List<?> columns)
                    || columns.isEmpty() || !(table.get("rows") instanceof List<?> rows)) continue;
            if (!schema && rows.isEmpty()) emptyResult = true;
            if (schema) evidence.schema(table,args,rows.size());
            var values = new ArrayList<List<?>>();
            for (var row : rows) {
                if (!(row instanceof List<?> cells) || cells.size() != columns.size()) continue;
                if (!schema) {
                    if (cells.stream().allMatch(Objects::isNull)) nullResult = true;
                    else values.add(cells);
                } else if (cells.getFirst() instanceof String name && !name.isBlank()) {
                    evidence.identifier(name);
                    if (tool.equals("describe_table") && args.get("table") instanceof String t) evidence.identifier(t);
                }
            }
            if (!values.isEmpty()) evidence.read(table,values,tool.equals("preview_table"));
        }
        if (tool.equals("execute_readonly_sql")) observe(result);
    }

    synchronized void failed(String tool, String error) {
        if (!tool.equals("execute_readonly_sql") && !tool.equals("preview_table")) return;
        if (error.contains("no such table")) readError = "That table does not exist in the selected dataset. Try listing its tables.";
        else if (error.contains("Query exceeded")) readError = "The query timed out. Try asking about a smaller subset of the data.";
        else if (error.contains("Query must read a table")) readError = SCOPE;
        else readError = "I couldn’t verify that query against the selected dataset. Check the execution details or try a narrower question.";
    }

    // A schema lookup can support a description of observed identifiers, not a
    // free-standing answer. No-data outcomes use server text, including on the CLI.
    synchronized String fallback(String draft) {
        if (evidence.hasData()) return evidence.check(draft);
        if (readError != null) return readError;
        if (nullResult) return "The query returned only missing values in the selected dataset.";
        if (emptyResult) return "The query returned no matching rows in the selected dataset.";
        if (evidence.schemaOnly(draft) || (!attempted && evidence.redisplay(draft))) return null;
        String inventory = evidence.inventory(draft);
        if (inventory != null) return inventory;
        if (saved) return SAVED;
        if (unchanged) return "That preference is already saved for questions about the selected dataset.";
        return SCOPE;
    }

    enum Issue {
        EMPTY("The draft was empty. Respond in Markdown using the available evidence, or say what is missing.",
            "The model returned no answer. Please retry with a narrower question."),
        TOOL_TEXT("The draft contained a tool request written as text. It did not run. "
            + "Use the provided function interface if available. Otherwise, explain what could not be verified. "
            + "Never write tool markup in the answer.",
            "The model returned a tool request instead of an answer. Please retry with a more specific question."),
        COUNTS("The draft contains a count ratio not present in SQL results. Recheck the counts with SQL or omit that claim.",
            "Could not verify the count ratio against the query results. Try asking for the underlying counts."),
        MISSING_EFFECT("An unobserved value has no known effect on the mean. Report the observed result and "
            + "exclusions. Remove the predicted direction unless the user supplied an explicit assumption.",
            "Could not verify the effect of missing values. Specify how to treat them or ask for observed values only."),
        COMPARISON("A percentage-point comparison contradicts the SQL results. Give each selection and its reason "
            + "using its own measured rate. Omit the gap unless specifically requested.",
            "Could not verify the percentage comparison. Try asking for the individual rates.");
        final String correction, failure;
        Issue(String correction, String failure) { this.correction = correction; this.failure = failure; }
    }

    // DeepSeek can emit serialized calls in ordinary content, even with tools disabled.
    // Recognize the protocol delimiter, including partial tags, without interpreting any payload.
    private static final Pattern TOOL_TEXT = Pattern.compile("(?iU)<\\s*/?\\s*[｜|]\\s*DSML\\s*(?:[｜|]|$)");

    static boolean hasToolText(String text) {
        return text != null && TOOL_TEXT.matcher(text).find();
    }

    static Issue invalidDraft(String text) {
        if (text == null || text.isBlank()) return Issue.EMPTY;
        return hasToolText(text) ? Issue.TOOL_TEXT : null;
    }

    // Only move a standalone acknowledgement or field mapping past a clear result.
    // Keep the whole paragraph and all subsequent caveats, including their Markdown.
    private static final Pattern ORDERED = Pattern.compile(
        "(?i)\\b(?:before|then|preface|start with|begin with|lead with|first[, :]+(?:show|explain|describe|give)|"
        + "(?:method\\w*|calculation|assumptions?|preferences?|sql|explanation|reasoning) first)\\b");
    private static final Pattern PREFACE = Pattern.compile(
        "(?i)^(?:(?:I(?:'ve| have)? )?saved your preferences?\\b|(?:using|I used) `[^`\n]+` (?:as|to) )");
    private static final Pattern TABLE = Pattern.compile(
        "^\\|[^\\r\\n]+\\|\\h*\\R\\|(?:\\h*:?-+:?\\h*\\|){2,}+\\h*\\R\\|[^\\r\\n]+\\|");

    private static final String OUTPUT_VERB = "(?:list|show|give|display|return|provide|output|report)";
    private static final Pattern RESULT_ONLY = Pattern.compile(
        "(?i)\\b(?:" + OUTPUT_VERB + "(?: me)? (?:only|just)|(?:only|just) " + OUTPUT_VERB
        + "|(?:table|list) only|nothing else)\\b");
    private static final Pattern EXTRA_REQUEST = Pattern.compile(
        "(?i)\\b(?:explain\\w*|explanations?|why|reason\\w*|justif\\w*|caveats?|limitations?|notes?|commentary|"
        + "method\\w*|assumptions?|rationale|breakdown|describe|discuss|how (?:you|did)|also|then|"
        + "not only|(?:do not|don't) " + OUTPUT_VERB + ")\\b");
    private static final Pattern TITLE = Pattern.compile("(?:\\*\\*.+\\*\\*|#{1,6} .+)");

    // An explicit list-only request can drop surrounding commentary when the
    // result is one unambiguous Markdown table. Never infer which rows qualify.
    static String scopedResult(String answer, String request) {
        if (!RESULT_ONLY.matcher(request).find() || EXTRA_REQUEST.matcher(request).find()) return answer;
        if (answer.contains("```") || answer.contains("~~~")) return answer;
        int start = answer.indexOf('|');
        if (start < 0 || !TABLE.matcher(answer).region(start,answer.length()).find()) return answer;
        String before = answer.substring(0,start).strip();
        if (!before.isEmpty() && !TITLE.matcher(before).matches() && !PREFACE.matcher(before).find()) return answer;
        int end = start;
        while (end < answer.length() && answer.charAt(end)=='|') {
            int nl = answer.indexOf('\n',end);
            if (nl < 0) nl = answer.length();
            if (!answer.substring(end,nl).stripTrailing().endsWith("|")) return answer;
            end = Math.min(nl+1,answer.length());
        }
        // Keep multi-result answers and unrecognized list structures intact.
        if (answer.indexOf('|',end)>=0) return answer;
        return answer.substring(start,end).stripTrailing();
    }

    String present(String answer, String request) {
        if (!PREFACE.matcher(answer).find() || ORDERED.matcher(request).find()) return answer;
        String[] parts = answer.splitWithDelimiters("\\r?\\n(?:[ \\t]*\\r?\\n)+", 4);
        if (parts.length < 3 || parts[0].length() > 500 || parts[0].contains("\n")) return answer;
        boolean titledTable = parts.length >= 5 && TITLE.matcher(parts[2]).matches()
            && TABLE.matcher(parts[4]).find();
        if (!titledTable && !TABLE.matcher(parts[2]).find() && !parts[2].matches("\\*\\*\\d[^\\n]*\\*\\*[^\\n]*"))
            return answer;
        int result = titledTable ? 4 : 2;
        String intro = parts[0];
        for (int i = 0; i < result; i += 2) parts[i] = parts[i+2];
        parts[result] = intro;
        return String.join("", parts);
    }

    private static final Pattern RATIO = Pattern.compile(
        "(?i)(?<![\\w.])([0-9]+)\\s+(?:out\\s+)?of\\s+(?:the\\s+)?([0-9]+)(?![\\w]|\\.\\d)");
    private final Set<Long> values = ConcurrentHashMap.newKeySet();
    private final Queue<Map<String,Double>> rates = new ConcurrentLinkedQueue<>();
    private static final Pattern PERCENT = Pattern.compile("(?i)%|(?:^|[^a-z])(?:pct|percent|percentage)(?:$|[^a-z])");
    private static final Pattern GAP = Pattern.compile(
        "\\b(leads|ahead of|above|higher than|exceeds|trails|lags|behind|below|lower than)\\s+"
        + "([^\\n|.,]{1,80}?)\\s+by\\s+(\\d+(?:\\.\\d+)?)\\s*(?:percentage points?|pp)\\b");

    void observe(Object payload) {
        if (!(payload instanceof Map<?,?> result)) return;
        if (!(result.get("text_output") instanceof List<?> outputs)) return;
        for (var output : outputs) {
            if (!(output instanceof Map<?,?> table) || !(table.get("rows") instanceof List<?> rows)) continue;
            if (table.get("columns") instanceof List<?> columns) observeRates(columns, rows);
            for (var row : rows) {
                if (row instanceof List<?> cells) for (var cell : cells) {
                    if (cell instanceof Number n && n.doubleValue()==n.longValue()) values.add(n.longValue());
                }
            }
        }
    }

    // Only compare within one result with a unique text label and an explicit percentage column.
    private void observeRates(List<?> columns, List<?> rows) {
        int pct = -1;
        for (int i=0; i<columns.size(); i++) {
            if (!PERCENT.matcher(String.valueOf(columns.get(i))).find()) continue;
            if (pct >= 0) return;
            pct = i;
        }
        if (pct < 0) return;
        Map<String,Double> labels = new HashMap<>();
        for (var row : rows) {
            if (!(row instanceof List<?> cells) || cells.size() <= pct || !(cells.get(pct) instanceof Number value)) return;
            var names = cells.stream().filter(String.class::isInstance).toList();
            if (names.size()!=1) return;
            String label = names.getFirst().toString().strip().toLowerCase(Locale.ROOT);
            if (label.isBlank() || labels.put(label, value.doubleValue()) != null) return;
        }
        if (labels.size()>1) rates.add(labels);
    }

    // A missing measurement alone cannot establish which way a mean would move.
    // Limit this check to categorical claims, leaving conditional scenarios intact.
    private static final Pattern MISSING_SHIFT = Pattern.compile(
        "(?m)(?:^|[.;])\\h*(?:[-*] )?(?:(?:including|counting) )?(?:the )?(?:[\\d,]+ )?"
        + "(?:missing|unobserved|unknown|null|unanswered|unrecorded) (?:values?|ones|measurements?|observations?|rows?|records?|readings?) "
        + "(?:(?:are|were) (?:excluded|omitted|ignored) and )?(?:would|will) (?:raise|lower|increase|decrease) "
        + "the (?:average|mean)(?: if (?:counted|included))?(?=\\.|\\h*$)");
    private static final Pattern SCENARIO = Pattern.compile(
        "(?i)\\b(?:assum\\w*|imput\\w*|what if|suppose|hypothetical\\w*|as zero|as \\d+|replace missing|fill missing)\\b");

    Issue issue(String answer) { return issue(answer, ""); }

    Issue issue(String answer, String request) {
        if (needsEvidence(answer)) return Issue.COUNTS;
        String plain = answer.toLowerCase(Locale.ROOT).replace("**","");
        if (MISSING_SHIFT.matcher(plain).find() && !SCENARIO.matcher(request).find() && !SCENARIO.matcher(plain).find())
            return Issue.MISSING_EFFECT;
        if (rates.isEmpty()) return null;
        var gap = GAP.matcher(plain);
        while (gap.find()) {
            // Allow "Group A ... It trails Group B by ...", but never infer a subject from a prior paragraph.
            String prefix = plain.substring(Math.max(0, gap.start()-240), gap.start());
            prefix = prefix.substring(prefix.lastIndexOf('\n')+1);
            for (var result : rates) {
                Double other = result.get(gap.group(2).strip());
                if (other == null) continue;
                int last = -1;
                Double subject = null;
                for (var entry : result.entrySet()) {
                    int at = prefix.lastIndexOf(entry.getKey());
                    if (at <= last || (at>0 && Character.isLetterOrDigit(prefix.charAt(at-1)))) continue;
                    int end = at + entry.getKey().length();
                    if (end<prefix.length() && Character.isLetterOrDigit(prefix.charAt(end))) continue;
                    last = at;
                    subject = entry.getValue();
                }
                if (subject == null) continue;
                boolean lower = Set.of("trails","lags","behind","below","lower than").contains(gap.group(1));
                double delta = lower ? other-subject : subject-other;
                String shown = gap.group(3);
                int places = shown.contains(".") ? shown.length()-shown.indexOf('.')-1 : 0;
                if (delta <= 0 || Math.abs(delta-Double.parseDouble(shown)) > 0.5*Math.pow(10,-places)+1e-8)
                    return Issue.COMPARISON;
            }
        }
        return null;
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
}
