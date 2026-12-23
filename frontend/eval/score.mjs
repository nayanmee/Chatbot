import { catalog, focusCases, groups, priority, worst } from "./suite.mjs";
import { createHash } from "node:crypto";
export const live = (id) => /^[MDJ]|^U7$/.test(id);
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
  const data = structuredClone(raw);
  applyReviews(data, audit);
  const cases = data.mode === "focused" ? focusCases : catalog;
  const items = Object.keys(cases)
    .filter((id) => data.mode !== "focused" || !data.focusId || id === data.focusId)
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
      .filter((t) => t.expected !== undefined)
      .map((t) => (t.reviewSource ? t.raw : t)),
  );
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
    liveAttempts: tally(liveRows),
    observed: executions.length,
    medianMs: p(0.5),
    p95Ms: p(0.95),
    complete: !data.errors?.length && rows.every((x) => !x.missing) && !!data.finished,
    ready:
      !!data.finished &&
      rows.every((x) => !x.missing) &&
      data.mode === "full" &&
      critical.total === critical.passed &&
      !data.errors?.length,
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
