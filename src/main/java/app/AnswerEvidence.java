package app;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.*;
import java.util.regex.Pattern;

/** Evidence for one invocation. Only tool outputs supply data values. */
final class AnswerEvidence {
    private static final Pattern FORMAT = Pattern.compile(
        "(?iu)\\b(?:repeat|reformat|redisplay|bullets?|bullet points?|markdown|as (?:a )?(?:table|list))\\b");
    private static final Pattern WORD = Pattern.compile("[\\p{L}\\p{N}_]+");
    private static final Pattern NUMBER = Pattern.compile("(?<![\\p{L}\\d_])[-+]?\\d+(?:\\.\\d+)?(?![\\p{L}\\d_])");
    private static final Pattern SENTENCE = Pattern.compile("(?<=[.!?])\\s+(?!\\d+\\.)");
    private static final Pattern TOTAL = Pattern.compile("(?iu)\\b(?:how many|exactly|count|total|all rows|overall)\\b");
    private static final Pattern SUBJECT = Pattern.compile(
        "(?iu)\\b(?:how many|count(?: of)?|number of)\\s+([^,.;?!\\n]+)");
    private static final Pattern STRUCTURE = Pattern.compile(
        "(?iu)\\b(?:schema|tables?|columns?|fields?|structure)\\b");
    private static final Set<String> SCHEMA = Set.of("a","an","the","and","or","is","are","there","in","of",
        "contains","has","with","includes","table","tables","column","columns","field","fields","dataset","database",
        "this","these","available","named","following","selected","schema");
    private static final Set<String> COUNT = Set.of("there","are","is","the","a","an","has","have","of","in","all",
        "row","rows","record","records","total","count","table","dataset","selected","exactly","number","across","contains");
    private static final List<String> SMALL = List.of("zero","one","two","three","four","five","six","seven",
        "eight","nine","ten","eleven","twelve");
    private final String question, prior;
    private final Set<String> identifiers = new HashSet<>(), descriptors = new HashSet<>();
    private final Map<String,Integer> sizes = new LinkedHashMap<>();
    private final Set<String> labels = new HashSet<>();
    private final Set<String> headings = new HashSet<>();
    private final Set<BigDecimal> numbers = new HashSet<>();
    private boolean partial, complete;
    private record Count(String table, long value, boolean filtered) {}
    private Count count;

    AnswerEvidence(String question, String prior) {
        this.question = question;
        this.prior = prior;
    }

    private static List<String> words(String text) {
        return WORD.matcher(text.toLowerCase(Locale.ROOT)).results().map(m -> m.group()).toList();
    }

    static boolean reformat(String request) { return FORMAT.matcher(request).find(); }

    private static String plain(String text) {
        return text.replaceAll("(?m)^\\h*[-*•]\\h+","").replaceAll("[*|~#]"," ")
            .replaceAll("(?iu)\\band\\b"," ").replaceAll("[\\s,]+"," ").strip().replaceFirst("\\.$","");
    }

    boolean redisplay(String draft) {
        return !prior.isBlank() && reformat(question) && plain(prior).equals(plain(draft));
    }

    void identifier(String name) { identifiers.addAll(words(name)); }

    void schema(Map<?,?> page, Map<String,Object> args, int size) {
        int total = page.get("total") instanceof Number n ? n.intValue() : size;
        if (total < size || (Boolean.TRUE.equals(page.get("truncated")) && total==size)) return;
        String name = args.get("table") instanceof String t ? t : "";
        sizes.put(name,total);
        if (!name.isBlank() && page.get("rows") instanceof List<?> rows)
            for (var row : rows)
                if (row instanceof List<?> fields && fields.size()>1 && fields.get(1) instanceof String type)
                    descriptors.addAll(words(type));
    }

    String inventory(String draft) {
        // A catalog lookup on an unrelated question is a reason to explain scope.
        // Do not substitute an unrequested table count for that explanation.
        if (!STRUCTURE.matcher(question).find() || sizes.isEmpty()
                || Collections.disjoint(words(draft),identifiers)) return null;
        var lines = new ArrayList<String>();
        sizes.forEach((table,size) -> lines.add(table.isEmpty() ? size+" tables"
            : code(table)+" has "+size+" columns"));
        return "Verified in the selected dataset — "+String.join(", ",lines)+".";
    }

    private static String code(String value) {
        return "`"+Memory.clean(value).replaceAll("[\\p{Cntrl}`]"," ")+"`";
    }

    boolean schemaOnly(String draft) {
        var tokens = words(draft);
        return tokens.stream().anyMatch(identifiers::contains)
            && tokens.stream().allMatch(w -> identifiers.contains(w) || descriptors.contains(w) || SCHEMA.contains(w)
                || (sizes.size()==1 && sizes.values().iterator().next().toString().equals(w)));
    }

