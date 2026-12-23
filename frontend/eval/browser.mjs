import path from "node:path";
import { chromium } from "playwright";
import { canPay, clean, until, fixtures, Blocked } from "./runtime.mjs";
import { repeats } from "./suite.mjs";
import { sla, facts, validateSLA, verifyRevenue } from "./live.mjs";
import { script, controlledTool, recovery, isolation } from "./scripted.mjs";
import { journeys } from "./journeys.mjs";

const desktop = { width: 1280, height: 850 };
const mobile = { width: 390, height: 844 };
const apiPost = (page, route) =>
  page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/" + route,
  );
const input = (page) => page.locator("textarea");
async function enter(page, q) {
  await input(page).fill(q);
  await input(page).press("Enter");
}
async function ask(page, q) {
  const [response] = await Promise.all([apiPost(page, "runs"), enter(page, q)]);
  if (!response.ok()) throw Error("Submit HTTP " + response.status());
  return response.json();
}
async function store(page) {
  const [response] = await Promise.all([
    apiPost(page, "questions"),
    page.getByText("Save question", { exact: true }).last().click(),
  ]);
  await page.getByText("Question saved", { exact: true }).waitFor();
  return response.json();
}
async function menu(page) {
  if (
    (await page.getByLabel("Menu", { exact: true }).isVisible()) &&
    !(await page.locator("aside").isVisible())
  )
    await page.getByLabel("Menu", { exact: true }).click();
}
async function openSaved(page, text) {
  await menu(page);
  await page.locator("aside .row").getByTitle(text, { exact: true }).click();
  await page.locator(".saved-view").waitFor();
}
async function upload(page, file) {
  const [r] = await Promise.all([
    apiPost(page, "datasets"),
    page.locator("input[type=file]").setInputFiles(file),
  ]);
  if (r.ok()) await page.locator(".notice").filter({ hasText: "Connected" }).waitFor();
  return r;
}
async function ready(p) {
  await p.waitForFunction(
    () => document.querySelector("textarea:enabled") && document.querySelector("select option"),
  );
}
async function expand(p, index = 0) {
  return expandArticle(p.locator("article").nth(index));
}
async function expandArticle(a) {
  const details = a.locator(":scope > details");
  if (!(await details.evaluate((d) => d.open))) await details.locator("summary").first().click();
  await a.locator(".step").first().waitFor();
  return a;
}
async function uiCase(suite, browser, lab, c, fn, viewport, controls) {
  const contexts = [],
    errors = [];
  let current;
  const expected = [];
  const expectHttp = (code, url) => expected.push({ code, url });
  const watch = (p) => {
    p.setDefaultTimeout(6500);
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (e) => {
      if (e.type() === "error" && !e.text().startsWith("Failed to load resource")) errors.push(e.text());
    });
    p.on("response", (r) => {
      const route = new URL(r.url()).pathname;
      if (r.status() < 400 || route === "/favicon.ico") return;
      const i = expected.findIndex((x) => x.code === r.status() && x.url.test(route));
      if (i !== -1) expected.splice(i, 1);
      else errors.push("HTTP " + r.status() + " " + route);
    });
  };
  const open = async (storageState, setup) => {
    const ctx = await browser.newContext({
      viewport,
      storageState,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
    });
    contexts.push(ctx);
    ctx.on("page", watch);
    const p = (current = await ctx.newPage());
    if (setup) await setup(p);
    await p.goto(lab.url);
    return p;
  };
  const shot = async (p, label) => {
    const file = [c.id, c.variant.replaceAll(" ", "-"), label].join("-") + ".jpg";
    await p.screenshot({
      path: path.join(suite.dir, file),
      quality: 78,
      animations: "disabled",
      timeout: 5000,
    });
    c.images.push(file);
  };
  try {
    const p = await open();
    await ready(p);
    await fn({
      p,
      lab,
      c,
      open,
      shot,
      ask,
      store,
      apiPost,
      enter,
      input,
      expand,
      menu,
      openSaved,
      upload,
      ready,
      controls,
      expectHttp,
    });
  } catch (e) {
    if (current && !current.isClosed() && c.id !== "S3") await shot(current, "failure").catch(() => {});
    throw lab.fault || e;
  } finally {
    controls?.release();
    for (const ctx of contexts) await ctx.close();
    c.check(
      "No unexpected browser or HTTP errors",
      errors.length === 0,
      clean(errors.join("\n")).slice(0, 600),
    );
  }
}

async function liveAsk(p, lab, c, q, ask) {
  const run = await ask(p, q);
  const s = await lab.done(run.id);
  if (lab.fault) throw lab.fault;
  c.observe(s);
  if (!s.run.answer) throw Error(s.pending?.question || s.run.error || "No completed answer");
  c.check(
    "SQL executed via MCP",
    s.trace.some((t) => t.name === "execute_readonly_sql" && t.status === "COMPLETED"),
  );
  const a = p.locator("article .answer").last();
  await a.waitFor({ timeout: 12000 });
  const rendered = await a.innerText();
  c.check("Markdown table rendered", (await a.locator("table").count()) > 0, rendered.slice(0, 400));
  return { s, rendered };
}
async function commerce({ p, c, lab, shot, ask, upload }) {
  const r = await upload(p, path.join(lab.tmp, "target", "ecommerce.db"));
  c.check("Valid e-commerce upload", r.ok());
  const dataset = (await r.json()).id;
  await p.getByText("Schema", { exact: true }).click();
  await p.locator(".drawer").getByText("unit_price_inr", { exact: false }).first().waitFor();
  await shot(p, "schema");
  await p.getByText("Close", { exact: true }).click();
  const q =
    "For each product category show total revenue in INR from paid purchases only, using units times unit price. Ignore cancellations.";
  const { s, rendered } = await liveAsk(p, lab, c, q, ask);
  verifyRevenue(c, s.run.answer);
  c.check(
    "Both paid totals visible in the browser",
    /Audio.*2500/i.test(rendered.replaceAll(",", "")) && /Books.*1200/i.test(rendered.replaceAll(",", "")),
  );
  await shot(p, "paid");
  await c.grade(
    q,
    "Comparison table with INR units. Audio 2,500 and Books 1,200. Exclude 7,500 cancelled.",
    s.run.answer,
  );
  await p.reload();
  await p.locator(".answer").waitFor();
  c.check(
    "Upload and rendered answer survive reload",
    (await p.locator(".answer").innerText()) === rendered &&
      (await p.locator("select").inputValue()) === dataset,
  );
}

