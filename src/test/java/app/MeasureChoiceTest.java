package app;

import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class MeasureChoiceTest {
    private static final List<String> COLUMNS = List.of("region", "net_kg", "gross_kg");
    private static final String SQL = """
        SELECT region, ROUND(AVG(s."gross_kg"), 2), AVG(s.[net_kg]), COUNT(*)
        FROM "Shipments" s GROUP BY region
        """;

    private static MeasureChoice weights(String request, String confirmed) {
        return MeasureChoice.find(request, confirmed, SQL, "shipments", COLUMNS);
    }

    @Test void groupComparisonStillNeedsOneMeasure() {
        var choice = new MeasureChoice("net_kg", "gross_kg");
        assertEquals(choice, weights("Compare regions by average weight.", ""));
        assertEquals(choice, weights("Use two decimals from now on. Mean weight in Europe?", ""));
        assertEquals(choice, weights("Average weight?", "How should I group shipments? → By region"));
        assertEquals(List.of("Use net_kg", "Use gross_kg", "Show both separately"), choice.prompt().get("options"));
    }

    @Test void handlesOtherUnitsAndNamingConventions() {
        var meters = List.of("peakEnergyKwh", "offpeakEnergyKwh");
        assertEquals(new MeasureChoice(meters.getFirst(), meters.getLast()), MeasureChoice.find(
            "Total energy by day?", "", "SELECT SUM(peakEnergyKwh), TOTAL(offpeakEnergyKwh) FROM meters",
            "meters", meters));
        assertEquals(new MeasureChoice("paid value", "billed value"), MeasureChoice.find(
            "Average invoice value?", "", "SELECT AVG([paid value]), AVG([billed value]) FROM invoices",
            "invoices", List.of("paid value", "billed value")));
    }

    @Test void explicitOrPreviouslyResolvedMeasuresProceed() {
        for (String request : List.of("Average gross weight?", "Mean net_kg for this turn only?",
                "Compare the average net and gross weights", "Show both averages", "Show average weights side-by-side",
                "Average of each field?", "How many shipments?"))
            assertNull(weights(request, ""), request);
        assertNull(weights("Mean weight?", "Which weight in kg? → Use net weight"));
        assertNull(weights("Mean weight?", "Which measure should I use, net_kg or gross_kg? → Show both separately"));
    }

    @Test void ignoresExpressionsLiteralsAndUnrelatedColumns() {
        for (String sql : List.of("SELECT AVG(net_kg), 'AVG(gross_kg)' FROM shipments",
                "SELECT AVG(net_kg), SUM(gross_kg) FROM shipments",
                "SELECT AVG(net_kg), AVG(gross_kg) FROM other",
                "SELECT AVG(net_kg), AVG(gross_kg) FROM shipments JOIN other USING (id)",
                "SELECT AVG(net_kg), (SELECT AVG(gross_kg) FROM shipments) FROM shipments",
                "SELECT AVG(net_kg), AVG(COALESCE(gross_kg, 0)) FROM shipments"))
            assertNull(MeasureChoice.find("Average weight?", "", sql, "shipments", COLUMNS), sql);
        assertNull(MeasureChoice.find("Average weight?", "", SQL, "shipments", List.of("id", "net_kg")));
        assertNull(MeasureChoice.find("Average shipment stats?", "", "SELECT AVG(price_usd), AVG(net_kg) FROM shipments",
            "shipments", List.of("price_usd","net_kg")));
    }
}
