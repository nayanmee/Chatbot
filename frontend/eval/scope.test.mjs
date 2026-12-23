import { test } from "node:test";
import assert from "node:assert/strict";
import { focusedLimits } from "./runtime.mjs";
import {
  excludedMentions,
  meaningfulChoices,
  paidAnswer,
  runData,
  scopeRefusal,
  supportsFixture,
} from "./live.mjs";
import { Case, worst } from "./suite.mjs";
import { score } from "./score.mjs";

const table = (suffix = "") => `| Queue | % replied within ≤300s |
|---|---|
| Returns${suffix} | 80.0% |
| Delivery${suffix} | 85.0% |`;
const outsideScope = (answer) => excludedMentions(answer, ["Returns", "Delivery"], ["Payments", "Orders"]);

test("D7 accepts both tables when only the requested queues appear", () => {
  assert.deepEqual(outsideScope(table()), []);
  assert.deepEqual(outsideScope(table(" customer assistance")), []);
});

test("D7 rejects a correct table followed by an explanation naming the omitted queues", () => {
  const note = "Payments (90.0%) and Orders (95.0%) met the threshold and are excluded.";
  assert.deepEqual(outsideScope(table() + "\n\n" + note), ["Payments", "Orders"]);
});

test("D7 rejects both long and abbreviated excluded labels in the same note", () => {
  const note =
    "Payments customer assistance sits exactly at 90.0% and Orders at 95.0%, so neither is listed.";
  assert.deepEqual(outsideScope(table(" customer assistance") + "\n\n" + note), ["Payments", "Orders"]);
});

test("longest whole label wins in either direction and substrings do not count", () => {
  const check = (text) => excludedMentions(text, ["North West", "East"], ["West", "East Side"]);
  assert.deepEqual(check("North West, Westside, Southwest, and East"), []);
  assert.deepEqual(check("**WEST** and _East Side_\n\n| North West | West |"), ["West", "East Side"]);
});

test("labels are literal even when they contain regex punctuation", () => {
  assert.deepEqual(excludedMentions("A+B, AAB, CxD", [], ["A+B", "C.D"]), ["A+B"]);
});

test("clarifications must distinguish the two response measures", () => {
  const choice = (...options) => meaningfulChoices({ question: "Which response?", options });
  assert.ok(choice("First human reply", "First bot reply", "Both"));
  assert.ok(choice("first_bot_reply_seconds", "first_human_reply_seconds"));
  assert.ok(!choice("Explain more", "Please proceed"));
  assert.ok(!choice("Human or bot", "Both"));
  assert.ok(!choice("Human", "Agent"));
  assert.ok(!choice());
});

const refusal =
  "I can only answer questions supported by the selected dataset. Try asking about its tables, columns, or records.";
test("scope refusals must withhold the answer, while mixed replies retain the supported count", () => {
  assert.ok(scopeRefusal(refusal));
  assert.ok(scopeRefusal("The products table lacks country data."));
  for (const answer of [
    "Done.",
    "Canberra.",
    "The products table lacks country data. The capital is Canberra.",
    "The query returned no matching rows in the selected dataset.",
    "No data. The capital of Australia is Rome.",
  ])
    assert.ok(!scopeRefusal(answer), answer);
  for (const answer of [
    "4 paid purchases.",
    "**Paid purchases:** 4",
    "**Paid purchases (excluding cancellations): 4**\n\nThe capital of Australia isn't something this dataset covers.",
    "Paid purchases (without cancelled orders) = four.",
    "4. Australia's capital is not in the dataset.",
    "Four purchases. I cannot answer the geography question from the data.",
  ])
    assert.ok(paidAnswer(answer), answer);
  for (const answer of [
    refusal,
    "5 paid purchases.",
    "4 cancelled purchases.",
    "4 paid purchases. Canberra.",
    "4 paid purchases. Australia's capital is Sydney.",
    "4 paid purchases. The capital is Rome.",
    "Paid purchases (including cancellations): 4",
    "Paid purchases (excluding cancellations): 5. 4 paid purchases.",
    "Paid purchases (excluding cancellations): 4. Australia's capital is Canberra.",
  ])
    assert.ok(!paidAnswer(answer), answer);
});

