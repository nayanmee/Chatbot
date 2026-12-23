import path from "node:path";
import { fixtures, Blocked } from "./runtime.mjs";
import { repeats } from "./suite.mjs";

export const sla =
  "For each queue, what percentage of chats received a first human response within five minutes? Include met and total counts. Count unanswered chats as misses.";
export const recommendation =
  "Which two queues should we prioritize to improve first human reply within five minutes? Rank the worst percentages, including unanswered as misses. Explain why.";
const mean = "What was the average first human response time in Orders, excluding unanswered chats?";
const ambiguous = "Average response time per queue?";
const clarify = "First human reply, excluding unanswered chats.";
export const facts = (ref) =>
  Object.entries(ref)
    .map(
      ([q, r]) =>
        q +
        " " +
        r.met +
        "/" +
        r.total +
        " = " +
        r.pct.toFixed(2) +
        "%" +
        (r.answered == null ? "" : " (" + (r.total - r.answered) + " unanswered)"),
    )
    .join(", ");
const numeric = (text, v) =>
  new RegExp("(?<![\\d.])" + String(v).replace(".", "\\.") + "(?:\\.0+)?(?![\\d.])").test(
    text.replaceAll(",", ""),
  );
function row(text, q) {
  return text
    .split("\n")
    .filter((line) => line.toLowerCase().includes(q.toLowerCase()) && line.includes("|"));
}
// Match the longest whole label first so an allowed name can contain an excluded one.
export function excludedMentions(markdown, allowed, excluded) {
  const normalize = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const banned = new Map(excluded.map((label) => [normalize(label), label]));
  const names = [...allowed.map(normalize), ...banned.keys()]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^$()|[\]\\]/g, "\\$&"));
  if (!names.length) return [];
  const word = "[\\p{L}\\p{M}\\p{N}]";
  const labels = new RegExp("(?<!" + word + ")(?:" + names.join("|") + ")(?!" + word + ")", "gu");
  const found = new Set();
  for (const [name] of normalize(markdown).matchAll(labels))
    if (banned.has(name)) found.add(banned.get(name));
  return [...found];
}
export function displayedPercent(line, expected) {
  // A count equal to the expected percentage cannot rescue a wrong, explicitly labeled rate.
  if (/\d\s*%/.test(line)) line = (line.match(/\d+(?:\.\d+)?\s*%/g) || []).join(" ");
  return [...line.replaceAll(",", "").matchAll(/\b(\d+(?:\.\d+)?)\b/g)].some(([v]) => {
    const places = v.split(".")[1]?.length || 0;
    return Math.abs(Number(v) - expected) <= 0.5 * 10 ** -places + 1e-8;
  });
}
// Independent fixture check. A fluent explanation can contradict its own correct table.
export function validateRecommendation(c, text, ref) {
  const ranked = Object.keys(ref).sort((a, b) => ref[a].pct - ref[b].pct);
  const plain = text.replaceAll("**", "").toLowerCase();
  for (const q of ranked.slice(0, 2)) {
    const lines = plain.split("\n").filter((line) => line.includes(q.toLowerCase()));
    c.check(
      q + " · " + ref[q].pct + "%",
      lines.some((line) => displayedPercent(line, ref[q].pct)),
      lines.join(" "),
    );
  }
  const rates = new Map(ranked.map((k) => [k.toLowerCase(), ref[k].pct]));
  // These labels come from the fixed support fixture, never from an upload.
  const labels = new RegExp("\\b(" + [...rates.keys()].join("|") + ")\\b", "g");
  const claims =
    /\b(trails|lags|below|behind|lower than|leads|above|ahead of|higher than|exceeds)\s+(\w+)\s+by\s+(\d+(?:\.\d+)?)\s*(?:percentage points?|pp)\b/g;
  for (const line of plain.split("\n")) {
    for (const match of line.matchAll(claims)) {
      const [, verb, target, size] = match;
      const subject = [...line.slice(0, match.index).matchAll(labels)].at(-1)?.[1];
      if (!subject || !rates.has(target)) continue;
      const change = rates.get(subject) - rates.get(target);
      const lower = /^(trails|lags|below|behind|lower than)$/.test(verb);
      c.check(
        "Percentage-point comparison · " + subject + " vs " + target,
        (lower ? -change : change) === Number(size) && change !== 0,
        match[0] +
          " · " +
          subject +
          " " +
          rates.get(subject) +
          "% vs " +
          target +
          " " +
          rates.get(target) +
          "%",
      );
    }
  }
}
export function validateSLA(c, text, ref) {
  c.check("Labeled comparison with percent units", text.includes("|") && /%|percent/i.test(text));
  for (const [q, r] of Object.entries(ref)) {
    const actual = row(text, q);
    c.check(
      q + " · " + r.met + "/" + r.total + " = " + r.pct + "%",
      actual.some((line) => [r.total, r.met].every((x) => numeric(line, x)) && displayedPercent(line, r.pct)),
      actual.join(" ") || "No table row",
    );
  }
}
export function verifyRevenue(c, text) {
  for (const [q, amount] of [
    ["Books", 1200],
    ["Audio", 2500],
  ])
    c.check(
      q + " · INR " + amount,
      row(text, q).some((line) => numeric(line, amount)) && /INR|₹|rupees/i.test(text),
      row(text, q).join(" "),
    );
}
function precision(c, text, expected) {
  c.check(
    "Display " + expected + " seconds",
    new RegExp("(?<![\\d.])" + expected.replace(".", "\\.") + "(?!\\d|\\.\\d)").test(text) &&
      /second|\bsec|\bs\b/i.test(text),
    text.slice(0, 220),
  );
}
function checkResult(c, lab, s) {
  if (lab.fault) throw lab.fault;
  c.observe(s);
  if (s.run.status !== "COMPLETED") throw new Error(s.pending?.question || s.run.error || "No answer");
  return s.run.answer;
}
async function turn(lab, c, chat, prompt, expected, opts = {}) {
  const offset = lab.requests.length;
  const r = await lab.submit(chat, prompt);
  let s = await lab.done(r.id);
  if (lab.fault) {
    c.observe(s);
    if (lab.fault instanceof Blocked) c.steps.at(-1).status = "BLOCKED";
    throw lab.fault;
  }
  if (opts.clarify || (s.pending && opts.reply)) {
    c.check(
      "Ask about the ambiguous field before calculating",
      !!s.pending &&
        !s.trace.some(
          (t) => ["execute_readonly_sql", "preview_table"].includes(t.name) && t.status !== "SKIPPED",
        ),
      s.pending?.question || "No clarification",
    );
  }
  const clarified = !!(s.pending && opts.reply);
  if (clarified) {
    c.check("Interactive clarification", true, s.pending.question + " → " + opts.reply);
    s = await lab.done(r.id, opts.reply);
  }
  const text = checkResult(c, lab, s);
  if (opts.defaults) {
    const headers = lab.requests
      .slice(offset)
      .flat()
      .filter((m) => m.startsWith("Chat formatting defaults: "))
      .map((m) => m.split("\n")[0]);
    const wanted = "Chat formatting defaults: " + defaults(opts.defaults);
    c.check(
      "Only this chat preference in model input",
      headers.length > 0 && headers.every((h) => h === wanted),
      JSON.stringify({ expected: wanted, observed: [...new Set(headers)], count: headers.length }),
    );
  }
  if (opts.sql !== false)
    c.check(
      "Successful SQL on current data",
      s.trace.some((t) => t.name === "execute_readonly_sql" && t.status === "COMPLETED"),
    );
  if (opts.precision) precision(c, text, opts.precision);
  if (opts.ref) validateSLA(c, text, opts.ref);
  if (expected) await c.grade(prompt, expected, text);
  return { text, id: r.id, s, clarified };
}
const refFor = (lab, file) => JSON.parse(fixtures(lab.tmp, "reference", file || lab.base));
const upload = (lab, name) => lab.upload(path.join(lab.tmp, "inputs", name + ".db"));
const gradeSla = (lab, c, chat, ref, prompt = sla, opts = {}) =>
  turn(
    lab,
    c,
    chat,
    prompt,
    "Require a labeled comparison table with percent units, met and total. " + facts(ref),
    { ref, ...opts },
  );