async function demo({ p, lab, c, shot, ask, expand, open, store }) {
  const ref = () => JSON.parse(fixtures(lab.tmp, "reference", lab.base));
  const { s, rendered } = await liveAsk(p, lab, c, sla, ask);
  validateSLA(c, s.run.answer, ref());
  await c.grade(sla, "Comparison table with units, met and total. " + facts(ref()), s.run.answer);
  await expand(p);
  await shot(p, "before");
  const q = await store(p);
  const storage = await p.context().storageState();
  await p.context().close();
  c.check(
    "Add 20 misses, once",
    fixtures(lab.tmp, "mutate", lab.base, "misses") === "20" &&
      fixtures(lab.tmp, "mutate", lab.base, "misses") === "0",
  );
  const cli = await lab.cli(q.id);
  if (lab.fault) throw lab.fault;
  c.observe(cli.snap);
  c.check(
    "CLI printed persisted answer",
    cli.code === 0 && cli.text === cli.snap.run.answer?.trim() && !!cli.text,
  );
  validateSLA(c, cli.text, ref());
  await c.grade(sla, "After batch, require a table with units. " + facts(ref()), cli.text);
  const requests = lab.requests.length;
  const retry = await lab.cli(q.id, cli.key);
  c.check(
    "Same UUID, no new inference",
    retry.id === cli.id && retry.text === cli.text && requests === lab.requests.length,
  );
  const inspect = async (page, after) => {
    await ready(page);
    await page.locator("article .answer").first().waitFor();
    c.check(
      after + " · CLI rerun stays out of the source chat",
      (await page.locator("article").count()) === 1 &&
        (await page.locator("article .answer").first().innerText()) === rendered,
    );
    await openSaved(page, sla);
    const original = page.locator(".original-run"),
      rerun = page.locator(".saved-run");
    await original.locator(".answer").waitFor();
    await rerun.locator(".answer").waitFor();
    const captions = await Promise.all(
      [original, rerun].map((row) => row.locator(".byline small").innerText()),
    );
    const stamps = await page.evaluate(
      (values) => values.map((d) => new Date(d).toLocaleString()),
      [s.run.createdAt, cli.snap.run.createdAt],
    );
    c.check(
      after + " · two timestamped sources",
      captions.length === 2 &&
        captions[0].startsWith("Web") &&
        captions[1].startsWith("CLI") &&
        stamps.every((v, i) => captions[i].includes(v)),
      captions.join("\n"),
    );
    c.check(
      after + " · 80% before and 75% after",
      (await original.locator(".answer").innerText()) === rendered &&
        /Returns.*75/.test(await rerun.locator(".answer").innerText()) &&
        /Returns.*80/.test(rendered),
    );
    for (const [i, snapshot] of [s, cli.snap].entries()) {
      const a = await expandArticle(i === 0 ? original : rerun);
      c.check(
        after + " · complete trace " + (i + 1),
        (await a.locator(".step").count()) === snapshot.trace.length && snapshot.trace.length > 0,
      );
    }
  };
  const reopened = await open(storage);
  await inspect(reopened, "Browser reopened");
  await reopened.context().close();
  await lab.restart();
  const restarted = await open(storage);
  await inspect(restarted, "Backend restarted");
  await restarted.locator(".saved-run .answer").scrollIntoViewIfNeeded();
  await shot(restarted, "after");
  c.check("Exactly two persisted runs", (await lab.api("runs")).length === 2);
}
export async function browserCases(suite, withLab, skip, stage) {
  const planned = [];
  if (canPay) {
    planned.push(["D3", "live 1", commerce]);
    for (let n = 1; n <= repeats; n++) planned.push(["U7", "live " + n, demo]);
  }
  for (const [id, fn] of Object.entries(journeys)) {
    planned.push([id, "desktop", fn]);
    if (["U1", "U2", "U4", "U5", "U8"].includes(id)) planned.push([id, "mobile", fn]);
  }
  for (const [id, fn] of [
    ["R8", recovery],
    ["S4", isolation],
  ]) {
    if (!skip(id, "process"))
      await stage(id, () =>
        withLab(id, false, (lab) =>
          suite.run(id, "process", async (c) => {
            const controls = script(lab);
            try {
              await fn(c, lab, controls);
            } finally {
              controls.release();
            }
          }),
        ),
      );
  }
  const browser = await chromium.launch({ headless: true, channel: process.env.EVAL_BROWSER || "chrome" });
  try {
    for (const [id, v, fn] of planned) {
      if (skip(id, v)) continue;
      const live = v.startsWith("live");
      await stage(id + " " + v, () =>
        withLab(id + v, live, async (lab) => {
          const controls = live ? null : script(lab);
          const stop = id === "U2" ? await controlledTool(lab) : null;
          try {
            await suite.run(id, v, (c) =>
              uiCase(suite, browser, lab, c, fn, v === "mobile" ? mobile : desktop, controls),
            );
          } finally {
            stop?.();
          }
        }),
      );
    }
  } finally {
    await browser.close();
  }
}
