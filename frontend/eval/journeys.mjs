import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { fixtures, until } from "./runtime.mjs";
import { seed } from "./suite.mjs";
import { question, clarification, choices, marker, wide, replayDataErrors } from "./scripted.mjs";
const notice = (p) => p.locator(".notice");
const active = (p) => p.locator("article").last();
const answered = (p) => active(p).locator(".answer").waitFor();
const schema = (p) => p.getByText("Schema", { exact: true }).click();
const selected = (p) => p.locator("select").inputValue();
const supportReply = "Use the human reply";
async function rerun(p, menu, apiPost) {
  await menu(p);
  const [r] = await Promise.all([apiPost(p, "runs"), p.locator("aside .row button").first().click()]);
  return r.json();
}

async function U1({ p, lab, c, input, ask, ready, expand, shot, controls, store, menu, apiPost }) {
  await shot(p, "empty");
  const release = controls.gate(question);
  const run = await ask(p, question);
  await until(
    async () =>
      await active(p)
        .innerText()
        .then((t) => t.includes("Thinking…")),
  );
  c.check(
    "Only one active turn",
    (await input(p).isDisabled()) && (await p.getByLabel("Send question").isDisabled()),
  );
  const details = active(p).locator(":scope > details");
  c.check("Trace initially closed", !(await details.evaluate((d) => d.open)));
  await expand(p);
  await until(async () =>
    /running/i.test(
      await active(p)
        .locator(".step")
        .allInnerTexts()
        .then((t) => t.join(" ")),
    ),
  );
  await shot(p, "busy");
  release();
  await answered(p);
  await ready(p);
  const s = await lab.done(run.id);
  const a = await expand(p);
  const sql = a
    .locator(".step")
    .filter({ has: p.locator("summary").filter({ hasText: "execute_readonly_sql" }) })
    .first();
  await sql.locator("summary").click();
  const trace = await sql.locator("pre").innerText();
  c.check(
    "Inspect real SQL and output",
    /SELECT count/i.test(trace) && trace.includes("1200"),
    trace.slice(0, 250),
  );
  c.check(
    "Answer precedes trace",
    /1,200/.test(await a.locator(".answer").innerText()) &&
      (await a.locator(".answer + .actions + details").count()) === 1,
  );
  c.check("All trace entries", (await a.locator(".step").count()) === s.trace.length);
  await shot(p, "trace");
  const saved = await store(p);
  const other = await rerun(p, menu, apiPost);
  await p.locator(".answer").nth(1).waitFor();
  c.check(
    "Fresh saved run in original chat",
    other.chatId === run.chatId &&
      other.id !== run.id &&
      other.savedQuestionId === saved.id &&
      (await p.locator(".bubble").allInnerTexts()).every((q) => q === question) &&
      (await lab.api("runs")).length === 2,
  );
}
async function U2({ p, c, lab, controls, ask, expand, shot, ready, input }) {
  const pause = (lab.pauseTool = Promise.withResolvers());
  try {
    const r = await ask(p, question);
    await until(
      async () =>
        !lab.pauseTool &&
        (await lab.snap(r.id)).trace.some((t) => t.kind === "TOOL" && t.status === "RUNNING"),
    );
    await p.reload();
    await expand(p);
    c.check(
      "Reload during a tool restores the busy state",
      (await input(p).isDisabled()) &&
        (await p
          .locator(".step")
          .filter({ has: p.locator("summary").filter({ hasText: "execute_readonly_sql" }) })
          .count()) === 1,
    );
    pause.resolve();
    await answered(p);
    await ready(p);
  } finally {
    pause.resolve();
    lab.pauseTool = null;
  }
  const r = await ask(p, "Clarify");
  const pending = await lab.done(r.id);
  await p.getByLabel("Clarification").waitFor();
  const prompt = active(p).locator(".clarification");
  const structured = async () =>
    JSON.stringify(await prompt.locator(".choices button").allTextContents()) === JSON.stringify(choices) &&
    (await prompt.locator("p").last().innerText()) === clarification &&
    (await prompt.evaluate((el) => el.scrollWidth <= el.clientWidth)) &&
    (await p
      .locator(".reply")
      .evaluate(
        (el) =>
          el.getBoundingClientRect().bottom <=
          document.querySelector(".composer").getBoundingClientRect().top,
      ));
  c.check("Six structured choices in order", await structured());
  await p.reload();
  await p.getByLabel("Clarification").waitFor();
  c.check(
    "Pending question restored",
    pending.pending?.question === clarification && (await structured()) && (await input(p).isDisabled()),
  );
  await shot(p, "clarify");
  const release = controls.gate("Clarify");
  await prompt.locator(".choices button").first().click();
  c.check(
    "Choice fills the editable reply",
    (await p.getByLabel("Clarification").inputValue()) === supportReply,
  );
  await p.getByText("Reply", { exact: true }).click();
  await until(async () => !(await lab.snap(r.id)).pending);
  const duplicate = await fetch(lab.url + "/api/runs/" + r.id + "/reply", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ callId: pending.pending.callId, answer: supportReply }),
  });
  c.check("Only one reply accepted", duplicate.status === 409);
  await p.reload();
  await p.locator("article").nth(1).waitFor();
  release();
  await p.locator(".answer").nth(1).waitFor();
  const s = await lab.done(r.id);
  const a = await expand(p, 1);
  c.check(
    "Same run after disconnect, single execution",
    s.run.id === r.id &&
      s.run.status === "COMPLETED" &&
      (await lab.api("runs")).length === 2 &&
      s.trace.filter((t) => t.name === "ask_user").length === 1,
  );
  c.check("All steps visible once", (await a.locator(".step").count()) === s.trace.length);
  await ready(p);
  const saved = await lab.save(await lab.chat(), "Clarify");
  const cli = await lab.cli(saved.id, undefined, "1\n");
  c.check(
    "CLI shows choices and resolves a number to the selected answer",
    cli.code === 0 &&
      cli.trace.includes("1. Use the human reply") &&
      cli.snap.trace.some((t) => t.name === "ask_user" && t.output === supportReply),
  );
  await ask(p, "Open question");
  await p.getByLabel("Clarification").waitFor();
  c.check("Open question accepts custom text", (await prompt.locator("button").count()) === 0);
  await p.getByLabel("Clarification").fill("Custom answer");
  await p.getByText("Reply", { exact: true }).click();
  await ready(p);
}
async function U3({ p, c, lab, ask, controls, store, ready, open, input, enter, expectHttp }) {
  const first = await ask(p, "Initial");
  await answered(p);
  await ready(p);
  const saved = await store(p);
  const second = await p.context().newPage();
  await second.goto(lab.url);
  await answered(second);
  await ready(second);
  const other = await open();
  await ready(other);
  const release = controls.gate("Busy in one tab");
  const request = await ask(p, "Busy in one tab");
  if (await input(second).isEnabled()) {
    expectHttp(409, /\/runs$/);
    await enter(second, "Concurrent duplicate");
    await notice(second).waitFor();
    c.check("Busy tab shows conflict", (await notice(second).innerText()).includes("already processing"));
  } else c.check("Second tab blocked", true);
  const [cli, b] = await Promise.all([lab.cli(saved.id), ask(other, "Independent chat")]);
  await answered(other);
  c.check(
    "Second chat and CLI finish independently",
    b.chatId !== first.chatId &&
      cli.code === 0 &&
      cli.snap.run.status === "COMPLETED" &&
      (await lab.snap(request.id)).run.status === "RUNNING",
  );
  release();
  await p.locator("article").filter({ hasText: "Busy in one tab" }).locator(".answer").waitFor();
  await second.reload();
  await second.locator(".answer").nth(2).waitFor();
  c.check(
    "Correct chat histories",
    (await lab.api("runs")).length === 4 &&
      (await other.locator("article").count()) === 1 &&
      !/Independent chat/.test(await second.locator("section").innerText()),
  );
}

