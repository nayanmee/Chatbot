package app;

import org.junit.jupiter.api.Test;
import java.util.List;
import java.util.Map;
import static org.junit.jupiter.api.Assertions.*;

class AnswerQualityTest {
    private final AnswerChecks checks = new AnswerChecks();
    private static final String TABLE = "| Site | Output (kWh) |\n|:---|---:|\n| East | 420 |\n| West | 320 |";
    private static final String MAPPING = "Using `site_code` as the site, I summed `energy_kwh`. Missing days were excluded.";
    private static final String NOTE = "Two meters had no readings.";

    @Test void scopeUsesValuesNotAliasesOrUnrelatedSentences() {
        var checks = new AnswerChecks();
        checks.completed("execute_readonly_sql",Map.of(),Map.of("text_output",List.of(Map.of(
            "columns",List.of("fabricated"),"rows",List.of(List.of("Pear"),List.of("Plum"))))));
        assertEquals(AnswerChecks.SCOPE,checks.fallback("Fabricated"));
        assertEquals(AnswerChecks.SCOPE,checks.fallback("Pear and Plum. A new unsupported claim."));
        assertEquals(AnswerChecks.SCOPE,checks.fallback("Pearson"));
        assertNull(checks.fallback("Pear and Plum"));
        var stats = new AnswerChecks();
        stats.completed("execute_readonly_sql",Map.of(),Map.of("text_output",List.of(Map.of(
            "columns",List.of("site","mean"),"rows",List.of(List.of("North",13.236))))));
        assertNull(stats.fallback("North averaged 13.24 kWh."));
        assertEquals(AnswerChecks.SCOPE,stats.fallback("North averaged 98 kWh."));
        var years = new AnswerChecks();
        years.completed("execute_readonly_sql",Map.of(),Map.of("text_output",List.of(Map.of(
            "columns",List.of("Year 1","Year 2"),"rows",List.of(List.of(420,420))))));
        assertNull(years.fallback("|Year 1|Year 2|\n|---|---|\n|420|420|"));
        assertEquals(AnswerChecks.SCOPE, years.fallback("|Year 1|Year 2|\n|---|---|\n|420|320|"));
    }

    @Test void countRejectsUnsupportedScopeButPreservesUnqualifiedReplies() {
        var data = Map.of("text_output",List.of(Map.of("columns",List.of("n"), "rows",List.of(List.of(1200)),
            "tables",List.of("devices"),"countScope","all")));
        var total = new AnswerChecks("How many devices across all types? Give just the count.","");
        total.completed("execute_readonly_sql",Map.of(),data);
        assertNull(total.fallback("1,200"));
        assertNull(total.fallback("There are **1,200 devices**."));
        assertFalse(total.fallback("There are 9,999 devices.").contains("9,999"));
        var part = new AnswerChecks("How many active devices?","");
        part.completed("execute_readonly_sql",Map.of(),data);
        assertTrue(part.fallback("1,200").contains("no filters"));
        assertFalse(part.fallback("1,200 active devices").contains("active"));
    }

    @Test void schemaDiscoveryChecksTheFullSizeAndKeepsRealNames() {
        var page = Map.of("columns",List.of("name","type"),
                "rows",List.of(List.of("task_description","TEXT"), List.of("risk_assessment","REAL")),
                "truncated",true,"total",101,"nextOffset",2);
        var fields = new AnswerChecks("List the columns of sqlitemetrics.","");
        fields.completed("describe_table",Map.of("table","sqlitemetrics"),Map.of("text_output",List.of(page)));
        assertNull(fields.fallback("sqlitemetrics has 101 columns."));
        assertTrue(fields.fallback("sqlitemetrics has 2 columns.").contains("101 columns"));
        String names = "sqlitemetrics contains task_description and risk_assessment";
        assertEquals(names,Memory.clean(names));
        assertNull(fields.fallback(names));
        assertEquals("token count",Memory.clean("token count"));
        assertFalse(Memory.clean("Authorization: Bearer synthetic-credential").contains("synthetic"));
    }

    @Test void unrelatedQuestionAfterDiscoveryGetsAScopeExplanation() {
        var question = new AnswerChecks("Who invented the transistor?","");
        question.completed("list_tables",Map.of(),Map.of("text_output",List.of(Map.of(
            "columns",List.of("name"),"rows",List.of(List.of("meters"),List.of("readings"))))));
        assertEquals(AnswerChecks.SCOPE,question.fallback("The meters and readings tables lack this information."));
    }

