import {
  catalog,
  focusCases,
  focusSelection,
  groups,
  judgeControls,
  priority,
  schema,
  worst,
} from "./suite.mjs";
import { createHash } from "node:crypto";
// Count scheduled user turns, including saved executions. Missing turns must
// stay in the denominator when a journey ends early.
const turns = {
  M1: 2,
  M2: 3,
  M3: 4,
  M4: 5,
  M5: 4,
  M6: 6,
  D1: 3,
  D2: 1,
  D3: 1,
  D4: 1,
  D5: 3,
  D6: 6,
  D7: 2,
  G1: 1,
  G2: 1,
  G3: 1,
  G4: 2,
  U7: 2,
};
export const live = (id) => id === "J1" || Object.hasOwn(turns, id);
export const scheduledTurns = (id, mode) => (mode === "focused" && id[0] === "D" ? 1 : turns[id] || 0);
export const variants = (id, count) => {
  if (["M1", "M2", "D1", "U7"].includes(id))
    return Array.from({ length: count }, (_, i) => "live " + (i + 1));
  if (id === "J1") return ["controls"];
  if (live(id)) return ["live 1"];
  if (["U1", "U2", "U4", "U5", "U8"].includes(id)) return ["desktop", "mobile"];
  if (id === "S3" || id[0] === "U") return ["desktop"];
  if (["R8", "S4"].includes(id)) return ["process"];
  if (id === "P1") return ["startup"];
  if (id === "S1" || id[0] === "F") return ["python"];
  return ["java"];
};
const nonpass = (a) => a.status !== "PASS";
export function tally(rows) {
  const count = (status) => rows.filter((x) => x.status === status).length;
  const total = rows.length,
    passed = count("PASS");
  return {
    total,
    passed,
    failed: count("FAIL"),
    review: count("REVIEW"),
    blocked: count("BLOCKED"),
    skipped: count("NOT RUN"),
    pct: total ? Math.round((passed * 1000) / total) / 10 : null,
  };
}
export const evidenceDigest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
function dimension(rows) {
  const t = tally(rows);
  t.tested = t.total - t.skipped - t.blocked;
  if (!t.tested) t.pct = null;
  return t;
}
function turnScores(row, mode) {
  const runs = row.status === "NOT RUN" ? [] : row.steps.filter((s) => s.runId);
  return Array.from({ length: scheduledTurns(row.id, mode) }, (_, i) => {
    const run = runs[i];
    const evidence = run ? row.steps.filter((s) => s.evidenceRunId === run.runId) : [];
    const checks = evidence.filter((s) => s.dimension === "correctness" || s.judgeSubmitted);
    const requiresGrade = mode === "full" && !checks.some((s) => s.judgeSubmitted);
    return {
      id: row.id,
      completion: run?.status || "NOT RUN",
      correctness: requiresGrade ? "NOT RUN" : worst(checks.map((s) => s.status)),
      grounding: worst(evidence.filter((s) => s.dimension === "grounding").map((s) => s.status)),
    };
  });
}
function applyReviews(data, audit) {
  if (audit?.evidenceDigest && audit.evidenceDigest !== evidenceDigest(data))
    throw Error("Review does not match the recorded run");
  for (const edit of audit?.reviews || []) {
    const row = data.results.find((x) => x.id === edit.id && x.variant === edit.variant);
    const step = row?.steps[edit.index];
    if (
      !step ||
      step.raw ||
      step.status !== edit.original ||
      !["PASS", "FAIL", "REVIEW"].includes(edit.status)
    )
      throw Error("Review does not match raw evidence");
    step.raw = {
      status: step.status,
      detail: step.detail,
      label: step.label,
      judge: step.judge,
      expected: step.expected,
    };
    if (edit.source) step.reviewSource = edit.source;
    if (edit.label) step.label = edit.label;
    if (edit.judge) step.judge = edit.judge;
    if (edit.expected) step.expected = edit.expected;
    if (edit.image) row.images.push(edit.image);
    step.status = edit.status;
    step.detail = edit.reason;
    row.status = worst(row.steps.map((t) => t.status));
  }
}
export function score(raw, audit) {
  if (raw.schema != null && raw.schema !== schema)
    throw Error(
      "Incompatible evaluation version. Open the archived HTML or use the matching revision to rebuild it.",
    );
  const data = structuredClone(raw);
  applyReviews(data, audit);
  const focused = data.mode === "focused";
  const cases = focused ? focusCases : catalog;
  const scheduled = [];
  const items = (focused ? focusSelection(data.focusId) : Object.keys(cases))
    .filter((id) => data.mode !== "offline" || !live(id))
    .map((id) => {
      const attempts = variants(id, data.repeats).map(
        (v) =>
          data.results.find((x) => x.id === id && x.variant === v) || {
            id,
            variant: v,
            status: "BLOCKED",
            missing: true,
            steps: [
              {
                status: "BLOCKED",
                label: "No completed case record",
                detail: data.errors?.join(" · ") || "Run interrupted",
              },
            ],
            images: [],
          },
      );
      for (const a of attempts) {
        const turns = turnScores(a, data.mode);
        scheduled.push(...turns);
        if (
          id === "J1" &&
          a.status === "PASS" &&
          a.steps.filter((s) => s.judgeSubmitted).length !== judgeControls.length
        )
          a.steps.push({ status: "NOT RUN", label: "Missing judge calibration request" });
        if (
          a.status === "PASS" &&
          turns.some(
            (t) =>
              t.completion === "NOT RUN" ||
              t.correctness === "NOT RUN" ||
              (id[0] === "G" && t.grounding === "NOT RUN"),
          )
        )
          a.steps.push({ status: "NOT RUN", label: "Missing live turn or assessment" });
        a.status = worst([a.status, worst(a.steps.map((s) => s.status))]);
      }
      const status = worst(attempts.map((a) => a.status));
      const issue = attempts.flatMap((x) => x.steps).find((s) => s.status === status && nonpass(s));
      const mixed = attempts.some((a) => a.status === "PASS") && status !== "PASS";
      return {
        id,
        priority: priority(id),
        group: groups[id[0]],
        title: cases[id],
        attempts,
        status,
        issue,
        mixed,
      };
    });
  const rows = items.flatMap((s) => s.attempts);
  const attempts = tally(rows);
  const overall = tally(items);
  const critical = tally(items.filter((x) => x.priority === "P0"));
  const byGroup = Object.fromEntries(
    Object.entries(groups)
      .map(([i, g]) => [g, tally(items.filter((r) => r.id[0] === i))])
      .filter(([, v]) => v.total),
  );
  const liveRows = rows.filter((r) => live(r.id) && r.id !== "J1");
  // Independent fact checks can change a scenario, never the judge's own acceptance rate.
  const graded = tally(
    liveRows
      .flatMap((r) => r.steps)
      .filter((t) => t.judgeSubmitted)
      .map((t) => t.raw || t)
      .map((t) => ({ status: t.judge || t.status })),
  );
  const measure = (key, rows) => dimension(rows.map((r) => ({ status: r[key] })));
  const completion = measure("completion", scheduled);
  const correctness = measure("correctness", scheduled);
  const grounding = measure(
    "grounding",
    scheduled.filter((r) => r.id[0] === "G"),
  );
  const functional = dimension(items.filter((r) => !live(r.id)));
  const controlCalls = rows.find((r) => r.id === "J1")?.steps.filter((s) => s.judgeSubmitted).length || 0;
  const complete =
    !!data.finished &&
    !data.errors?.length &&
    rows.every(
      (x) =>
        !x.missing &&
        !["NOT RUN", "BLOCKED"].includes(x.status) &&
        x.steps.every((s) => !["NOT RUN", "BLOCKED"].includes(s.status)),
    ) &&
    ![completion, correctness, grounding].some((t) => t.skipped || t.blocked);
  const executions = liveRows.flatMap((r) => r.steps).filter((s) => s.runId);
  const durations = executions
    .map((s) => s.ms)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const p = (q) => durations[Math.ceil(durations.length * q) - 1] ?? null;
  const metrics = {
    id: data.id,
    mode: data.mode,
    focusId: data.focusId,
    overall,
    critical,
    attempts,
    byGroup,
    graded,
    controlCalls,
    functional,
    completion,
    correctness,
    grounding,
    liveAttempts: tally(liveRows),
    observed: executions.length,
    medianMs: p(0.5),
    p95Ms: p(0.95),
    complete,
    ready:
      complete &&
      data.mode === "full" &&
      critical.total === critical.passed &&
      graded.total === correctness.total &&
      !!graded.total &&
      (data.usage?.judge == null || data.usage.judge === graded.total + controlCalls),
    scenarios: items.map(({ id, priority, status, mixed, attempts }) => ({
      id,
      priority,
      status,
      mixed,
      trials: attempts.map((a) => a.status),
    })),
  };
  return { items, metrics };
}