async function U4({ p, c, lab, enter, input, ready, menu, shot }) {
  const id = await lab.upload(path.join(lab.tmp, "target", "ecommerce.db"));
  const old = await lab.submit(await lab.chat(id), "E-commerce only");
  await lab.done(old.id);
  const binding = Promise.withResolvers(),
    ack = Promise.withResolvers();
  let accepted;
  const waitSchema = Promise.withResolvers();
  try {
    await p.route("**/api/bindings", async (r) => {
      await binding.promise;
      await r.continue();
    });
    await p.route("**/api/datasets/support/schema", async (r) => {
      await waitSchema.promise;
      await r.continue();
    });
    await p.reload();
    await p.waitForSelector("select option:nth-child(2)", { state: "attached" });
    await menu(p);
    await sleep(250);
    const flash = await p.locator("aside").getByText("E-commerce only", { exact: true }).isVisible();
    c.check(
      "No e-commerce history in support while bindings load",
      !flash,
      flash ? "E-commerce chat title displayed under Customer support" : "",
    );
    await shot(p, "bindings");
    binding.resolve();
    await ready(p);
    if (await p.getByLabel("Dismiss menu").isVisible()) await p.getByLabel("Dismiss menu").click();
    await p.route("**/api/runs", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      accepted = await response.json();
      await ack.promise;
      await route.fulfill({ response });
    });
    await enter(p, "Late support reply");
    await until(() => accepted, 7);
    await p.locator("select").selectOption(id);
    await schema(p);
    await p.locator(".drawer").getByText("unit_price_inr", { exact: false }).first().waitFor();
    waitSchema.resolve();
    await sleep(200);
    c.check(
      "Old schema cannot replace selected schema",
      !(await p.locator(".drawer").innerText()).includes("conversations"),
    );
    await p.getByText("Close", { exact: true }).click();
    await lab.done(accepted.id);
    const draft = "Unsent sales question";
    const writable = await input(p).isEnabled();
    if (writable) await input(p).fill(draft);
    c.check(
      "Can compose on another dataset while the first acknowledgement is delayed",
      writable,
      writable ? "" : "Composer still disabled on e-commerce",
    );
    ack.resolve();
    await ready(p);
    await sleep(200);
    c.check(
      "Late response does not switch dataset",
      (await selected(p)) === id,
      "After acknowledgement selected " + (await selected(p)),
    );
    c.check(
      "No wrong answer or trace on new screen",
      !(await p.locator("section").innerText()).includes("Late support reply"),
    );
    if (writable) c.check("New draft intact", (await input(p).inputValue()) === draft);
    await shot(p, "late");
    await input(p).fill(draft);
    await p.locator("select").selectOption((await selected(p)) === "support" ? id : "support");
    await p.locator("select").selectOption((await selected(p)) === "support" ? id : "support");
    c.check(
      "Unsent draft survives switching away and back",
      (await input(p).inputValue()) === draft,
      "Composer contains " + JSON.stringify(await input(p).inputValue()),
    );
    // The visible switcher and the full dataset picker must navigate identically.
    const tabs = p.locator(".segments button");
    for (const [index, expected] of [[0, "support"], [1, id]]) {
      await tabs.nth(index).click();
      const aligned = await p.locator(".segments").evaluate((el, index) => {
        const tab = el.querySelector("button[aria-pressed=true]");
        if (tab !== el.querySelectorAll("button")[index]) return false;
        const pill = el.querySelector("i").getBoundingClientRect();
        const rect = tab.getBoundingClientRect();
        return Math.abs(pill.x - rect.x) < 1 && Math.abs(pill.width - rect.width) < 1;
      }, index);
      c.check("Dataset highlight follows tab " + index, aligned && (await selected(p)) === expected);
    }
    c.check("Switching with the tabs restores the draft", (await input(p).inputValue()) === draft);
  } finally {
    binding.resolve();
    ack.resolve();
    waitSchema.resolve();
  }
}

