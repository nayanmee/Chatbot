import fs from "node:fs";
import { exec } from "./runtime.mjs";
import { packaging } from "./compose.mjs";
const java = {
  R1: ["fiveDistinctRequestsAcrossBothClients", "liveLimitAcrossClients"],
  R2: ["duplicateRaceLostResponseAndRestart", "webMayJoinAnActiveSavedRunAndRetryTheSameRequestAfterRestart"],
  R3: [
    "interactiveSlotAndFailureCleanupAtLimitOne",
    "settingsValidateAtomicallyAndSurviveRestart",
    "migratesLegacySettingsWithoutLosingOverrides",
    "rejectsInvalidTimeoutsAtomically",
    "timeoutPersistsAndResetFollowsEnvironment",
    "uploadLimitsApplyToNewDatasetsOnly",
    "diskOnlyModeAndStagingCapacity",
    "invalidUploadsExplainWhatToChange",
    "updateKeepsIdentityAndRejectsUnsafeReplacements",
    "updatesRespectWebCliAndPendingRunsOnlyOnTheTargetDataset",
    "competingUpdatesCannotOverwriteTheWinner",
  ],
  R4: "recoverAbandonedRunsWithoutAutomaticReplay",
  R5: [
    "clarificationAndSessionSurviveReconnect",
    "schemaHintsAreBoundedStructuralAndRunLocal",
    "discoveredColumnsCanStillNeedClarificationBeforeCombining",
    "groupComparisonStillNeedsOneMeasure",
    "handlesOtherUnitsAndNamingConventions",
    "explicitOrPreviouslyResolvedMeasuresProceed",
    "ignoresExpressionsLiteralsAndUnrelatedColumns",
  ],
  R6: [
    "compactionKeepsOriginalHistoryAndRecentTurns",
    "settingsRemainStableAcrossClarification",
    "clarificationWithNoQueryBudgetFailsBeforeAnotherCall",
    "modelWindowUsesOnlyTheConfiguredCatalogEntryAndWorksOffline",
    "upgradeKeepsLegacyTotalsSeparateFromPerPromptUsage",
  ],
  R7: [
    "snapshotsNeverEchoContextOrModelAnswer",
    "alignsRowsAndPreservesSurroundingText",
    "localHelpUsesBoundSchemaAndMixedRequestsStillNeedEvidence",
    "conversationalRoutingRejectsExtraInstructionsAndUnsafeIdentifiers",
    "savedRunUsesConfirmedMeaningAndLatestFormatWithoutReplayingOldAnswers",
    "savedFollowUpUsesOnlyPriorRequestsAndDefinitionsFromThatTurn",
    "onlyCompletedSavedExecutionsCanBranch",
    "clarifiedRerunKeepsItsOwnMeaningAndFormattingAcrossBranchRetries",
    "branchRestoresEarlierTurnsWithFreshAnswerAndIndependentMemory",
    "scopeUsesValuesNotAliasesOrUnrelatedSentences",
    "countRejectsUnsupportedScopeButPreservesUnqualifiedReplies",
    "schemaDiscoveryChecksTheFullSizeAndKeepsRealNames",
    "unrelatedQuestionAfterDiscoveryGetsAScopeExplanation",
    "ongoingFormattingAndMetricDefinitionsHaveDifferentLifetimes",
    "lastDispatchAfterClarificationIsReservedForAnAnswer",
    "toolTextOnFinalCallAfterClarificationFailsWithoutReplay",
    "toolTextGetsAtMostOneCorrectionBeforeMarkdownFormatting",
    "listOnlyKeepsRequestedCaveatAlongsideTable",
    "blankFinalTextHasSpecificFailureAtBudgetLimit",
    "legacyToolTextIsExcludedFromHistoryAnswersAndFuturePrompts",
    "prefacesFollowTheResultWithoutLosingCaveats",
    "preservesUserOrderingAndUnknownMarkdown",
    "missingMeasurementsCannotPredictTheMean",
    "explicitScenariosAndUncertaintyStayIntact",
    "onlyRequestedResultsRemainAcrossDatasets",
    "requestedContextAndComplexAnswersSurvive",
  ],
  S2: [
    "secretsNeverReachTrace",
    "keylessStartBlocksNewRuns",
    "verificationProtectsExistingKeyAndRejectsStaleChanges",
    "savedKeySurvivesRestartAndRemovalRestoresEnvironment",
  ],
};
const python = {
  S1: [
    "test_requires_dataset_table_read",
    "test_constant_projections_do_not_supply_evidence",
    "test_count_scope_tracks_only_direct_counts_and_reports_observed_reads",
    "test_dataset_read_forms",
    "test_denied_queries_leave_dataset_unchanged",
    "test_sql_tool_advertises_enforced_limits",
    "test_sql_timeout_is_request_scoped",
    "test_like_pattern_limit_counts_bytes",
    "test_timeout_reports_how_to_reduce_work",
  ],
  F3: ["test_discovery_and_analysis", "test_text_filters_and_partitioned_lag",
    "test_schema_is_not_limited_to_100_records", "test_schema_paging_preserves_counts_and_order_with_long_names"],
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
      if (kind === "java") {
        if (!built) throw Error("Build failed");
        const start = Date.now();
        exec("mvn", ["-q", "test", "-Dmaven.test.failure.ignore=true"]);
        for (const name of ["RunsTest", "UploadSettingsTest", "SqlTimeoutSettingsTest", "MeasureChoiceTest", "AnswerQualityTest", "ApiKeySettingsTest", "CliOutputTest"]) {
          const file = "target/surefire-reports/TEST-app." + name + ".xml";
          if (fs.statSync(file).mtimeMs < start - 10) throw Error("No fresh JUnit evidence for " + name);
          Object.assign(cases, JSON.parse(exec(process.env.PYTHON, ["frontend/eval/gates.py", kind, file])));
        }
      } else cases = JSON.parse(exec(process.env.PYTHON, ["frontend/eval/gates.py", kind]));
    } catch (e) {
      error = e.message;
    }
    for (const [id, names] of Object.entries(map)) {
      await suite.run(id, kind, async (c) => {
        for (const name of [names].flat()) {
          const [status, reason] = cases[name] || ["BLOCKED", error || "Test not found"];
          c.mark(status, name, reason);
        }
      });
    }
    for (const [name, [status, reason]] of Object.entries(cases))
      if (!Object.values(map).flat().includes(name) && status !== "PASS") throw Error(name + " " + reason);
  }
  await suite.run("P1", "startup", packaging);
}
