package app;

import java.util.*;
import java.util.regex.Pattern;

/**
 * A narrow backstop for a single requested measure and two competing aggregates.
 * This is a clarification heuristic. SQLite and MCP still own parsing and authorization.
 */
record MeasureChoice(String first, String second) {
    // Only simple field arguments in one table. Leave expressions and joins to the agent.
    private static final String IDENT = "(?:[\\p{L}\\p{N}_]+|\"[\\p{L}\\p{N}_ ]+\"|\\x60[\\p{L}\\p{N}_ ]+\\x60|\\[[\\p{L}\\p{N}_ ]+\\])";
    private static final Pattern AGGREGATE = Pattern.compile(
        "(?iu)\\b(avg|sum|total)\\s*\\(\\s*(?:distinct\\s+)?(?:" + IDENT + "\\s*\\.\\s*)?(" + IDENT + ")\\s*\\)");
    private static final Pattern FROM = Pattern.compile("(?iu)\\bfrom\\s+(" + IDENT + ")");
    private static final Pattern EXPLICIT_SET = Pattern.compile(
        "(?iu)\\b(?:both|side[ -]by[ -]side|all (?:available )?(?:fields|columns|measures|metrics|averages|totals)|each (?:field|column|measure|metric))\\b");
    private static final Pattern COMPLEX = Pattern.compile("(?i)\\b(?:join|union|intersect|except)\\b|--|/\\*");
    private static final Pattern LITERAL = Pattern.compile("'(?:[^']++|'')*+'");

    static MeasureChoice find(String question, String confirmed, String sql, String table, List<String> names) {
        if (names.size() < 2 || sql.length() > 10000 || EXPLICIT_SET.matcher(question).find()) return null;
        String query = LITERAL.matcher(sql).replaceAll("''");
        if (COMPLEX.matcher(query).find()) return null;
        var from = FROM.matcher(query);
        if (!from.find() || !identifier(from.group(1)).equalsIgnoreCase(table) || from.find()) return null;

        var asked = new HashSet<>(words(question));
        boolean average = !Collections.disjoint(asked, Set.of("mean","average","avg"));
        boolean total = asked.contains("total") || asked.contains("sum");
        if (!average && !total) return null;
        Map<String,Set<String>> fields = new HashMap<>();
        var match = AGGREGATE.matcher(query);
        while (match.find()) {
            boolean avg = match.group(1).equalsIgnoreCase("avg");
            if (avg ? !average : !total) continue;
            fields.computeIfAbsent(avg ? "avg" : "sum", k -> new TreeSet<>(String.CASE_INSENSITIVE_ORDER))
                .add(identifier(match.group(2)));
        }
        for (var pair : fields.values()) {
            if (pair.size()!=2) continue;
            var candidates = names.stream().filter(pair::contains).toList();
            if (candidates.size()!=2) continue;
            String left = candidates.getFirst(), right = candidates.getLast();
            if (left.length()>120 || right.length()>120 || !Memory.clean(left).equals(left) || !Memory.clean(right).equals(right)) continue;
            var a = words(left);
            var b = words(right);
            if (a.size()<2 || a.size()!=b.size()) continue;
            var shared = new HashSet<>(a);
            shared.retainAll(b);
            var onlyA = new HashSet<>(a);
            var onlyB = new HashSet<>(b);
            onlyA.removeAll(shared);
            onlyB.removeAll(shared);
            if (shared.isEmpty() || onlyA.size()!=1 || onlyB.size()!=1) continue;
            var qualifiers = new HashSet<>(onlyA);
            qualifiers.addAll(onlyB);
            if (!Collections.disjoint(qualifiers, asked)) continue;
            // A confirmation belongs to this metric only if it includes both a
            // distinguishing word and a shared word. Formatting is kept separate.
            if (confirmed.lines().map(MeasureChoice::words).anyMatch(line ->
                !Collections.disjoint(line,shared) && !Collections.disjoint(line,qualifiers))) continue;
            return new MeasureChoice(left, right);
        }
        return null;
    }

    private static String identifier(String token) {
        return "\"[`".indexOf(token.charAt(0))<0 ? token : token.substring(1,token.length()-1);
    }

    private static List<String> words(String text) {
        return Arrays.asList(text.replaceAll("([\\p{Ll}\\d])(\\p{Lu})","$1 $2")
            .toLowerCase(Locale.ROOT).split("[^\\p{L}\\p{N}]+"));
    }

    Map<String,Object> prompt() {
        return Map.of("question","Which measure should I use, " + first + " or " + second + "?",
            "options",List.of("Use " + first, "Use " + second, "Show both separately"));
    }
}
