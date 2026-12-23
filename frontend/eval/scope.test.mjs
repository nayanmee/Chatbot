import { test } from "node:test";
import assert from "node:assert/strict";
import { excludedMentions } from "./live.mjs";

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
  const note = "Payments customer assistance sits exactly at 90.0% and Orders at 95.0%, so neither is listed.";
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
