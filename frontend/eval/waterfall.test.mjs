// Run after the frontend build with node frontend/eval/waterfall.test.mjs.
// All requests are fulfilled locally, including the production JS and CSS.
import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";

const origin = "https://strand.test";
const run = {
  id: "sample",
  chatId: "support-chat",
  question: "How many support conversations are there?",
  answer: "There are **1,200 conversations** in the support dataset.",
  status: "COMPLETED",
  source: "WEB",
  createdAt: "2026-12-23T12:30:00Z",
};
const start = Date.parse(run.createdAt);
const input = "SELECT COUNT(*) FROM tickets";
const error = "No such table: tickets";
const model = "deepseekv4.1-flash-1214";
const trace = [
  ["WAIT", "model permit", 0, 3],
  ["MODEL", model, 3, 1400],
  ["TOOL", "execute_readonly_sql", 1400, 1800, input, error, "FAILED"],
  ["TOOL", "describe_table", 1500, 2000, "conversations", "id, queue"],
  ["MODEL", model, 2000, 2800],
  ["TOOL", "execute_readonly_sql", 2800, 3000, "SELECT COUNT(*) FROM conversations", "1200"],
  ["MODEL", model, 3000, 4000, "", run.answer],
].map(([kind, name, from, to, input = "", output = "", status = "COMPLETED"], seq) => ({
  seq,
  kind,
  name,
  status,
  input,
  output,
  started: start + from,
  ended: start + to,
}));
const api = {
  "/api/datasets": [{ id: "support", name: "Customer support" }],
  "/api/datasets/support/schema": [],
  "/api/bindings": [{ chatId: run.chatId, datasetId: "support" }],
  "/api/questions": [],
  "/api/runs": [run],
  "/api/runs/sample/snapshot": { run, trace },
};

async function check(browser, label, viewport) {
  const mobile = label === "mobile";
  const context = await browser.newContext({
    viewport,
    hasTouch: mobile,
    isMobile: mobile,
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== "GET") return route.abort();
    if (api[url.pathname]) return route.fulfill({ json: api[url.pathname] });
    if (url.pathname === "/") return route.fulfill({ path: "frontend/dist/index.html" });
    if (url.pathname.startsWith("/assets/")) return route.fulfill({ path: "frontend/dist" + url.pathname });
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript((id) => {
    localStorage.chatId = id;
    // Check the exact clipboard payload without overwriting the user's clipboard.
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
      },
    });
  }, run.chatId);
  await page.goto(origin);
  const details = page.locator("article > details.execution-trace");
  const toggle = details.locator(":scope > summary");
  const activate = async (element) => {
    if (!mobile) return element.press("Enter");
    // Keep the target clear of the sticky composer and header.
    await element.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await element.tap();
  };
  assert.equal(await details.evaluate((d) => d.open), false);
  await activate(toggle);
  if (!mobile) {
    await page.keyboard.press("Tab");
    assert.ok(
      await details.evaluate((d) => d.contains(document.activeElement)),
      "Tab enters the trace immediately after Enter",
    );
  }
  await details.locator(".step").last().waitFor();
  const failed = details.locator(".step").nth(2);
  await activate(failed.locator("summary"));
  await failed.locator("pre").waitFor();
  assert.ok(
    await failed.locator("summary").evaluate((el) => el.offsetHeight < 80),
    "Expanding a step keeps its label readable",
  );
  const bars = await details.locator(".trace-track > .trace-bar").evaluateAll((nodes) =>
    nodes.map((el) => {
      const track = el.parentElement.getBoundingClientRect();
      const bar = el.getBoundingClientRect();
      return { left: track.left, width: track.width, x: bar.left - track.left, w: bar.width };
    }),
  );
  assert.equal(bars.length, trace.length);
  bars.forEach(({ left, width, x, w }, i) => {
    assert.equal(left, bars[0].left);
    assert.equal(width, bars[0].width);
    assert.ok(w > 0 && x >= -1 && x + w <= width + 1, "Visible marker inside the timeline");
    assert.ok(Math.abs(x - (width * (trace[i].started - start)) / 4000) < 1, "Shared time origin");
  });
  assert.ok(bars[2].x + bars[2].w > bars[3].x, "Concurrent calls overlap");
  assert.ok(
    await details.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && document.querySelector("main").scrollWidth <= innerWidth,
    ),
    "No horizontal overflow",
  );
  if (process.env.TRACE_PREVIEW_DIR) {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.activeElement.blur());
    if (mobile)
      await details.evaluate((el) => {
        el.closest("main").scrollTop +=
          el.getBoundingClientRect().top -
          document.querySelector("header").getBoundingClientRect().bottom -
          8;
      });
    await page.screenshot({
      path: path.join(process.env.TRACE_PREVIEW_DIR, label + ".png"),
      animations: "disabled",
    });
  }
  for (const [name, value] of [
    ["Copy input", input],
    ["Copy error", error],
  ]) {
    const button = failed.getByRole("button", { name, exact: true });
    await activate(button);
    await page.waitForFunction((text) => window.copied === text, value);
  }
  await activate(failed.locator("summary"));
  assert.equal(await failed.evaluate((d) => d.open), false);
  const filter = details.getByRole("button", { name: "Failed only" });
  await activate(filter);
  await details.locator(".step").nth(1).waitFor({ state: "detached" });
  assert.equal(await details.locator(".step").count(), 1);
  assert.equal(await details.locator(".step").getAttribute("data-status"), "FAILED");
  await activate(filter);
  await details
    .locator(".step")
    .nth(trace.length - 1)
    .waitFor();
  await activate(toggle);
  assert.equal(await details.evaluate((d) => d.open), false);
  await context.close();
  console.log("PASS", label, viewport);
}

const browser = await chromium.launch({ channel: process.env.EVAL_BROWSER || "chrome" });
try {
  await check(browser, "desktop", { width: 1440, height: 1100 });
  await check(browser, "mobile", { width: 390, height: 844 });
} finally {
  await browser.close();
}