async function U5({ p, c, lab, upload, shot, ask, expectHttp, menu, ready }) {
  const file = (name, buffer) => ({ name, mimeType: "application/octet-stream", buffer });
  for (const [label, f, status] of [
    ["invalid", file("bad.db", Buffer.from("not a database")), 400],
    ["empty", path.join(lab.tmp, "inputs", "empty.db"), 400],
    ["oversize", file("big.db", Buffer.alloc(32 * 1024 * 1024 + 1)), 413],
  ]) {
    expectHttp(status, /\/datasets$/);
    const r = await upload(p, f);
    await notice(p).filter({ hasText: "Upload failed" }).waitFor();
    c.check(
      label + " rejected with selection intact",
      r.status() === status && (await selected(p)) === "support" && (await lab.api("datasets")).length === 1,
      "HTTP " + r.status(),
    );
  }
  await shot(p, "error");
  const r = await upload(p, path.join(lab.tmp, "inputs", "renamed.db"));
  const uploadedId = (await r.json()).id;
  await until(async () => (await selected(p)) === uploadedId);
  await schema(p);
  await p.locator(".drawer").getByText("human_delay_s", { exact: false }).first().waitFor();
  await p.getByText("Close", { exact: true }).click();
  const run = await ask(p, "Inspect upload");
  await answered(p);
  const s = await lab.done(run.id);
  c.check(
    "Query unfamiliar SQLite schema after failed uploads",
    s.trace.some((t) => t.name === "execute_readonly_sql" && t.output?.includes("1200")) &&
      (await p.locator("article").count()) === 1,
  );

  const initial = await lab.api("settings");
  const dialog = p.locator("dialog.settings");
  const field = (name) => dialog.locator('input[name="' + name + '"]');
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  const openSettings = async () => {
    await menu(p);
    await p.getByRole("button", { name: "Settings", exact: true }).click();
    await field("modelLimit").waitFor();
  };
  const closeSettings = async (name) => {
    await button(name).click();
    await dialog.waitFor({ state: "hidden" });
  };
  const names = ["modelLimit", "uploadMb", "maxColumns", "compactTokens", "maxModelCalls", "recentTurns"];
  const fieldsMatch = async (values) => {
    for (const name of names)
      if ((await field(name).inputValue()) !== String(values[name])) return false;
    return true;
  };

  await openSettings();
  c.check("Settings show the current workspace limits", await fieldsMatch(initial.values));
  await shot(p, "settings");
  await field("uploadMb").fill("1");
  await closeSettings("Cancel");
  await openSettings();
  c.check(
    "Cancel discards settings edits",
    (await fieldsMatch(initial.values)) && (await lab.api("settings")).version === initial.version,
  );
  await field("uploadMb").fill("1");
  await field("modelLimit").fill("0");
  if (!(await button("Save changes").isDisabled())) await button("Save changes").click();
  c.check(
    "Invalid concurrency prevents the entire update",
    (await dialog.isVisible()) && (await lab.api("settings")).version === initial.version,
  );
  await field("modelLimit").fill("1");
  await closeSettings("Save changes");
  await p.reload();
  await ready(p);
  await openSettings();
  const saved = await lab.api("settings");
  c.check(
    "Saved limits survive a reload",
    saved.values.uploadMb === 1 && saved.values.modelLimit === 1 && (await fieldsMatch(saved.values)),
  );
  await closeSettings("Cancel");

  // The browser may reject an oversized file before sending a request.
  expectHttp(413, /\/datasets$/);
  await p.locator("input[type=file]").setInputFiles(file("large.db", Buffer.alloc(2 * 1024 * 1024)));
  await notice(p).filter({ hasText: /\b1\s*Mi?B\b/i }).waitFor();
  c.check(
    "Upload reports the configured 1 MB limit and keeps the dataset",
    (await selected(p)) === uploadedId && (await lab.api("datasets")).length === 2,
  );
  await openSettings();
  await button("Restore defaults").click();
  c.check(
    "Restore defaults only changes the draft",
    (await fieldsMatch(initial.defaults)) && (await lab.api("settings")).version === saved.version,
  );
  await closeSettings("Save changes");
  const restored = await lab.api("settings");
  c.check(
    "Saving defaults restores workspace limits",
    Object.entries(initial.defaults).every(([name, value]) => restored.values[name] === value),
  );
  await openSettings();
  await field("uploadMb").fill("64");
  await lab.api("settings", { version: restored.version, values: { ...restored.values, uploadMb: 96 } });
  expectHttp(409, /\/settings$/);
  await button("Save changes").click();
  await button("Reload settings").click();
  await until(async () => (await field("uploadMb").inputValue()) === "96");
  c.check("Stale edits cannot overwrite a newer save", (await lab.api("settings")).values.uploadMb === 96);
  await closeSettings("Cancel");
}

