package app;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.util.HashSet;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class CliOutputTest {
    @Test void snapshotsNeverEchoContextOrModelAnswer() throws Exception {
        var json = new ObjectMapper();
        var trace = json.readTree("""
            [{"seq":1,"kind":"WAIT","name":"model permit","status":"COMPLETED"},
             {"seq":2,"kind":"MODEL","name":"provider","status":"COMPLETED",
              "input":"Current request: private","output":"final answer","promptTokens":42},
             {"seq":3,"kind":"TOOL","name":"execute_readonly_sql","status":"COMPLETED",
              "input":"SELECT 1","output":"one row"}]
            """);
        for (boolean verbose : new boolean[]{false,true}) {
            var bytes = new ByteArrayOutputStream();
            var log = new PrintStream(bytes);
            var seen = new HashSet<String>();
            RunQuestion.printTrace(trace,seen,verbose,log);
            var first = bytes.toString();
            RunQuestion.printTrace(trace,seen,verbose,log);
            assertEquals(first,bytes.toString());
            assertFalse(first.contains("private") || first.contains("final answer"));
            assertEquals(verbose,first.contains("SELECT 1"));
            assertEquals(verbose,first.contains("one row"));
            assertEquals(verbose,first.contains("Prompt tokens: 42"));
            if (!verbose) assertEquals("✓ Step 1 · Run read-only SQL",first.strip());
        }
    }

    @Test void alignsRowsAndPreservesSurroundingText() {
        String table = "| Name | Count |\n|---|---:|\n| A | 1 |\n| Longer | 20 |";
        assertEquals("Intro\nName     Count\n"+"─".repeat(14)+"\nA        1\nLonger   20\nEnd",
            TerminalTable.render("**Intro**\n"+table.replace("Longer","**Longer**")+"\nEnd"));
        for (var text : new String[]{table+"\n| incomplete |", "```\n"+table+"\n```", "a | b",
                table.replace("Longer","A\\|B")}) assertEquals(text,TerminalTable.render(text));
    }
}