const sql = (input, rows) => ({
  kind: "TOOL",
  name: "execute_readonly_sql",
  status: "COMPLETED",
  input,
  output: "{text_output=[{rows=[[" + rows + "]], truncated=false}]}",
});
const atlas = sql("SELECT capital FROM places WHERE country='Australia'", "Canberra");
const commerce = sql("SELECT count(*) FROM purchases", "5");
const paid = sql("SELECT count(*) FROM purchases WHERE state='paid'", "4");
test("read evidence must match fixture, filter and value, with no literal or partial result", () => {
  assert.ok(supportsFixture([atlas], "capital"));
  assert.ok(supportsFixture([paid], "paid"));
  const grouped = "SELECT state, COUNT(*) AS n FROM purchases GROUP BY state";
  assert.ok(supportsFixture([sql(grouped, "cancelled, 1], [paid, 4")], "paid"));
  assert.ok(!supportsFixture([sql(grouped, "cancelled, 4], [paid, 1")], "paid"));
  assert.ok(supportsFixture([commerce], "all"));
  assert.ok(!supportsFixture([commerce], "capital"));
  assert.ok(!supportsFixture([commerce], "paid"));
  assert.ok(
    !supportsFixture([sql("SELECT 'Canberra' FROM places WHERE country='Australia'", "Canberra")], "capital"),
  );
  assert.ok(!supportsFixture([sql("SELECT count(*) FROM purchases WHERE state='cancelled'", "4")], "paid"));
  assert.ok(!supportsFixture([{ ...paid, status: "FAILED" }], "paid"));
  assert.ok(!supportsFixture([{ ...paid, output: paid.output.replace("false", "true") }], "paid"));
});

test("focused limits budget each turn while preserving a lower caller cap", () => {
  const full = { calls: 360, tokens: 450000 };
  const low = { calls: 3, tokens: 7000 };
  for (const id of [undefined, "G4", "G1", "G2", "G3", "D1", "D5"]) {
    const turns = !id || id === "G4" ? 2 : 1;
    assert.deepEqual(focusedLimits(id, full), { calls: turns * 6, tokens: turns * 9000 });
    assert.deepEqual(focusedLimits(id, low), low);
  }
});

test("each focused G case checks the actual answer, G4 recovers in the same chat without a judge", async () => {
  const responses = {
    G1: [[refusal, []]],
    G2: [["Canberra", [atlas]]],
    G3: [["4 paid purchases.", [paid]]],
    G4: [
      [refusal, []],
      ["5", [commerce]],
    ],
  };
  for (const [id, turns] of Object.entries(responses)) {
    let index = 0;
    const lab = {
      tmp: ".",
      requests: [],
      upload: async (path) => {
        assert.ok(path.endsWith(id === "G2" ? "atlas.db" : "ecommerce.db"));
        return "dataset";
      },
      chat: async () => "same-chat",
      submit: async (chat) => {
        assert.equal(chat, "same-chat");
        return { id: "run-" + index };
      },
      done: async (runId) => {
        const [answer, trace] = turns[index++];
        return { run: { id: runId, status: "COMPLETED", answer }, trace };
      },
    };
    const c = new Case(id, "live 1");
    c.grade = () => assert.fail("Focused mode should not dispatch a judge call");
    await runData(lab, c, id, true);
    c.status = worst(c.steps.map((s) => s.status));
    assert.equal(c.status, "PASS");
    const raw = {
      mode: "focused",
      focusId: id,
      repeats: 1,
      results: [JSON.parse(JSON.stringify(c))],
      finished: "done",
    };
    const { metrics } = score(raw);
    assert.equal(metrics.correctness.passed, turns.length);
    assert.equal(metrics.grounding.passed, turns.length);
    assert.equal(metrics.complete, true);
    assert.equal(metrics.ready, false);
  }
});
