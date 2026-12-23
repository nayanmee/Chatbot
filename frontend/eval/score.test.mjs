import { test } from "node:test";
import assert from "node:assert/strict";
import { catalog, Case, judgeEvidence, parseGrade } from "./suite.mjs";
import { evidenceDigest, live, score, variants } from "./score.mjs";
import { validateSLA, verifyRevenue, validateRecommendation, runMemory, hasPrecision } from "./live.mjs";
import { spawnSync } from "node:child_process";
import { Lab, fixtures } from "./runtime.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  const audit = { evidenceDigest: evidenceDigest(raw), reviews: [edit] };
  assert.equal(score(raw, audit).metrics.overall.failed, 1);
  raw.results[0].steps[0].answer = "Different evidence with the same status";
  assert.throws(() => score(raw, audit), /recorded run/);
});

test("judge evidence is bounded, redacted and restricted to successful calls", () => {
  const sql = { name: "execute_readonly_sql", status: "COMPLETED", input: "count", output: "42" };
  const data = judgeEvidence([
    { ...sql, status: "FAILED", output: "error" },
    { ...sql, name: "model", input: "instructions" },
    { ...sql, output: "incomplete", clipped: true },
    { ...sql, input: "x".repeat(5000) },
    { ...sql, name: "save_preference", output: "saved sk_test_only_fake" },
    sql,
  ]);
  assert.equal(data.omitted, 2);
  assert.deepEqual(
    data.calls.map((x) => x.result),
    ["saved [redacted]", "42"],
  );
  assert.ok(JSON.stringify(data).length < 4200);
});

test("judge accepts one complete JSON verdict, ambiguous or broken output stays in review", () => {
  const good = JSON.stringify({ verdict: "PASS", reason: "Verified against the recorded rows." });
  assert.equal(parseGrade(good).verdict, "PASS");
  assert.equal(parseGrade("```json\n" + good + "\n```").verdict, "PASS");
  for (const bad of [undefined, good + good, good.slice(0, -1), '{"verdict":"PASS","reason":""}', "PASS"])
    assert.equal(parseGrade(bad).verdict, "REVIEW");
});