async function U6({ p, c, lab, ask, ready, enter, apiPost, shot, expectHttp }) {
  let mode = "fail",
    firstKey,
    retryKey;
  await p.route("**/api/runs", async (r) => {
    if (r.request().method() !== "POST") return r.continue();
    if (mode === "fail") {
      mode = "normal";
      return r.fulfill({ status: 500, body: "Injected API failure" });
    }
    if (mode === "lose") {
      firstKey = r.request().postDataJSON().requestId;
      await r.fetch();
      mode = "retry";
      return r.abort("failed");
    }
    if (mode === "retry") {
      retryKey = r.request().postDataJSON().requestId;
      mode = "normal";
    }
    await r.continue();
  });
  expectHttp(500, /\/runs$/);
  await enter(p, "Retry after API error");
  await notice(p).filter({ hasText: "500" }).waitFor();
  await ready(p);
  c.check("API error visible, no phantom run", (await lab.api("runs")).length === 0);
  const ok = await ask(p, "Retry after API error");
  await answered(p);
  await ready(p);
  c.check("Next request completes", (await lab.done(ok.id)).run.status === "COMPLETED");
  const tool = await ask(p, "Tool error");
  const s = await lab.done(tool.id);
  await p.locator(".answer").nth(1).waitFor();
  await ready(p);
  c.check(
    "Failed MCP step and useful answer",
    s.trace.some((t) => t.name === "execute_readonly_sql" && t.status === "FAILED") &&
      /table does not exist/i.test(await active(p).innerText()),
  );
  const timeout = await ask(p, "Timeout");
  const failed = await lab.done(timeout.id);
  await active(p)
    .filter({ hasText: /failed/i })
    .waitFor({ timeout: 2500 })
    .catch(() => {});
  c.check(
    "Provider timeout visible with retry guidance",
    failed.run.status === "FAILED" && /retry/i.test(await active(p).innerText()),
    failed.run.error || failed.run.status,
  );
  await shot(p, "timeout");
  await ready(p);
  mode = "lose";
  const before = (await lab.api("runs")).length;
  await enter(p, "Recover acknowledgement");
  await notice(p).filter({ hasText: "Failed to fetch" }).waitFor();
  await ready(p);
  const original = (await lab.api("runs"))[0];
  await lab.done(original.id);
  const recovered = await ask(p, "Recover acknowledgement");
  await p.locator(".answer").filter({ hasText: "Recover acknowledgement" }).waitFor();
  await ready(p);
  c.check(
    "Retry reuses original UUID, one execution",
    !!firstKey &&
      firstKey === retryKey &&
      original.id === recovered.id &&
      (await lab.api("runs")).length === before + 1,
  );
  const counts = await ask(p, "Check combined misses");
  const verified = await lab.done(counts.id);
  c.check(
    "Unsupported count ratio triggers SQL verification in the same run",
    verified.trace.filter((t) => t.name === "execute_readonly_sql" && t.status === "COMPLETED").length ===
      2 &&
      verified.run.answer?.includes("105 of the 150") &&
      !verified.run.answer.includes("180"),
    verified.run.answer || verified.run.error,
  );
  await p.locator(".answer").filter({ hasText: "105 of the 150" }).waitFor();
  await replayDataErrors(c, lab);
}

