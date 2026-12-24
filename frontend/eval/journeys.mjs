import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { fixtures, until } from "./runtime.mjs";
import { seed } from "./suite.mjs";
import { question, ticketCount, clarification, choices, marker, wide, replayDataErrors } from "./scripted.mjs";
const notice = (p) => p.locator(".notice");
const active = (p) => p.locator("article").last();
const answered = (p) => active(p).locator(".answer").waitFor();
const schema = (p) => p.getByText("Schema", { exact: true }).click();
const selected = (p) => p.locator("select").inputValue();
const supportReply = "Use the human reply";
const meter = (p) => p.getByRole("button", { name: /^Context usage/ });
const usage = (p) => p.locator(".context-popover");

async function checkUsage(p, c, label, prompt, { limit = 1048576, shot } = {}) {
  const button = meter(p);
  const expected = prompt.toLocaleString("en-US") + " / " + limit.toLocaleString("en-US");
  await button.click();
  await usage(p).filter({ hasText: expected }).waitFor();
  const percent = ((100 * prompt) / limit).toFixed(2) + "%";
  c.check(
    label,
    (await button.innerText()).includes(percent) &&
      (await usage(p).evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
      })),
    await usage(p).innerText(),
  );
  if (shot) await shot(p, "context");
  await button.click();
  await usage(p).waitFor({ state: "hidden" });
}

async function clickRun(p, menu, text) {
  await menu(p);
  await p.locator("aside .row").filter({ hasText: text }).getByLabel("Run saved question").click();
}

