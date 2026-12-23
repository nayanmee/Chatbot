import { test } from "node:test";
import assert from "node:assert/strict";
import { catalog, Case } from "./suite.mjs";
import { live, score, variants } from "./score.mjs";
import { validateSLA, verifyRevenue } from "./live.mjs";
const sample = (mode = "full") => ({
  mode,
  repeats: 3,
  finished: "done",
  results: Object.keys(catalog)
    .filter((id) => mode === "full" || !live(id))
    .flatMap((id) => variants(id, 3).map((variant) => ({ id, variant, status: "PASS", steps: [] }))),
});
test("one failure fails all of that scenario, never all of its siblings", () => {
  const raw = sample();
  raw.results.find((r) => r.id === "M2").status = "FAIL";
  raw.results.find((r) => r.id === "U8").status = "REVIEW";
  const { metrics } = score(raw);
  assert.equal(metrics.attempts.total, 52);
  assert.equal(metrics.overall.passed, 37);
  assert.equal(metrics.critical.failed, 1);
  assert.equal(metrics.ready, false);
  assert.equal(metrics.scenarios.find((s) => s.id === "M2").mixed, true);
});
test("missing trials block release, offline excludes paid checks", () => {
  const raw = sample();
  raw.results.splice(
    raw.results.findIndex((r) => r.id === "U7"),
    1,
  );
  assert.equal(score(raw).metrics.overall.blocked, 1);
  assert.equal(score(raw).metrics.complete, false);
  assert.equal(score(sample("offline")).metrics.overall.total, 24);
  assert.equal(score(sample("offline")).metrics.ready, false);
});
test("reviews retain originals and must match the step", () => {
  const raw = sample();
  raw.results[0].steps = [{ label: "test", status: "PASS" }];
  const edit = {
    id: "M1",
    variant: "live 1",
    index: 0,
    original: "PASS",
    status: "FAIL",
    reason: "extra evidence",
  };
  assert.equal(score(raw, { reviews: [edit] }).metrics.overall.failed, 1);
  assert.equal(raw.results[0].steps[0].status, "PASS");
  assert.throws(() => score(raw, { reviews: [{ ...edit, original: "REVIEW" }] }));
});
test("accept display rounding but reject stale percentages and swapped category totals", () => {
  const evaluate = (text, fn) => {
    const c = new Case("D1", "example");
    fn(c, text, { Returns: { met: 260, total: 320, pct: 81.25 } });
    return c.steps.every((s) => s.status === "PASS");
  };
  assert.ok(evaluate("| Returns | 260 | 320 | 81.3% |", validateSLA));
  assert.ok(!evaluate("| Returns | 260 | 320 | 80% |", validateSLA));
  assert.ok(evaluate("| Audio | ₹2,500 |\n| Books | ₹1,200 |", verifyRevenue));
  assert.ok(!evaluate("| Audio | ₹1,200 |\n| Books | ₹2,500 |", verifyRevenue));
});

test("report flags a regression against the previous comparable run and escapes untrusted output", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { report } = await import("./report.mjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "report-test-"));
  try {
    const data = {
      ...sample(),
      started: "2026-01-01",
      schema: 1,
      seed: 431,
      model: "first",
      judgeModel: "fixed",
      usage: { model: 0, judge: 0, modelTokens: 0, judgeTokens: 0, missing: 0 },
    };
    const save = (id) => {
      const dir = path.join(tmp, id);
      fs.mkdirSync(dir);
      fs.writeFileSync(
        path.join(dir, "results.json"),
        JSON.stringify({ ...data, id, results: data.results.map((x) => ({ ...x, images: [] })) }),
      );
      report(dir);
      return fs.readFileSync(path.join(dir, "report.html"), "utf8");
    };
    save("2026-01-01");
    data.model = "second";
    data.results[0].status = "FAIL";
    data.results[0].steps.push({ label: "<script>unexpected()</script>", status: "FAIL" });
    const html = save("2026-01-02");
    assert.match(html, /1 changed scenarios/);
    assert.match(html, /was PASS/);
    assert.ok(!html.includes("<script>unexpected()"));
    data.judgeModel = "different";
    assert.match(save("2026-01-03"), /First comparable run/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SQLite evidence review cannot inflate judge acceptance", () => {
  const raw = sample();
  const row = raw.results[0];
  row.status = "FAIL";
  row.steps = [{ status: "FAIL", judge: "FAIL", expected: "Mean time", label: "Orders" }];
  const audit = {
    reviews: [
      {
        id: row.id,
        variant: row.variant,
        index: 0,
        source: "SQLite",
        original: "FAIL",
        status: "PASS",
        reason: "Reference omitted the counts",
      },
    ],
  };
  const { metrics } = score(raw, audit);
  assert.equal(metrics.graded.passed, 0);
  assert.equal(metrics.overall.failed, 0);
});