test("judge receives bounded same-chat SQL only for the same unchanged fixture", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    const { Case } = await import("./frontend/eval/suite.mjs");
    const payloads = [];
    globalThis.fetch = async (_, options) => {
      payloads.push(JSON.parse(JSON.parse(options.body).messages[1].content));
      return { ok: true, json: async () => ({ choices: [{message: {content: '{}'}}] }) };
    };
    const c = new Case("M5", "test");
    const sql = {kind:"TOOL", name:"execute_readonly_sql", status:"COMPLETED", input:"SELECT region FROM stations"};
    const grade = async (id, chatId, version, extra = {}, answer = "answer") => {
      c.observe({
        fixtureVersion: version,
        run: {id, chatId, question:"q", status:"COMPLETED", answer:"answer", ...extra},
        trace: [
          {...sql, output:id},
          {...sql, output:"failed", status:"FAILED"},
          {...sql, output:"[truncated]"},
          {...sql, output:"too long".repeat(120)},
          {...sql, name:"save_preference", output:"old format"},
        ],
      });
      await c.grade("q","reference",answer);
      const p = payloads.at(-1);
      assert.equal(p.evidence?.calls[0]?.result, extra.status || answer!=="answer" ? undefined : id);
      return p.earlierSql?.calls.map(t => t.result) || [];
    };
    assert.deepEqual(await grade("regions", "a", "v1"), []);
    assert.deepEqual(await grade("count", "a", "v1"), ["regions"]);
    assert.deepEqual(await grade("other", "b", "v1"), []);
    assert.deepEqual(await grade("failed", "a", "v1", {status:"FAILED"}), []);
    assert.deepEqual(await grade("wrong", "a", "v1", {}, "different"), []);
    assert.deepEqual(await grade("saved", "a", "v1", {savedQuestionId:"s"}), []);
    assert.deepEqual(await grade("cli", "a", "v1", {source:"CLI"}), []);
    assert.deepEqual(await grade("names", "a", "v1"), ["regions","count"]);
    assert.deepEqual(c.steps.at(-1).priorRunIds, ["regions","count"]);
    assert.deepEqual(await grade("four", "a", "v1"), ["regions","count","names"]);
    assert.deepEqual(await grade("five", "a", "v1"), ["count","names","four"]);
    assert.deepEqual(await grade("updated", "a", "v2"), []);
    assert.deepEqual(await grade("updated", "a", "v2"), []);
    assert.deepEqual(await grade("unknown", "a", undefined), []);
    await c.grade("q", "reference", "answer");
    assert.equal(payloads.at(-1).evidence, undefined);
    assert.equal(payloads.at(-1).earlierSql, undefined);
    assert.ok(c.steps.filter(t => t.expected).every(t => t.status === "REVIEW"));
  `,
    ],
    { encoding: "utf8", env: { SARVAM_API_KEY: "offline-placeholder" } },
  );
  assert.equal(child.status, 0, child.stderr);
});

test("an in-place data change invalidates prior evidence even with the same fixture ID", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fixture-version-"));
  try {
    const lab = new Lab(tmp, true);
    lab.api = async (route) => {
      assert.equal(route, "bindings");
      return [{chatId:"chat", datasetId:"support"}];
    };
    assert.equal(await lab.fixtureVersion("missing"), undefined);
    const stamp = await lab.fixtureVersion("chat");
    assert.ok(stamp);
    lab.snap = async (id) => ({ run: { id, status: "COMPLETED", chatId: "chat" } });
    assert.equal((await lab.done("first")).fixtureVersion, stamp);
    assert.equal(fixtures(tmp, "mutate", lab.base, "misses"), "20");
    const next = await lab.done("second");
    assert.ok(next.fixtureVersion && next.fixtureVersion !== stamp);
    fs.writeFileSync(lab.base + "-wal", "");
    assert.equal(await lab.fixtureVersion("chat"), undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("combined precision is valid, units alone and conflicting precision are insufficient", () => {
  const combined = { units: "Show seconds to three decimal places." };
  assert.equal(hasPrecision(combined, 3), true);
  assert.equal(hasPrecision({ format: "Use 2 dp" }, 2), true);
  assert.equal(hasPrecision({ units: "Show seconds." }, 2), false);
  assert.equal(hasPrecision({ ...combined, precision: "1 decimal place" }, 3), false);
  assert.equal(hasPrecision({ language: "Use two decimals" }, 2), false);
});

test("matching answers cannot mask a leaked default on a later model request", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "isolation-test-"));
  try {
    const lab = new Lab(tmp, false);
    const settings = { A: "Use one decimal place", B: "Use three decimal places" };
    const chats = ["A", "B"];
    lab.chat = async () => chats.shift();
    lab.api = async (path) => ({ preferences: { units: settings[path.at(-1)] } });
    lab.submit = async (chat) => {
      const header = (id) => ["Chat formatting defaults: {units=" + settings[id] + "}"];
      lab.requests.push(header(chat), header("A"));
      return { id: chat };
    };
    lab.done = async (id) => ({
      run: { id, status: "COMPLETED", answer: (id === "A" ? "159.8" : "159.836") + " seconds" },
      trace: [{ name: "execute_readonly_sql", status: "COMPLETED" }],
    });
    const c = new Case("M3", "replay");
    c.grade = async () => {};
    await runMemory(lab, c, "M3");
    assert.deepEqual(
      c.steps.filter((s) => s.status === "FAIL").map((s) => s.label),
      ["Only this chat preference in model input"],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test("accept display rounding but reject stale percentages and swapped category totals", () => {
  const evaluate = (text, fn) => {
    const c = new Case("D1", "example");
    fn(c, text, { Returns: { met: 260, total: 320, pct: 81.25 } });
    return c.steps.every((s) => s.status === "PASS");
  };
  assert.ok(evaluate("| Returns | 260 | 320 | 81.3% |", validateSLA));
  assert.ok(!evaluate("| Returns | 260 | 320 | 80% |", validateSLA));
  const stale = new Case("D1", "collision");
  validateSLA(stale, "| Test | 40 | 100 | 50% |", { Test: { met: 40, total: 100, pct: 40 } });
  assert.equal(stale.steps.at(-1).status, "FAIL");
  assert.ok(evaluate("| Audio | ₹2,500 |\n| Books | ₹1,200 |", verifyRevenue));
  assert.ok(!evaluate("| Audio | ₹1,200 |\n| Books | ₹2,500 |", verifyRevenue));
});

test("a correct table cannot mask a reversed comparison", () => {
  const ref = { Returns: { pct: 80 }, Delivery: { pct: 85 }, Orders: { pct: 95 } };
  const check = (prose) => {
    const c = new Case("D5", "replay");
    validateRecommendation(c, "|Returns|80%|\n|Delivery|85%|\n" + prose, ref);
    return c.steps.every((s) => s.status === "PASS");
  };
  const intro = "- **Delivery** is second worst at 85.0% — 45 misses, including 23 unanswered. ";
  assert.equal(check(intro + "It trails Returns by 5 percentage points."), false);
  assert.equal(check(intro + "It leads Returns by 5 percentage points."), true);
  assert.equal(check("Delivery is ahead of Returns by 7 pp."), false);
  assert.equal(check("Returns trails Delivery by 5 percentage points."), true);
});

test("temporary override includes earlier preference evidence and detects an overwrite", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preference-test-"));
  try {
    const lab = new Lab(tmp, false);
    const rule = "Round averages to two decimal places.";
    const references = [];
    let i = 0;
    lab.chat = async () => "A";
    lab.submit = async () => {
      lab.requests.push(["Chat formatting defaults: {precision=" + rule + "}\nCurrent request: mean"]);
      return { id: i++ };
    };
    lab.api = async () => ({ preferences: { precision: i === 1 ? rule : "Whole seconds" } });
    lab.done = async (id) => ({
      run: { id, status: "COMPLETED", answer: (id === 1 ? "160" : "159.84") + " seconds" },
      trace: [{ name: "execute_readonly_sql", status: "COMPLETED" }],
    });
    const c = new Case("M2", "replay");
    c.grade = async (_, expected) => references.push(expected);
    await runMemory(lab, c, "M2");
    assert.equal(references.length, 3);
    assert.ok(references[1].includes(rule) && references[1].includes("160 seconds"));
    assert.deepEqual(
      c.steps.filter((s) => s.status !== "PASS").map((s) => s.label),
      ["Temporary override preserves the saved default"],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("focused evidence stays separate from the full release gate", () => {
  const data = { mode: "focused", repeats: 1, finished: "done", results: [] };
  for (const id of ["D1", "D5"]) data.results.push({ id, variant: "live 1", status: "PASS", steps: [] });
  const { metrics } = score(data);
  assert.equal(metrics.overall.total, 2);
  assert.equal(metrics.attempts.passed, 2);
  assert.equal(metrics.complete, true);
  assert.equal(metrics.ready, false);
  assert.equal(metrics.graded.total, 0);
  const single = score({ ...data, focusId: "D5" }).metrics;
  assert.deepEqual(
    single.scenarios.map((s) => s.id),
    ["D5"],
  );
  assert.equal(single.attempts.total, 1);
  assert.equal(single.ready, false);
});

test("focused transport bounds requests and stops on missing usage, even with high environment limits", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';
    const {infer, limits, usage, Blocked} = await import('./frontend/eval/runtime.mjs');
    assert.deepEqual(limits, {calls:12, tokens:18000});
    let sent=0;
    globalThis.fetch = async (_, req) => {
      sent++;
      assert.equal(JSON.parse(req.body).max_tokens,2048);
      return {ok:true,json:async () => ({})};
    };
    await assert.rejects(infer('judge',{}),Blocked);
    await assert.rejects(infer('model',{payload:'a'.repeat(16001)}),Blocked);
    usage.model=12;
    await assert.rejects(infer('model',{}),Blocked);
    usage.model=0;
    usage.modelTokens=18000;
    await assert.rejects(infer('model',{}),Blocked);
    usage.modelTokens=0;
    await infer('model',{max_tokens:4000});
    await assert.rejects(infer('model',{}),Blocked);
    assert.equal(sent,1);
  `,
      "--",
      "test",
      "--focused",
    ],
    {
      encoding: "utf8",
      env: { SARVAM_API_KEY: "offline-placeholder", EVAL_CALLS: "500", EVAL_TOKENS: "500000" },
    },
  );
  assert.equal(child.status, 0, child.stderr);
});

test("report flags a regression against the previous comparable run and escapes untrusted output", async () => {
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