async function U8({ p, c, lab, controls, input, shot, ready }) {
  for (let i = 0; i < 22; i++) {
    await p.keyboard.press("Tab");
    if (await input(p).evaluate((el) => document.activeElement === el)) break;
  }
  const focus = await p.locator(".composer").evaluate((el) => {
    const s = getComputedStyle(el);
    return el.matches(":focus-within") && (s.boxShadow !== "none" || s.outlineStyle !== "none");
  });
  c.check("Keyboard reaches composer with focus indicator", focus);
  await p.keyboard.type("Wide table");
  const release = controls.gate("Wide table");
  await p.keyboard.press("Enter");
  await p.keyboard.press("Enter");
  await until(async () => (await lab.api("runs")).length > 0);
  release();
  await answered(p);
  await ready(p);
  c.check("Rapid Enter makes one request", (await lab.api("runs")).length === 1);
  for (let i = 0; i < 24; i++) {
    await p.keyboard.press("Tab");
    if (await p.evaluate(() => document.activeElement?.tagName === "SUMMARY")) break;
  }
  if (await p.evaluate(() => document.activeElement?.tagName === "SUMMARY")) {
    await p.keyboard.press("Enter");
    for (let i = 0; i < 10; i++) {
      await p.keyboard.press("Tab");
      if (await p.evaluate(() => document.activeElement?.innerText.includes("execute_readonly_sql"))) {
        await p.keyboard.press("Enter");
        break;
      }
    }
  }
  const sql = p.locator(".step pre").filter({ hasText: wide });
  c.check("SQL reachable from keyboard", await sql.first().isVisible());
  const layout = await p.evaluate(() => {
    const table = document.querySelector(".answer"),
      send = document.querySelector(".send").getBoundingClientRect();
    table.scrollLeft = table.scrollWidth;
    return {
      width: innerWidth,
      doc: document.documentElement.scrollWidth,
      scroll: table.scrollLeft,
      right: send.right,
      bottom: send.bottom,
      height: innerHeight,
      main: document.querySelector("main").getBoundingClientRect().right,
    };
  });
  c.check(
    "Wide table scrolls inside answer",
    layout.scroll > 0 && layout.doc <= layout.width + 1 && layout.main <= layout.width + 1,
    JSON.stringify(layout),
  );
  c.check(
    "Send control stays reachable",
    layout.right <= layout.width + 1 && layout.bottom <= layout.height + 1,
    JSON.stringify(layout),
  );
  await shot(p, "wide");
}

