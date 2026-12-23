import fs from "node:fs";
import { exec, Blocked } from "./runtime.mjs";
const java = {
  R1: "fiveDistinctRequestsAcrossBothClients",
  R2: "duplicateRaceLostResponseAndRestart",
  R3: "interactiveSlotAndFailureCleanupAtLimitOne",
  R4: "recoverAbandonedRunsWithoutAutomaticReplay",
  R5: "clarificationAndSessionSurviveReconnect",
  R6: "compactionKeepsOriginalHistoryAndRecentTurns",
  R7: "savedRunUsesConfirmedMeaningAndLatestFormatWithoutReplayingOldAnswers",
  S2: "secretsNeverReachTrace",
};
const python = {
  S1: "test_denied_queries_leave_dataset_unchanged",
  F3: "test_discovery_and_analysis",
  F1: "test_boundary_and_unanswered",
  F2: "test_baseline_and_batch",
};
export async function gates(suite, built) {
  for (const [kind, map] of [
    ["java", java],
    ["python", python],
  ]) {
    let cases = {},
      error;
    try {
      const file = "target/surefire-reports/TEST-app.RunsTest.xml";
      if (kind === "java") {
        if (!built) throw Error("Build failed");
        const start = Date.now();
        exec("mvn", ["-q", "test", "-Dmaven.test.failure.ignore=true"]);
        if (fs.statSync(file).mtimeMs < start - 10) throw Error("No fresh JUnit evidence");
      }
      cases = JSON.parse(exec(process.env.PYTHON, ["frontend/eval/gates.py", kind, file]));
    } catch (e) {
      error = e.message;
    }
    for (const [id, name] of Object.entries(map)) {
      await suite.run(id, kind, async (c) => {
        const [status, reason] = cases[name] || ["BLOCKED", error || "Test not found"];
        c.mark(status, name, reason);
      });
    }
    for (const [name, [status, reason]] of Object.entries(cases))
      if (!Object.values(map).includes(name) && status !== "PASS") throw Error(name + " " + reason);
  }
  await suite.run("P1", "startup", async () => {
    const found = ["compose", "docker-compose"].some((n) =>
      ["yml", "yaml"].some((x) => fs.existsSync(n + "." + x)),
    );
    throw new Blocked(
      found
        ? "Clean checkout and second-start verification pending"
        : "No Compose file. Clean startup and seed persistence are unverified.",
    );
  });
}