    @Test void onlyRequestedResultsRemainAcrossDatasets() {
        String draft = "**Sites over 300 kWh**\n\n" + TABLE
            + "\n\nMethod: Aggregated per site. North (290 kWh) and South (40 kWh) are excluded.";
        for (String question : new String[]{"List only the qualifying sites and their output.",
                "Which exceeded 300 kWh? Show me just those sites.", "Only return the table."}) {
            assertEquals(TABLE, AnswerChecks.scopedResult(draft,question));
            assertEquals(TABLE, AnswerChecks.scopedResult(TABLE,question));
        }
        String crlf = TABLE.replace("\n","\r\n");
        assertEquals(crlf,AnswerChecks.scopedResult(crlf+"\r\nNotes: Other plants missed the target.","Show only the winners."));
    }

    @Test void requestedContextAndComplexAnswersSurvive() {
        String withNote = TABLE + "\n\n" + NOTE;
        for (String question : new String[]{"List the sites by output.",
                "List only the top sites and include a caveat about missing readings.",
                "Show only the top sites with an explanation.",
                "Give just the winners and explain why.",
                "Do not list only the best sites."})
            assertEquals(withNote,AnswerChecks.scopedResult(withNote,question));
        for (String answer : new String[]{TABLE+"\n\n"+TABLE, "```\n"+TABLE+"\n```",
                "Some readings are incomplete.\n\n"+TABLE, "East, West", "| East |\n| West |", "- East\n- West"})
            assertEquals(answer,AnswerChecks.scopedResult(answer,"List only the qualifying sites."));
        String leaked = TABLE + "\n\n<|DSML|calls>";
        assertEquals(AnswerChecks.Issue.TOOL_TEXT,AnswerChecks.invalidDraft(leaked));
    }

    @Test void prefacesFollowTheResultWithoutLosingCaveats() {
        String intro = "Saved your preference for whole numbers.";
        String titled = "**Daily production**\n\n" + TABLE;
        for (var pair : new String[][] {{MAPPING,TABLE}, {intro,titled}, {intro,"**740 kWh** recorded."}}) {
            String draft = String.join("\n\n",pair[0],pair[1],NOTE);
            String answer = String.join("\n\n",pair[1],pair[0],NOTE);
            assertEquals(answer,checks.present(draft,"How much electricity was generated?"));
            assertEquals(answer,checks.present(answer,"How much electricity was generated?"));
        }
    }

    @Test void preservesUserOrderingAndUnknownMarkdown() {
        String methodFirst = MAPPING + "\n\n" + TABLE;
        assertEquals(methodFirst,checks.present(methodFirst,"Explain the method first and show the table."));
        assertEquals(methodFirst,checks.present(methodFirst,"Start with my assumptions."));
        for (String draft : new String[]{
            "Production dropped by 15%.\n\n"+TABLE,
            "Only two sites have readings.\n\n"+TABLE,
            MAPPING+"\n\n```sql\nSELECT 1\n```",
            MAPPING+"\n\n| just one line |",
            "Saved your preference.\n\n- First\n- Second",
            TABLE+"\n\n"+NOTE
        }) assertEquals(draft,checks.present(draft,"Summarize the data."));
    }

    @Test void missingMeasurementsCannotPredictTheMean() {
        for (String draft : new String[]{
            "The average is 13.2 kg; the 30 unanswered ones are excluded and would raise the average if counted.",
            "The **missing measurements** would decrease the mean.",
            "Including the unknown values will increase the average."
        }) assertEquals(AnswerChecks.Issue.MISSING_EFFECT,checks.issue(draft));
    }

    @Test void explicitScenariosAndUncertaintyStayIntact() {
        String claim = "The missing readings would lower the average.";
        assertNull(checks.issue(claim,"Treat missing readings as zero."));
        assertNull(checks.issue("Assuming a replacement of zero. " + claim));
        assertNull(checks.issue("The missing measurements would lower the mean if below the measured mean."));
        assertNull(checks.issue("Unknown readings could increase or decrease the mean."));
        assertNull(checks.issue("The effect of the missing values on the mean is unknown."));
        assertNull(checks.issue("Including missing rows would increase the count."));
        assertNull(checks.issue("We cannot say whether the missing measurements would lower the average."));
    }
}