    void read(Map<?,?> table, List<List<?>> rows, boolean preview) {
        boolean sample = preview || Boolean.TRUE.equals(table.get("truncated"));
        // Once a complete result exists, exploratory samples cannot authorize claims.
        if (complete && sample) return;
        if (partial && !sample) {
            labels.clear();
            numbers.clear();
            headings.clear();
            partial = false;
        }
        if (table.get("columns") instanceof List<?> columns)
            for (Object column : columns) headings.add(String.valueOf(column));
        if (!sample && !complete && rows.size()==1 && rows.getFirst().size()==1
                && rows.getFirst().getFirst() instanceof Number n && table.get("countScope") instanceof String scope
                && table.get("tables") instanceof List<?> tables && tables.size()==1)
            count = new Count(String.valueOf(tables.getFirst()),n.longValue(),scope.equals("filtered"));
        else count = null;
        complete |= !sample;
        partial |= sample;
        for (var row : rows) for (Object cell : row) {
            if (cell instanceof Number n && Double.isFinite(n.doubleValue()))
                numbers.add(new BigDecimal(n.toString()).stripTrailingZeros());
            else if (cell instanceof String value && !value.isBlank())
                labels.add(value.strip().toLowerCase(Locale.ROOT));
        }
    }

    boolean hasData() { return complete || partial; }

    private boolean matches(BigDecimal shown) {
        if (numbers.contains(shown.stripTrailingZeros())) return true;
        // Only round fractional source values, never distinct integer counts.
        return numbers.stream().anyMatch(v -> v.scale() > shown.scale()
            && v.setScale(shown.scale(),RoundingMode.HALF_UP).compareTo(shown)==0);
    }

    private boolean mentionsLabel(String draft) {
        String lower = draft.toLowerCase(Locale.ROOT);
        for (String value : labels) {
            int start = lower.indexOf(value);
            while (start >= 0) {
                int end = start+value.length();
                if ((start==0 || !Character.isLetterOrDigit(lower.charAt(start-1)))
                        && (end==lower.length() || !Character.isLetterOrDigit(lower.charAt(end)))) return true;
                start = lower.indexOf(value,start+1);
            }
        }
        return false;
    }

    private static String numericText(String draft) {
        return draft.replaceAll("(?<=\\d),(?=\\d{3}\\b)","").replaceAll("(?m)^\\h*\\d+[.)]\\h+(?=\\S)","");
    }

    private boolean requestsSubset(List<String> source) {
        String request = question.toLowerCase(Locale.ROOT);
        var subject = SUBJECT.matcher(request);
        if (subject.find()) {
            var terms = words(subject.group(1));
            int end = terms.indexOf(source.getFirst());
            if (end > 0 && !COUNT.containsAll(terms.subList(0,end))) return true;
        }
        return request.matches("(?s).*\\b(?:where|whose|excluding|except|matching|since|between)\\b.*")
            || request.matches("(?s)^(?:and )?only .+\\bones\\b.*");
    }

    private static String grouped(long count) {
        return String.format(Locale.US,"%,d", count);
    }

    private String directCount(String draft) {
        var source = words(count.table.replace('_',' '));
        var allowed = new HashSet<>(COUNT);
        allowed.addAll(source);
        allowed.addAll(words(count.table));
        allowed.add(Long.toString(count.value));
        if (count.value>=0 && count.value<SMALL.size()) allowed.add(SMALL.get((int) count.value));
        // A direct unfiltered count cannot establish a qualified population.
        String text = numericText(draft);
        var tokens = words(text);
        boolean supported = tokens.contains(Long.toString(count.value))
            || (count.value>=0 && count.value<SMALL.size() && tokens.contains(SMALL.get((int)count.value)));
        if (!supported && !(TOTAL.matcher(question).find() && NUMBER.matcher(text).find())) return AnswerChecks.SCOPE;
        if (count.filtered) for (String word : words(question)) if (!NUMBER.matcher(word).find()) allowed.add(word);
        boolean qualified = !count.filtered && !source.isEmpty() && requestsSubset(source);
        if (!supported || qualified || !allowed.containsAll(tokens) || text.contains("%")
                || NUMBER.matcher(text).results().anyMatch(m -> !matches(new BigDecimal(m.group()))))
            return count.filtered ? grouped(count.value)+" rows matched the query."
                : grouped(count.value)+" rows in "+code(count.table)+" (whole table, no filters applied).";
        return null;
    }

    private boolean supported(String draft) {
        // A number inside a returned column name is not a measured value.
        // Only remove a header that matches the returned fields exactly.
        int newline = draft.indexOf('\n');
        if (newline>0 && draft.startsWith("|") && draft.startsWith("|",newline+1)) {
            var header = draft.substring(0,newline).substring(1).split("\\|");
            if (Arrays.stream(header).map(String::strip).allMatch(headings::contains))
                draft = draft.substring(newline+1);
        }
        boolean named = mentionsLabel(draft), measured = false;
        var figures = NUMBER.matcher(numericText(draft));
        boolean numericClaim = false;
        while (figures.find()) {
            numericClaim = true;
            if (matches(new BigDecimal(figures.group()))) measured = true;
            else if (numbers.size()==1 && labels.isEmpty()) return false;
        }
        if (numericClaim && !numbers.isEmpty() && !measured) return false;
        return named || measured;
    }

    String check(String draft) {
        if (partial && (TOTAL.matcher(question).find() || TOTAL.matcher(draft).find()))
            return "Only a partial sample was read from the selected dataset. A total requires a full query.";
        if (count != null) return directCount(draft);
        if (supported(draft)) {
            // Explanatory prose can accompany an analysis. A collection of names
            // or a single measurement cannot establish additional facts.
            if (!numbers.isEmpty() && labels.size()+numbers.size()>1) return null;
            if (Arrays.stream(SENTENCE.split(draft.strip())).allMatch(this::supported)) return null;
        }
        return AnswerChecks.SCOPE;
    }
}
