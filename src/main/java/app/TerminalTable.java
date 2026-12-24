package app;

import java.util.Arrays;
import java.util.ArrayList;
import java.util.List;

/** Align simple Markdown tables for a terminal. Leave ambiguous markup untouched. */
final class TerminalTable {
    private static String[] cells(String line) {
        String s = line.strip();
        if (!s.startsWith("|") || !s.endsWith("|") || s.contains("\\|") || s.contains("`") || s.length() < 3)
            return new String[0];
        return Arrays.stream(s.substring(1, s.length()-1).split("\\|", -1))
            .map(String::strip).toArray(String[]::new);
    }

    static String render(String answer) {
        var lines = answer.split("\\R", -1);
        List<String> result = new ArrayList<>();
        boolean fenced = false;
        for (int i = 0; i < lines.length; i++) {
            if (lines[i].stripLeading().matches("(```|~~~).*")) fenced = !fenced;
            if (!fenced && !lines[i].stripLeading().startsWith("```"))
                lines[i] = lines[i].replaceAll("\\*\\*([^*]+)\\*\\*", "$1");
        }
        fenced = false;
        for (int i = 0; i < lines.length; i++) {
            if (lines[i].stripLeading().matches("(```|~~~).*")) fenced = !fenced;
            var header = cells(lines[i]);
            if (!fenced && header.length > 1 && i + 1 < lines.length) {
                var rule = cells(lines[i+1]);
                if (rule.length == header.length && Arrays.stream(rule).allMatch(s -> s.matches(":?-+:?"))) {
                    int end = i+2;
                    var rows = new ArrayList<String[]>();
                    rows.add(header);
                    while (end < lines.length && lines[end].stripLeading().startsWith("|"))
                        rows.add(cells(lines[end++]));
                    if (rows.size() > 1 && rows.stream().allMatch(r -> r.length == header.length)) {
                        int[] widths = new int[header.length];
                        for (var row : rows)
                            for (int j=0; j<widths.length; j++) widths[j] = Math.max(widths[j],row[j].length());
                        for (var row : rows) {
                            var line = new StringBuilder();
                            for (int j=0; j<widths.length; j++) {
                                line.append(row[j]);
                                if (j+1 < widths.length) line.append(" ".repeat(widths[j]-row[j].length()+3));
                            }
                            result.add(line.toString());
                            if (row == header) result.add("─".repeat(line.length()));
                        }
                        i = end-1;
                        continue;
                    }
                }
            }
            result.add(lines[i]);
        }
        return String.join("\n",result);
    }
}