async function U1({ p, lab, c, input, ask, ready, expand, shot, controls, store, menu, apiPost, openSaved }) {
  await shot(p, "empty");
  await meter(p).click();
  c.check("Empty chat explains the meter", /ask a question/i.test(await usage(p).innerText()));
  await p.keyboard.press("Escape");
  await usage(p).waitFor({ state: "hidden" });
  const before = "Earlier context";
  const after = "Later turn in the original chat";
  await ask(p, before);
  await answered(p);
  await ready(p);
  await meter(p).click();
  c.check("Missing token counts stay unavailable", /no token count/i.test(await usage(p).innerText()));
  await meter(p).click();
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
  await expand(p, 1);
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
  const a = await expand(p, 1);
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
  c.check(
    "Each model step stores its own input count",
    isDeepStrictEqual(s.trace.filter((t) => t.kind === "MODEL").map((t) => t.promptTokens), [4096, 8192]),
  );
  await shot(p, "trace");
  const saved = await store(p);
  await ask(p, after);
  await p.locator(".answer").nth(2).waitFor();
  await ready(p);
  await openSaved(p, question);
  const original = p.locator(".original-run .answer");
  const results = p.locator(".saved-run .answer");
  await original.waitFor();
  c.check(
    "Opening a saved question shows only its source answer without executing",
    saved.runId === run.id &&
      (await original.innerText()).includes("1,200") &&
      (await p.locator("article").count()) === 1 &&
      !(await input(p).count()) &&
      !(await meter(p).count()) &&
      (await lab.api("runs")).length === 3,
  );

  fixtures(lab.tmp, "mutate", lab.base, "misses");
  const resume = controls.gate(question);
  const runAgain = p.getByRole("button", { name: "Run again", exact: true });
  const [response] = await Promise.all([apiPost(p, "runs"), runAgain.click()]);
  const rerun = await response.json();
  await p.locator(".saved-run .thinking").waitFor();
  c.check("Run again is disabled while active", await runAgain.isDisabled());
  await clickRun(p, menu, question);
  await p.locator(".saved-run .thinking").waitFor();
  resume();
  await results.first().waitFor();
  c.check(
    "Repeated click joins one active execution and the original answer stays intact",
    response.request().postDataJSON().coalesce === true &&
      rerun.savedQuestionId === saved.id &&
      rerun.id !== run.id &&
      (await lab.api("runs")).filter((r) => r.savedQuestionId === saved.id).length === 1 &&
      (await original.innerText()).includes("1,200") &&
      (await results.first().innerText()).includes("1,220"),
  );
  fixtures(lab.tmp, "mutate", lab.base, "hits");
  await runAgain.click();
  await results.nth(1).waitFor();
  await p.reload();
  await results.nth(1).waitFor();
  const counts = (await results.allInnerTexts()).map((t) => t.match(/1,\d+/)?.[0]);
  c.check(
    "Completed reruns survive reload, newest first, without creating chats",
    isDeepStrictEqual(counts, ["1,240", "1,220"]) &&
      (await lab.api("bindings")).length === 1 &&
      !(await p.locator(".composer").count()),
    counts.join(" · "),
  );
  await shot(p, "saved");

  const [created] = await Promise.all([
    apiPost(p, "runs/" + rerun.id + "/branch"),
    p.locator(".saved-run").filter({ hasText: "1,220" }).getByText("Continue in new chat").click(),
  ]);
  const branch = await created.json();
  await ready(p);
  await p.locator(".answer").nth(1).waitFor();
  c.check(
    "Continue copies earlier turns and the selected answer only",
    branch.chatId !== run.chatId &&
      branch.datasetId === "support" &&
      isDeepStrictEqual(await p.locator(".bubble").allInnerTexts(), [before, question]) &&
      (await active(p).locator(".answer").innerText()).includes("1,220"),
  );
  const follow = await ask(p, "How many are there now?");
  await p.locator(".answer").nth(2).waitFor();
  const fresh = await lab.done(follow.id);
  const context = fresh.trace.find((t) => t.kind === "MODEL").input;
  c.check(
    "Follow-up uses the selected result in an independent chat",
    follow.chatId === branch.chatId &&
      context.includes(before) &&
      context.includes("1,220") &&
      !context.includes(after) &&
      !context.includes("1,240") &&
      !context.includes("1,200"),
  );
  c.check(
    "Branch follow-up queries the current data and renders the new count",
    fresh.run.status === "COMPLETED" &&
      fresh.trace.some((t) =>
        t.name === "execute_readonly_sql" && t.status === "COMPLETED" && t.output?.includes("[[1240]]"),
      ) &&
      fresh.run.answer.includes("1,240 conversations") &&
      (await active(p).locator(".answer").innerText()).includes("1,240 conversations"),
    fresh.run.answer || fresh.run.error,
  );
  await openSaved(p, question);
  await p.getByText("Back to chat", { exact: true }).click();
  await ready(p);
  await p.locator(".answer").nth(2).waitFor();
  c.check(
    "Original chat retains its later turn, with no reruns or branch follow-up",
    isDeepStrictEqual(await p.locator(".bubble").allInnerTexts(), [before, question, after]) &&
      (await p.locator(".answer").nth(1).innerText()).includes("1,200"),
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
    await checkUsage(p, c, "First prompt reaches the meter while the tool is running", 4096);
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
    await checkUsage(p, c, "Latest prompt replaces the first count without summing calls", 8192, { shot });
    // Refresh only the catalog limit. The persisted prompt count stays the same.
    const model = await lab.api("model");
    const limit = 131072;
    await p.route("**/api/model", (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ ...model, contextLength: limit }) }),
    );
    await p.reload();
    await ready(p);
    await checkUsage(p, c, "Reload restores prompt usage and applies the updated model limit", 8192, { limit });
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
  const closed = await lab.cli(saved.id);
  c.check(
    "CLI input ended with a pending clarification and a resumable request",
    closed.code === 2 && !closed.text &&
      closed.snap.run.status === "WAITING_FOR_USER" &&
      closed.trace.includes("Clarification pending") &&
      closed.trace.includes("./run-question " + saved.id + " " + closed.key),
  );
  let cli;
  const watcher = await lab.cli(saved.id, closed.key, async (trace) => {
    await until(() => trace().includes("Enter an option number"));
    cli = await lab.cli(saved.id, closed.key, "  \n1\n");
  });
  c.check(
    "CLI receives another client's answer while its own stdin stays open",
    watcher.code === 0 && watcher.id === closed.id && !!watcher.text && watcher.text === cli.text,
  );
  c.check(
    "Same CLI UUID resumes once, rejects blank input and accepts an option number",
    cli.code === 0 &&
      cli.id === closed.id &&
      cli.snap.run.status === "COMPLETED" &&
      cli.text === cli.snap.run.answer &&
      cli.trace.includes("Enter a nonblank answer") &&
      cli.trace.includes("1. Use the human reply") &&
      cli.snap.trace.filter((t) => t.name === "ask_user").length === 1 &&
      cli.snap.trace.some((t) => t.name === "ask_user" && t.output === supportReply),
  );
  const open = await ask(p, "Open question");
  await p.getByLabel("Clarification").waitFor();
  c.check("Open question accepts custom text", (await prompt.locator("button").count()) === 0);
  await p.getByLabel("Clarification").fill("Custom answer");
  await p.getByText("Reply", { exact: true }).click();
  await ready(p);
  const resumed = await lab.done(open.id);
  const context = lab.requests.at(-1).at(-1);
  c.check(
    "SQL restrictions reach the model and schema survives clarification without another discovery call",
    resumed.run.status === "COMPLETED" &&
      resumed.trace.filter((t) => t.name === "describe_table").length === 1 &&
      context.includes("Custom answer") &&
      context.includes("Table conversations:") &&
      context.includes("first_human_reply_seconds INTEGER"),
  );
}
async function U3({ p, c, lab, ask, controls, store, ready, open, input, enter, expectHttp, openSaved }) {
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
  await second.locator(".answer").nth(1).waitFor();
  c.check(
    "CLI execution stays out of the original interactive chat",
    (await lab.api("runs")).length === 4 &&
      (await other.locator("article").count()) === 1 &&
      isDeepStrictEqual(await second.locator(".bubble").allInnerTexts(), ["Initial", "Busy in one tab"]),
  );
  await openSaved(second, "Initial");
  await second.locator(".saved-run .answer").waitFor();
  c.check(
    "Saved history shows the original web answer and the CLI execution",
    (await second.locator(".original-run .byline small").innerText()).startsWith("Web") &&
      (await second.locator(".saved-run .byline small").innerText()).startsWith("CLI") &&
      (await second.locator(".saved-run .answer").innerText()) === cli.text,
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

async function updateUpload({ p, c, lab, store, openSaved, apiPost, shot, open }, file, dataset, original) {
  const q = await store(p);
  await openSaved(p, ticketCount);
  const choice = p.locator("dialog.upload-choice");
  const choose = (name) => choice.getByRole("button", { name, exact: true }).click();
  const selectFile = async (page) => page.locator("input[type=file]").setInputFiles(file);
  const before = await lab.api("datasets");
  await selectFile(p);
  await choose("Cancel");
  await choice.waitFor({ state: "hidden" });
  c.check(
    "Cancelling an identical upload keeps the original database and saved view",
    isDeepStrictEqual(before, await lab.api("datasets")) &&
      (await p.locator(".original-run .answer").innerText()).includes("1,200 tickets"),
  );

  c.check("Append 20 tickets to the upload source", fixtures(lab.tmp, "mutate", file, "tickets") === "20");
  await selectFile(p);
  await choice.waitFor();
  await shot(p, "update");
  const [update] = await Promise.all([
    apiPost(p, "datasets/" + dataset.id + "/update"),
    choose("Update existing database"),
  ]);
  const replaced = await update.json();
  await notice(p).filter({ hasText: "Updated" }).waitFor();
  c.check(
    "Update changes the revision, keeps the dataset and does not run any question",
    update.ok() && replaced.id === dataset.id && replaced.revision !== dataset.revision &&
      (await selected(p)) === dataset.id && (await lab.api("datasets")).length === before.length &&
      (await lab.api("runs")).length === 1,
  );
  await notice(p).click();
  await schema(p);
  await p.locator(".drawer").getByText(/batch_label/).waitFor();
  await p.getByText("Close", { exact: true }).click();
  const [response] = await Promise.all([
    apiPost(p, "runs"),
    p.getByRole("button", { name: "Run again", exact: true }).click(),
  ]);
  const updated = await lab.done((await response.json()).id);
  c.observe(original);
  c.observe(updated);
  c.check(
    "Refreshed schema and a new execution against 1,220 tickets in the same chat",
    q.runId === original.run.id && updated.run.id !== q.runId &&
      updated.run.savedQuestionId === q.id && updated.run.chatId === q.chatId &&
      updated.trace.some((t) => t.name === "execute_readonly_sql" && t.status === "COMPLETED" && t.output?.includes("1220")),
  );
  await p.locator(".saved-run .answer").waitFor();
  const storage = await p.context().storageState();
  await p.context().close();
  await lab.restart();
  const reopened = await open(storage);
  c.check(
    "Original 1,200 and updated 1,220 answers and traces survive restart",
    (await reopened.locator(".original-run .answer").innerText()).includes("1,200 tickets") &&
      (await reopened.locator(".saved-run .answer").innerText()).includes("1,220 tickets") &&
      isDeepStrictEqual(original, await lab.snap(q.runId)) &&
      isDeepStrictEqual(updated, await lab.snap(updated.run.id)) &&
      (await lab.api("bindings")).some((b) => b.chatId === q.chatId && b.datasetId === dataset.id),
  );
  await shot(reopened, "updated-history");
  const cli = await lab.cli(q.id);
  c.check(
    "CLI uses the updated file for the same saved ID after restart",
    cli.code === 0 && cli.snap.run.savedQuestionId === q.id && cli.text.includes("1,220 tickets"),
  );
  await selectFile(reopened);
  const [added] = await Promise.all([
    apiPost(reopened, "datasets"),
    reopened.getByRole("button", { name: "Add as separate database", exact: true }).click(),
  ]);
  const copy = await added.json();
  await until(async () => (await selected(reopened)) === copy.id);
  c.check(
    "Separate upload gets its own empty workspace",
    copy.id !== dataset.id && (await lab.api("datasets")).length === before.length + 1 &&
      !(await reopened.locator("article, aside .row").count()),
  );
  await selectFile(reopened);
  const picker = reopened.getByLabel("Database to update");
  await picker.waitFor();
  const confirm = reopened.getByRole("button", { name: "Update existing database", exact: true });
  c.check(
    "A matching name alone never selects between existing copies",
    (await confirm.isDisabled()) && (await picker.inputValue()) === "" &&
      (await picker.locator("option").allTextContents()).includes("renamed.db (2)"),
  );
  await picker.selectOption(copy.id);
  await reopened.locator("dialog.upload-choice").getByText("Cancel", { exact: true }).click();

  await reopened.locator("textarea").fill("Draft for the second copy");
  await schema(reopened);
  const [chooser] = await Promise.all([
    reopened.waitForEvent("filechooser"),
    reopened.getByRole("button", { name: "Update data", exact: true }).click(),
  ]);
  await chooser.setFiles(path.join(lab.tmp, "inputs", "boundary.db"));
  const [onlyCopy] = await Promise.all([apiPost(reopened, "datasets/" + copy.id + "/update"), confirm.click()]);
  await notice(reopened).filter({ hasText: "Updated renamed.db (2)" }).waitFor();
  c.check(
    "Schema update with a different filename keeps the draft and only changes the selected copy",
    onlyCopy.ok() && (await onlyCopy.json()).name === "renamed.db" &&
      (await reopened.locator("textarea").inputValue()) === "Draft for the second copy" &&
      (await lab.api("datasets/" + copy.id + "/schema")).some((col) => col.tableName === "chats") &&
      (await lab.api("datasets/" + dataset.id + "/schema")).some((col) => col.name === "batch_label"),
  );
}

async function verifyKeySettings({ open, c, expectHttp, menu, ready, input, shot }) {
  // Isolate the synthetic credential flow from the real provider and the rest of U5.
  const accepted = "sk_synthetic_browser_accepted_12345678";
  const rejected = "sk_synthetic_browser_rejected_12345678";
  let status = { configured: false, source: "none", revision: "initial", hasEnvironment: false };
  let attempts = 0;
  const p = await open(undefined, (page) =>
    page.route("**/api/settings/api-key", async (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        attempts++;
        const body = request.postDataJSON();
        c.check("Key verification uses the current revision", body.revision === status.revision);
        if (body.apiKey !== accepted)
          return route.fulfill({ status: 400, json: { error: "Invalid API key. Check the key and retry." } });
        status = { ...status, configured: true, source: "saved", revision: "verified" };
      } else if (request.method() === "DELETE") {
        c.check("Removal uses the saved revision", request.headers()["if-match"] === status.revision);
        status = { ...status, configured: false, source: "none", revision: "removed" };
      } else if (request.method() !== "GET") return route.fulfill({ status: 405 });
      return route.fulfill({ json: status });
    }),
  );
  const add = p.getByRole("button", { name: "Add API key", exact: true });
  const section = p.locator(".api-key-settings");
  const field = section.locator("#provider-api-key");
  const action = (name) => section.getByRole("button", { name, exact: true });
  const verify = action("Verify and save");
  const remove = action("Remove saved key");
  const close = () => p.getByRole("button", { name: "Close settings" }).click();
  const blocked = async () =>
    (await input(p).isDisabled()) && (await p.getByRole("button", { name: "Send question" }).isDisabled());
  const masked = async () =>
    (await field.getAttribute("type")) === "password" && (await field.inputValue()) === "" &&
    /^•+$/.test(await field.getAttribute("placeholder"));
  const privateKey = () => p.evaluate((values) => {
    const exposed = JSON.stringify([localStorage, sessionStorage, document.cookie, document.body.innerText]);
    return values.every((value) => !exposed.includes(value));
  }, [accepted, rejected]);
  const reject = async () => {
    expectHttp(400, /\/settings\/api-key$/);
    await field.fill(rejected);
    await verify.click();
    await section.getByRole("alert").waitFor();
  };

  await add.waitFor();
  c.check("Chat is blocked until a key is configured", await blocked());
  await add.click();
  await reject();
  c.check("Invalid key stays masked with an inline error and no saved key",
    attempts === 1 && (await field.getAttribute("type")) === "password" && !(await remove.count()));
  await field.fill(accepted);
  await field.press("Enter");
  await remove.waitFor();
  c.check("Enter verifies and saves once, then clears the password field", attempts === 2 && (await masked()));
  c.check("Key material stays out of browser storage and visible page text", await privateKey());
  await shot(p, "key-saved");
  await close();
  await ready(p);
  await p.reload();
  await ready(p);
  await menu(p);
  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await remove.waitFor();
  c.check("Reload shows a mask without populating the saved value", await masked());
  await reject();
  c.check("Rejected replacement leaves the previous key active",
    attempts === 3 && (await remove.isVisible()) && (await input(p).isEnabled()) && (await privateKey()));
  await remove.click();
  await action("Keep key").click();
  c.check("Cancelling removal keeps the configured key", status.configured && (await remove.isVisible()));
  await remove.click();
  await action("Confirm removal").click();
  await p.locator("textarea:disabled").waitFor();
  await close();
  await add.waitFor();
  c.check("Confirmed removal restores the setup prompt", !status.configured && (await blocked()));
  await p.reload();
  await add.waitFor();
  c.check("Removed key stays unconfigured on reload", await blocked());
}

async function U5(ctx) {
  const { p, c, lab, upload, shot, ask, expectHttp, menu, ready } = ctx;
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
  const source = path.join(lab.tmp, "inputs", "renamed.db");
  const dataset = await (await upload(p, source)).json();
  const uploadedId = dataset.id;
  await until(async () => (await selected(p)) === uploadedId);
  await schema(p);
  await p.locator(".drawer").getByText("human_delay_s", { exact: false }).first().waitFor();
  await p.getByText("Close", { exact: true }).click();
  const run = await ask(p, ticketCount);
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
  const slider = dialog.getByRole("slider", { name: "Adjust summary threshold" });
  const threshold = field("compactTokens");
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
  const names = [
    "modelLimit",
    "maxModelCalls",
    "sqlTimeoutSeconds",
    "uploadMb",
    "maxColumns",
    "compactTokens",
    "recentTurns",
  ];
  const fieldsMatch = async (values) => {
    for (const name of names)
      if ((await field(name).inputValue()) !== String(values[name])) return false;
    return (await slider.inputValue()) === String(values.compactTokens);
  };

  await openSettings();
  c.check("Settings show the current workspace limits", await fieldsMatch(initial.values));
  await shot(p, "settings");
  await field("uploadMb").fill("1");
  await field("sqlTimeoutSeconds").fill("1");
  const { min, max } = initial.bounds.compactTokens;
  await slider.press("Home");
  c.check("Summary slider starts at the server minimum", (await threshold.inputValue()) === String(min));
  await slider.press("End");
  c.check("Summary slider stops at the server maximum", (await threshold.inputValue()) === String(max));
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
  const timeout = field("sqlTimeoutSeconds");
  for (const value of ["0", "1.5", "61"]) {
    await timeout.fill(value);
    c.check(
      "Invalid SQL timeout blocks saving (" + value + " seconds)",
      (await timeout.getAttribute("aria-invalid")) === "true" && (await button("Save changes").isDisabled()),
    );
  }
  await timeout.fill("1");
  c.check("A one-second SQL timeout is valid", await button("Save changes").isEnabled());
  await timeout.fill("60");
  await threshold.fill(String(max + 1));
  c.check("Out-of-range summary threshold blocks saving", await button("Save changes").isDisabled());
  await threshold.fill("12345");
  c.check("Precise token entry updates the slider", (await slider.inputValue()) === "12345");
  await slider.press("ArrowRight");
  c.check("Keyboard slider updates the precise threshold", (await threshold.inputValue()) === "12346");
  await slider.scrollIntoViewIfNeeded();
  await shot(p, "summary-slider");
  await closeSettings("Save changes");
  await p.reload();
  await ready(p);
  await openSettings();
  const saved = await lab.api("settings");
  c.check(
    "Saved limits survive a reload",
    saved.values.uploadMb === 1 &&
      saved.values.modelLimit === 1 &&
      saved.values.sqlTimeoutSeconds === 60 &&
      saved.values.compactTokens === 12346 &&
      (await fieldsMatch(saved.values)),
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
  await updateUpload(ctx, source, dataset, s);
  await verifyKeySettings(ctx);
}

async function U6({ p, c, lab, ask, ready, enter, apiPost, shot, expectHttp, openSaved }) {
  let mode = "fail",
    firstKey,
    droppedKey,
    retryKey;
  await p.route("**/api/runs", async (r) => {
    if (r.request().method() !== "POST") return r.continue();
    if (mode === "fail") {
      mode = "normal";
      return r.fulfill({ status: 500, body: "Injected API failure" });
    }
    if (mode === "drop") {
      droppedKey = r.request().postDataJSON().requestId;
      mode = "normal";
      return r.abort("failed");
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
  await active(p).locator(".answer").filter({ hasText: "1,200 conversations" }).waitFor();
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
  await ready(p);
  const { version, values } = await lab.api("settings");
  const limit = await lab.api("settings", { version, values: { ...values, maxModelCalls: 2 } });
  const calls = lab.requests.length;
  const malformed = await ask(p, "Which player has the most points?");
  const { run, trace } = await lab.done(malformed.id);
  await lab.api("settings", { version: limit.version, values });
  const tools = trace.filter((t) => t.kind === "TOOL");
  c.check(
    "Final tool markup fails within the call budget and never executes as SQL",
    run.status === "FAILED" &&
      !run.answer &&
      !!run.error &&
      lab.requests.length === calls + 2 &&
      tools.length === 1 &&
      tools[0].name === "list_tables" &&
      tools[0].status === "COMPLETED",
  );
  for (const state of ["live", "reloaded"]) {
    if (state === "reloaded") await p.reload();
    const turn = active(p).filter({ hasText: malformed.question });
    await turn.locator(".byline").getByText(/failed/i).waitFor();
    const visible = await turn.innerText();
    c.check(
      "Clear failure without tool markup or save action · " + state,
      visible.includes(run.error) &&
        !/DSML|SELECT score/.test(visible) &&
        !(await turn.locator(".answer").count()) &&
        !(await turn.getByRole("button", { name: "Save question" }).count()),
    );
  }
  await replayDataErrors(c, lab);

  const saved = await lab.save(ok.chatId, question);
  await p.reload();
  await openSaved(p, question);
  const again = p.getByRole("button", { name: "Run again", exact: true });
  const results = p.locator(".saved-run .answer");
  mode = "drop"; // No server admission. A retry must keep this UUID.
  await again.click();
  await notice(p).waitFor();
  mode = "lose"; // The server accepts the retry, but the response is lost.
  await again.click();
  await results.filter({ hasText: "1,200" }).waitFor();
  await notice(p).waitFor({ state: "hidden" });
  const history = async () => (await lab.api("runs")).filter((r) => r.savedQuestionId === saved.id);
  const prior = await history();
  c.check(
    "Saved retry retains its UUID until history confirms acceptance",
    !!droppedKey && droppedKey === firstKey && prior.length === 1 &&
      prior[0].requestId === firstKey && prior[0].status === "COMPLETED",
  );
  fixtures(lab.tmp, "mutate", lab.base, "misses");
  const [response] = await Promise.all([apiPost(p, "runs"), again.click()]);
  const next = await response.json();
  await lab.done(next.id);
  c.check(
    "One deliberate rerun after recovery gets a new UUID and the changed data",
    response.status() === 202 && retryKey !== firstKey && next.requestId === retryKey &&
      next.id !== prior[0].id && (await history()).length === 2,
  );
  await results.filter({ hasText: "1,220" }).waitFor();
  c.check("Both saved results remain visible", (await results.count()) === 2);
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
    const visible = (r) => r.chatId === ids[1] && !r.savedQuestionId;
    const match = history.filter(visible).reverse();
    const expected = snapshots.filter(visible);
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
      const text = snapshots.at(-1).question;
      const [res] = await Promise.all([apiPost(p, "runs"), clickRun(p, menu, text)]);
      snapshots.push(await res.json());
      await p.locator(".saved-run .answer").waitFor();
      await p.getByText("Back to chat", { exact: true }).click();
      await answered(p);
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
      await answered(p);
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
