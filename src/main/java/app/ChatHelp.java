package app;

import java.util.List;
import java.util.Locale;
import java.util.function.Supplier;

/** Only whole, non-analytical messages qualify. Never use model output to select this path. */
final class ChatHelp {
    private static final String HELP = "I can explore the selected dataset, compare groups and summarize records. "
        + "You can inspect the steps behind an answer, then save the question and rerun it when the data changes.";

    enum Intent { GREETING, THANKS, HELP, OTHER }

    static Intent intent(String question) {
        if (question.length() > 100) return Intent.OTHER;
        String text = question.strip().toLowerCase(Locale.ROOT).replaceAll("\\s+", " ")
            .replaceFirst("[.!?]+$", "").strip();
        return switch (text) {
            case "hi", "hey", "hello", "hi there", "hello there", "good morning", "good evening", "good afternoon" ->
                Intent.GREETING;
            case "thanks", "thank you", "thanks a lot", "thank you so much" -> Intent.THANKS;
            case "help", "can you help me", "what can you do", "what can you do for me",
                 "how can you help", "how can you help me", "what can i ask", "what can i ask you" ->
                Intent.HELP;
            default -> Intent.OTHER;
        };
    }

    static String reply(String question, Supplier<List<Datasets.Column>> schema) {
        return switch (intent(question)) {
            case GREETING -> "Hi! What would you like to explore in this dataset? Try asking “What tables are available?”";
            case THANKS -> "You’re welcome!";
            case HELP -> examples(schema);
            default -> null;
        };
    }

    private static String examples(Supplier<List<Datasets.Column>> schema) {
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