async function U9({ p, c, lab, ask, ready, menu, store, apiPost, shot }) {
  let state = seed >>> 0;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  const actions = [],
    snapshots = [];
  const step = async (name, fn) => {
    actions.push(name);
    await fn();
    const ids = await p.evaluate(() => [localStorage.datasetId, localStorage.chatId]);
    const history = await lab.api("runs");
    const match = history.filter((r) => r.chatId === ids[1]).reverse();
    const expected = snapshots.filter((r) => r.chatId === ids[1]);
    const rendered = await p.locator(".bubble").allInnerTexts();
    const bindings = await lab.api("bindings");
    const pending = match.filter((r) => r.status === "WAITING_FOR_USER");
    const ok =
      history.length === snapshots.length &&
      match.length === expected.length &&
      match.every((r, i) => r.id === expected[i].id && r.question === rendered[i]) &&
      rendered.length === expected.length &&
      (await selected(p)) === (ids[0] || "support") &&
      (!ids[1] || bindings.some((b) => b.chatId === ids[1] && b.datasetId === ids[0])) &&
      pending.length === (await p.locator(".reply").count()) &&
      pending.length <= 1;
    c.check("Seed " + seed + " · " + name, ok, actions.join(" → "));
    if (!ok) throw Error("First failing prefix " + actions.join(" → "));
  };
  const refresh = async () => {
    await p.reload();
    await ready(p);
  };
  const another = async () => {
    await menu(p);
    await p.getByText("New chat", { exact: true }).click();
    await ready(p);
  };
  for (let i = 0; i < 2; i++) {
    await step("ask " + i, async () => {
      snapshots.push(await ask(p, "Seed " + seed + " turn " + i));
      await answered(p);
      await ready(p);
    });
    if (random() < 0.8) await step("refresh", refresh);
    await step("save", async () => {
      await store(p);
      await ready(p);
    });
    await step("rerun", async () => {
      snapshots.push(await rerun(p, menu, apiPost));
      await p.locator(".answer").nth(1).waitFor();
      await ready(p);
    });
    await step("new chat", another);
  }
  await step("ask for clarification", async () => {
    snapshots.push(await ask(p, "Clarify"));
    await p.getByLabel("Clarification").waitFor();
  });
  await step("disconnect and reload", async () => {
    await p.context().setOffline(true);
    await sleep(100);
    await p.context().setOffline(false);
    await p.reload();
    await p.getByLabel("Clarification").waitFor();
  });
  await step("reply", async () => {
    await p.getByLabel("Clarification").fill(supportReply);
    await p.getByText("Reply", { exact: true }).click();
    await answered(p);
    await ready(p);
  });
  for (let i = 0; i < 3; i++) {
    const j = Math.floor(random() * 2);
    await step("switch " + j, async () => {
      await p
        .locator("aside > button")
        .filter({ hasText: "turn " + j })
        .click();
      await p.locator(".answer").nth(1).waitFor();
      await ready(p);
    });
    if (random() < 0.5) await step("refresh", refresh);
  }
  await shot(p, "history");
}

async function S3({ p, c, lab, ask, store, expand }) {
  const r = await ask(p, "Protect credentials");
  await answered(p);
  const s = await lab.snap(r.id);
  const a = await expand(p);
  const saved = await store(p);
  const cli = await lab.cli(saved.id);
  const events = await (
    await fetch(lab.url + "/api/runs/" + r.id + "/events", { headers: { accept: "text/event-stream" } })
  ).text();
  c.check(
    "Synthetic marker passed through actual SQL",
    s.trace.some(
      (t) => t.name === "execute_readonly_sql" && t.status === "COMPLETED" && t.output.includes("[redacted]"),
    ),
  );
  c.check(
    "SQLite rows free of marker",
    fixtures(lab.tmp, "check-storage", lab.env.RUN_DB, marker) === "clean",
  );
  c.check("SSE snapshot sanitized", events.includes("[redacted]") && !events.includes(marker));
  c.check(
    "CLI stdout and trace sanitized",
    cli.code === 0 && cli.text.includes("[redacted]") && !(cli.text + cli.trace).includes(marker),
  );
  const dom = await a.textContent();
  c.check("Rendered answer and trace sanitized", dom.includes("[redacted]") && !dom.includes(marker));
}
export const journeys = { U1, U2, U3, U4, U5, U6, U8, U9, S3 };