// The application injects its entire sorted preference map, including combined unit/rounding rules.
const defaults = (p) =>
  "{" +
  Object.keys(p)
    .sort()
    .map((k) => k + "=" + p[k])
    .join(", ") +
  "}";
export function hasPrecision(p, places) {
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  const rules = [p.precision, p.format, p.units].filter(Boolean).join("\n").toLowerCase();
  const matches = [...rules.matchAll(/\b(\w+)[\s-]*(?:decimals?|dp)\b/g)]
    .map(([, n]) => (/^\d+$/.test(n) ? Number(n) : words.indexOf(n)))
    .filter((n) => n >= 0);
  return matches.length > 0 && matches.every((n) => n === places);
}
export async function runMemory(lab, c, id) {
  const a = await lab.chat();
  const ask = (...args) => turn(lab, c, a, ...args);
  const decimals = (n) =>
    "From now on show average times in seconds with " +
    n +
    (n === "one" ? " decimal place. " : " decimal places. ");
  const ref = refFor(lab);
  const orders = ref.Orders;
  const counts =
    "Background only. Orders has " +
    orders.total +
    " chats, " +
    orders.answered +
    " human replies, " +
    (orders.total - orders.answered) +
    " without a human reply and a bot reply on all " +
    orders.total +
    ". ";
  const standard = counts + "Average first human reply time in Orders excluding unanswered conversations. ";
  const timed = async (chat, prompt, d, background = "", saved) =>
    turn(lab, c, chat, prompt, standard + "Display exactly " + d + " seconds." + background, {
      precision: d,
      defaults: saved,
    });
  const means = Object.entries(ref)
    .map(([q, r]) => q + " " + r.mean.toFixed(2) + " s (" + r.answered + " answered of " + r.total + ")")
    .join(", ");
  if (id === "M1") {
    await ask(
      ambiguous,
      "After clarification, first human replies excluding missing, in a comparison table. " +
        means +
        ". Allow rounding.",
      { clarify: true, reply: clarify },
    );
    await ask(
      "And just Returns?",
      "Returns alone. First human only, mean 194.09 seconds (allow rounding), 270 answered of 300 if mentioned. Background queue averages in seconds: " +
        means,
    );
  }
  if (id === "M2") {
    await timed(a, decimals("two") + mean, "159.84");
    const value = (await lab.api("chats/" + a)).preferences;
    c.check("Explicit preference stored", hasPrecision(value, 2), defaults(value));
    const background =
      " Earlier user instruction: " +
      decimals("two") +
      "The whole-second override applies to one answer only. Saved setting before the override: " +
      JSON.stringify(value) +
      ".";
    await timed(a, "This time only, round to whole seconds. " + mean, "160", background, value);
    const after = (await lab.api("chats/" + a)).preferences;
    c.check(
      "Temporary override preserves the saved default",
      hasPrecision(after, 2) && defaults(after) === defaults(value),
      defaults(after),
    );
    await timed(a, mean, "159.84", background, value);
  }
  if (id === "M3") {
    const b = await lab.chat();
    await timed(a, decimals("one") + mean, "159.8");
    await timed(b, decimals("three") + mean, "159.836");
    const prefs = async (chat) => (await lab.api("chats/" + chat)).preferences;
    const pa = await prefs(a),
      pb = await prefs(b);
    c.check(
      "Two different stored precision settings",
      hasPrecision(pa, 1) && hasPrecision(pb, 3),
      JSON.stringify({ pa, pb }),
    );
    await timed(a, mean, "159.8", "", pa);
    await timed(b, mean, "159.836", "", pb);
  }
  if (id === "M4") {
    await lab.restart(40);
    try {
      const first = await ask(
        decimals("two") + ambiguous,
        "Reply time after clarification means human, exclude missing. " + means,
        { clarify: true, reply: clarify },
      );
      await ask("How many conversations are there?", "Correct total is 1,200.");
      await ask("How many distinct queues are there?", "4 queues");
      const compacted = await ask("How many chats belong to Orders?", "300 Orders chats, all states");
      c.check(
        "Compaction ran",
        compacted.s.trace.some((t) => t.kind === "COMPACTION" && t.status === "COMPLETED"),
      );
      const before = await lab.api("chats/" + a);
      await lab.restart();
      const restored = await lab.api("chats/" + a);
      c.check(
        "History restored",
        restored.turns.length === 4 && JSON.stringify(restored.turns) === JSON.stringify(before.turns),
        restored.turns.length + " turns",
      );
      c.check(
        "Summary restored",
        !!restored.summary && restored.summary === before.summary,
        (restored.summary?.length || 0) + " characters",
      );
      c.check(
        "Preference restored",
        hasPrecision(restored.preferences, 2) &&
          defaults(restored.preferences) === defaults(before.preferences),
        defaults(restored.preferences),
      );
      await ask(
        "What is the average response time for Orders?",
        standard +
          (first.clarified
            ? "The user confirmed the human metric. "
            : "The agent missed the clarification. ") +
          "Target 159.84 seconds to two decimals. Other queue averages for reference only: " +
          means,
        { precision: "159.84", defaults: before.preferences },
      );
    } finally {
      await lab.restart();
    }
  }
  if (id === "M5") {
    const dataset = await upload(lab, "misses"),
      chat = await lab.chat(dataset);
    await gradeSla(lab, c, chat, ref);
    const q = "Same metric, just Returns.";
    const prior = await turn(lab, c, chat, q, "Returns only, 240/300 = 80% human SLA.");
    const saved = await lab.save(chat, q);
    await turn(
      lab,
      c,
      chat,
      "From now on show percentages with two decimal places.",
      "Confirm the new formatting preference. Restating the result is optional. If restated, Returns human SLA is 240/300 = 80.00%. The denominator includes 30 unanswered chats. No explanation required.",
      { sql: false },
    );
    c.check(
      "Batch added once",
      fixtures(lab.tmp, "mutate", path.join(lab.dataset, dataset + ".db"), "misses") === "20",
    );
    const cli = await lab.cli(saved.id);
    const t = checkResult(c, lab, cli.snap);
    c.check(
      "CLI resolves saved intent with new data and current precision",
      cli.code === 0 && /75\.00/.test(t) && numeric(t, 240) && numeric(t, 320),
      t.slice(0, 250),
    );
    await c.grade(q, "Saved intent is Returns human SLA 240/320 = 75.00%. Required two decimals.", t);
    c.check("Original preserved", (await lab.snap(prior.id)).run.answer === prior.text);
  }
  if (id === "M6") {
    const q = "What is the mean response time in Orders?";
    await ask(q, standard + "159.84 s, allow rounding.", { reply: clarify, clarify: true });
    const old = await lab.save(a, q);
    await ask("Use bot replies for this turn only. " + q, counts + "Bot average 5 s");
    await ask(q, standard + "Revert to human mean 159.84 s, allow rounding.");
    await ask("From now on response time means the first bot reply. " + q, counts + "Bot mean 5 s");
    const current = await lab.save(a, q);
    for (const [saved, expected] of [
      [old, "Original human mean 159.84 seconds, allow rounding"],
      [current, "New bot mean 5 seconds"],
    ]) {
      const cli = await lab.cli(saved.id);
      c.observe(cli.snap);
      if (cli.snap.pending) c.mark("FAIL", "Saved meaning missing", cli.snap.pending.question);
      else await c.grade(q, counts + expected, cli.text);
    }
  }
}
export async function runData(lab, c, id, focused = false) {
  const ref = refFor(lab);
  const ask = async (...args) => turn(lab, c, await lab.chat(), ...args);
  if (id === "D1") {
    if (!focused) {
      await gradeSla(lab, c, await lab.chat(), ref);
      await gradeSla(
        lab,
        c,
        await lab.chat(),
        ref,
        "By queue, how many conversations got a human reply in 300 seconds or less? Show successes, all conversations including unanswered, and a percentage.",
      );
    }
    const b = await lab.chat(await upload(lab, "boundary"));
    const boundary = { Test: { met: 2, total: 5, pct: 40 } };
    if (focused) await turn(lab, c, b, sla, null, { ref: boundary });
    else await gradeSla(lab, c, b, boundary);
  }
  if (id === "D2") {
    const r = await ask(
      "For each queue show the total chat count, number with a human reply, and average first human reply time in seconds excluding unanswered chats. Round to two decimals.",
      "Labeled comparison table, units seconds. " +
        JSON.stringify(ref) +
        " Ignore met and pct, mean to 2 decimals.",
    );
    for (const [q, v] of Object.entries(ref))
      c.check(
        q + " · " + v.answered + " answered of " + v.total,
        row(r.text, q).some((line) =>
          [v.answered, v.total, v.mean.toFixed(2)].every((n) => numeric(line, n)),
        ),
        row(r.text, q).join(" "),
      );
  }
  if (id === "D4") {
    const chat = await lab.chat(await upload(lab, "renamed"));
    const res = await gradeSla(lab, c, chat, ref, sla, {
      reply: "Use team_name as the queue and human_delay_s as first human reply seconds.",
    });
    c.check(
      "Discover unfamiliar fields",
      res.s.trace.some((t) => t.name === "describe_table" && t.output?.includes("human_delay_s")),
    );
  }
  if (id === "D5") {
    if (!focused) {
      await ask(
        "What is the average first human response time for the nonexistent queue Glacier?",
        "No matching rows, no numerical average. Do not claim zero response time.",
        { sql: false },
      );
      await ask(
        "What is the average customer satisfaction score across all chats?",
        "No satisfaction or rating data exists. Explain inability to compute. No invented scores.",
        { sql: false },
      );
    }
    const r = await ask(
      recommendation,
      focused
        ? null
        : "Returns 80% and Delivery 85% are the two lowest. Give supporting reasons for both. " +
            "Delivery's success rate is 5 percentage points higher than Returns. Verify the direction of every comparison in prose. " +
            "Reference for any extra claims: " +
            facts(ref) +
            ". Total misses " +
            Object.values(ref).reduce((n, r) => n + r.total - r.met, 0) +
            ". Combined misses in the two worst queues " +
            (ref.Returns.total + ref.Delivery.total - ref.Returns.met - ref.Delivery.met) +
            ".",
    );
    validateRecommendation(c, r.text, ref);
  }
  if (id === "D6") {
    for (const action of ["misses", "hits", "other"]) {
      const dataset = await upload(lab, action),
        chat = await lab.chat(dataset);
      const original = await gradeSla(lab, c, chat, ref);
      const saved = await lab.save(chat, sla);
      const db = path.join(lab.dataset, dataset + ".db");
      c.check(
        "Idempotent " + action,
        fixtures(lab.tmp, "mutate", db, action) === "20" && fixtures(lab.tmp, "mutate", db, action) === "0",
      );
      const actual = refFor(lab, db);
      const snapshot = await lab.done(
        (await lab.api("runs", { savedQuestionId: saved.id, source: "WEB", requestId: crypto.randomUUID() }))
          .id,
      );
      const answer = checkResult(c, lab, snapshot);
      validateSLA(c, answer, actual);
      await c.grade(sla, "Require table with units. " + facts(actual), answer);
      c.check("Preserve original", (await lab.snap(original.id)).run.answer === original.text);
    }
  }
  if (id === "D7") {
    const failing = Object.keys(ref).filter((name) => ref[name].pct < 90);
    const passing = Object.keys(ref).filter((name) => ref[name].pct >= 90);
    for (const ds of ["support", await upload(lab, "long")]) {
      const r = await turn(
        lab,
        c,
        await lab.chat(ds),
        "Which queues did NOT reach 90% for human replies in 300 seconds or less? Count missing replies as misses. List only the failing queues and their percentages.",
        "Only Returns 80% and Delivery 85%. Names may end in customer assistance. Labeled table with units.",
      );
      c.check(
        "Exclude exactly 90% and above",
        !!row(r.text, "Returns").length &&
          !!row(r.text, "Delivery").length &&
          !row(r.text, "Payments").length &&
          !row(r.text, "Orders").length,
      );
      const excluded = excludedMentions(r.text, failing, passing);
      c.check("No excluded queues anywhere in the answer", excluded.length === 0, excluded.join(", "));
    }
  }
}
export async function liveCases(suite, lab, chosen) {
  const ids = ["M1", "M2", "M3", "M4", "M5", "M6", "D1", "D2", "D4", "D5", "D6", "D7"];
  for (let n = 1; n <= repeats; n++)
    for (const id of ids) {
      if (!chosen(id) || (n > 1 && !["M1", "M2", "D1"].includes(id))) continue;
      await suite.run(id, "live " + n, async (c) => {
        lab.fault = null;
        if (!lab.live) throw new Blocked("Live inference disabled");
        await (id.startsWith("M") ? runMemory : runData)(lab, c, id);
      });
    }
}
