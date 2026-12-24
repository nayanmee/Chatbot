import { randomUUID as uuid } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { until, fixtures } from "./runtime.mjs";
import { recommendation, runData, sla, validateSLA } from "./live.mjs";

export const marker = "sk_synthetic_local_12345";
export const question = "Count support conversations";
export const ticketCount = "How many tickets are there?";
export const clarification = "Which response should I use?";
export const choices = [
  "Use the human reply",
  "Use the bot reply",
  "First reply of either type",
  "Average human response time",
  "Slowest human response time",
  "Share answered within five minutes",
];
export const wide = "A".repeat(190);
const bookSales = "List only the book SKUs and their units sold from paid purchases.";
const salesTable = "|SKU|Units sold|\n|---|---:|\n|A|2|\n|C|3|";
const salesDraft = salesTable + "\n\nMethod: Filtered paid purchases to Books, excluding Audio (SKU B).";
const timing = {
  question: "Does the human response time already include time spent waiting for the bot?",
  options: ["Use human_seconds alone", "Use bot_seconds + human_seconds"],
};
export const tool = (name, args) => ({
  content: null,
  tool_calls: [
    { id: "call_" + uuid(), type: "function", function: { name, arguments: JSON.stringify(args) } },
  ],
});
export const sql = (text, basis = "specified") => tool("execute_readonly_sql", { basis, sql: text });
export function output(body, message) {
  return {
    id: "chatcmpl-" + uuid(),
    object: "chat.completion",
    created: 1,
    model: body.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", ...message },
        finish_reason: message.tool_calls ? "tool_calls" : "stop",
      },
    ],
  };
}
export function script(lab) {
  const holds = new Map();
  const gate = (key) => {
    const t = Promise.withResolvers();
    holds.set(key, t);
    return () => {
      t.resolve();
      holds.delete(key);
    };
  };
  lab.simulate = async (body) => {
    const m = body.messages.filter((m) => m.role === "user").at(-1).content;
    const q = m.split("Current request: ").at(-1);
    const done = body.messages.at(-1).role === "tool";
    const result = (msg) => {
      const response = output(body, msg);
      // Two distinct prompt counts around a real tool call. Other questions
      // omit usage so the UI must also handle missing provider metadata.
      if (q === question) {
        const prompt = done ? 8192 : 4096;
        response.usage = { prompt_tokens: prompt, completion_tokens: 63, total_tokens: prompt + 63 };
      }
      return response;
    };
    const text = (content) => result({ content });
    if (holds.has(q)) await holds.get(q).promise;
    if (q === "Timeout") await sleep(4700);
    if (q.startsWith(bookSales)) {
      if (!done)
        return result(
          sql(
            "SELECT category, sku, sum(units) FROM purchases JOIN products USING(sku) " +
              "WHERE state='paid' GROUP BY category, sku ORDER BY sku",
          ),
        );
      return text(salesDraft);
    }
    if (q === "Which player has the most points?") {
      if (body.tools?.length) return result(tool("list_tables", {}));
      // The provider emitted a tool request as plain text on the answer-only call.
      return text(
        '<｜DSML｜ calls>\n<｜DSML｜ invoke name="query" string="true">SELECT score FROM play_by_play' +
          "</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>",
      );
    }
    if (q === sla) {
      // Deliberately ask after discovery. Only a confirmed reply should authorize the next step.
      if (!m.includes(timing.options[0])) {
        if (!done) return result(tool("describe_table", { table: "chats" }));
        return result(tool("ask_user", timing));
      }
      if (!done)
        return result(
          sql(
            "SELECT queue, sum(human_seconds<=300), count(*), 100.0*sum(human_seconds<=300)/count(*) FROM chats GROUP BY queue",
          ),
        );
      return text("|Queue|Met|Total|Rate|\n|---|---|---|---|\n|Test|2|5|40%|");
    }
    if (q === recommendation) {
      if (!done)
        return result(
          sql(
            "SELECT queue, 100.0*sum(first_human_reply_seconds<=300)/count(*) AS pct_within_5min FROM conversations GROUP BY queue",
          ),
        );
      return text(
        "Returns at 80% is the worst.\n**Delivery** is second worst at 85%. It trails Returns by 5 percentage points.",
      );
    }
    if (m.includes("percentage-point comparison contradicts"))
      return text(
        "Prioritize the two lowest rates.\n1. Returns at 80% had the lowest rate.\n2. Delivery at 85% was next.",
      );
    if (q === "Check combined misses") {
      if (!done)
        return result(
          sql("SELECT queue, count(*)-sum(first_human_reply_seconds<=300) FROM conversations GROUP BY queue"),
        );
      return text("Together they account for 105 of the 180 total misses (58%).");
    }
    if (m.includes("draft contains a count ratio")) {
      if (!done)
        return result(
          sql(
            "SELECT sum(queue IN ('Returns','Delivery')),count(*) FROM conversations WHERE first_human_reply_seconds>300 OR first_human_reply_seconds IS NULL",
          ),
        );
      return text("Together they account for 105 of the 150 total misses (70%).");
    }
    if (q === "Open question" && !m.includes("Custom answer")) {
      const description = body.tools.find((t) => t.function.name === "execute_readonly_sql")?.function.description;
      if (!["20s timeout", "LIKE patterns up to 256 bytes", "instr", "lag", "substr"].every((s) => description?.includes(s)))
        throw Error("The SQL constraints did not reach the model");
      if (!done) return result(tool("describe_table", { table: "conversations" }));
      return result(tool("ask_user", { question: "What time range?", options: [] }));
    }
    if (q === "Verify SQL timeout") {
      const description = body.tools.find((t) => t.function.name === "execute_readonly_sql")?.function.description;
      if (!description?.startsWith("1s timeout")) throw Error("SQL timeout did not reach the model");
      if (!done) return result(sql("SELECT count(*) FROM conversations a CROSS JOIN conversations b CROSS JOIN conversations c"));
      return text("The query timed out.");
    }
    if (q === "Clarify" && !m.includes("Use the human reply")) {
      const schema = body.tools.find((t) => t.function.name === "ask_user").function.parameters;
      if (!schema.required?.includes("options") || schema.properties.options.items?.type !== "string")
        throw Error("Missing required string array on provider tool");
      return result(tool("ask_user", { question: clarification, options: choices }));
    }
    if (!done) {
      if (q === "Tool error") return result(sql("SELECT * FROM nonexistent_table"));
      if (q === "Protect credentials") return result(sql('SELECT id AS "' + marker + '" FROM conversations ORDER BY id LIMIT 1'));
      if (q === "Scope") return result(sql("SELECT count(*) AS total FROM conversations"));
      if (q === "Wide table") {
        const fields = Array.from({ length: 40 }, (_, i) => 'count(*) AS "Field ' + i + '"');
        return result(sql('SELECT count(*) AS "' + wide + '", ' + fields.join(", ") + " FROM conversations"));
      }
      if (q === ticketCount) return result(sql("SELECT count(*) AS total FROM tickets"));
      if (q === question || q === "How many are there now?" || q === "Clarify" || q === "Recover acknowledgement")
        return result(sql("SELECT count(*) AS total FROM conversations"));
    }
    if (q === "Wide table") {
      const count = JSON.stringify(body.messages.at(-1).content).match(/\[\s*\[\s*(\d+)/)?.[1];
      if (!count) throw Error("Missing wide result");
      const fields = Array.from({ length: 40 }, (_, i) => "Field " + i);
      return text("|" + [wide, ...fields].join("|") + "|\n|" + "---|".repeat(41) + "\n|" + (count + "|").repeat(41));
    }
    if (q === "Protect credentials") return text("Delivery-0 · " + marker);
    if (q === "Tool error") return text("The table does not exist. Please select an available table.");
    if (q === question || q === "How many are there now?" || q === ticketCount || q === "Clarify" || q === "Recover acknowledgement") {
      // Echo the count returned by the real MCP tool so reruns can prove freshness.
      const count = JSON.stringify(body.messages.at(-1).content).match(/\[\s*\[\s*(\d+)/)?.[1];
      if (!count) throw Error("No count in SQL result");
      const unit = q === ticketCount ? "tickets" : "conversations";
      return text("There are **" + Number(count).toLocaleString("en-US") + " " + unit + "**.");
    }
    return text("Completed — " + q);
  };
  return {
    gate,
    release: () => {
      for (const t of holds.values()) t.resolve();
      holds.clear();
    },
  };
}

// Replay attempts to read competing measures before asking. Only the provider is scripted.
async function replayClarification(c, lab) {
  const dataset = await lab.upload(path.join(lab.tmp, "inputs", "weights.db"));
  const chat = await lab.chat(dataset);
  const query = "SELECT avg(gross_kg), avg(net_kg) FROM weighings";
  const question = { question: "Which weight do you mean?", options: ["Gross weight", "Net weight"] };
  const original = lab.simulate;
  const replies = [];
  const requests = [];
  lab.simulate = async (body) => {
    requests.push(body);
    if (!replies.length) throw Error("Unexpected extra model call during clarification replay");
    return output(body, replies.shift());
  };
  try {
    replies.push(
      {
        content: null,
        tool_calls: [
          ...tool("describe_table", { table: "weighings" }).tool_calls,
          ...tool("preview_table", { table: "weighings", basis: "unique" }).tool_calls,
        ],
      },
      tool("execute_readonly_sql", { sql: query }),
      sql(query, "confirmed"),
      // The model requested SQL first in this same batch. Neither sibling may run.
      {
        content: null,
        tool_calls: [
          ...sql(query).tool_calls,
          ...tool("ask_user", question).tool_calls,
          ...tool("preview_table", { table: "weighings", basis: "specified" }).tool_calls,
        ],
      },
    );
    const { id } = await lab.submit(chat, "What is the average weight? Show one decimal place.");
    const paused = await lab.done(id);
    const tools = requests[0].tools.map((t) => t.function);
    for (const name of ["preview_table", "execute_readonly_sql"]) {
      const params = tools.find((t) => t.name === name)?.parameters;
      c.check(
        name + " requires a basis in the model request",
        params?.required?.includes("basis") &&
          isDeepStrictEqual(params.properties.basis.enum?.toSorted(), ["confirmed", "specified", "unique"]),
      );
    }
    const reads = (s) => s.trace.filter((t) => ["preview_table", "execute_readonly_sql"].includes(t.name));
    const skipped = reads(paused);
    c.check(
      "No rows read before the choice, including sibling calls in a mixed batch",
      paused.run.status === "WAITING_FOR_USER" &&
        isDeepStrictEqual(paused.pending?.options, question.options) &&
        paused.trace.some((t) => t.name === "describe_table" && t.output?.includes("net_kg")) &&
        skipped.length === 3 &&
        skipped.every((t) => t.status === "SKIPPED") &&
        replies.length === 0,
      JSON.stringify(skipped.map((t) => [t.name, t.status, t.output])),
    );
    if (!paused.pending) return;
    const chosen = sql("SELECT avg(net_kg) FROM weighings", "confirmed");
    replies.push(chosen, { content: "10.0 kg" });
    const resumed = await lab.done(id, "Net weight");
    c.observe(resumed);
    c.check(
      "Only the selected field runs after replying on the same run",
      resumed.run.id === id &&
        resumed.run.answer === "10.0 kg" &&
        resumed.trace.filter((t) => t.name === "ask_user").length === 1 &&
        reads(resumed).filter((t) => t.status === "COMPLETED").length === 1 &&
        reads(resumed).at(-1)?.output?.includes("[[10.0]]"),
    );
    for (const [target, prompt, calls, expected] of [
      [chat, "Repeat the measurement.", [sql("SELECT avg(net_kg) FROM weighings", "confirmed")], "10.0"],
      [await lab.chat(dataset), "Compare both average weights.", [sql(query)], "15.0, 10.0"],
      [
        await lab.chat(dataset),
        "How many measurements?",
        [tool("describe_table", { table: "weighings" }), sql("SELECT count(*) FROM weighings", "unique")],
        "2",
      ],
    ]) {
      const offset = requests.length;
      replies.push(...calls, { content: expected });
      const next = await lab.done((await lab.submit(target, prompt)).id);
      c.check(
        prompt + " · no redundant question or planning call",
        next.run.status === "COMPLETED" &&
          requests.length === offset + calls.length + 1 &&
          !next.trace.some((t) => t.name === "ask_user") &&
          reads(next).length === 1 &&
          reads(next)[0].output?.includes("[[" + expected + "]]"),
        next.run.error || next.run.status,
      );
    }
  } finally {
    lab.simulate = original;
  }
}

// Replay the live M1 failure. The provider declares a unique match and never asks the user.
async function replayCompetingAverages(c, lab) {
  const prompt = "Average response time per queue?";
  const reply = "Use first_human_reply_seconds";
  const options = ["Use first_bot_reply_seconds", reply, "Show both separately"];
  const both = "SELECT queue, AVG(first_bot_reply_seconds), AVG(first_human_reply_seconds) FROM conversations GROUP BY queue";
  const chosen = "SELECT queue, ROUND(AVG(first_human_reply_seconds), 2) FROM conversations GROUP BY queue ORDER BY queue";
  const unsupported = "The unanswered ones are excluded and would raise the average if counted.";
  const reference = JSON.parse(fixtures(lab.tmp, "reference", lab.base));
  const queries = (s) => s.trace.filter((t) => t.name === "execute_readonly_sql");
  const averages = (payload) => {
    const data = JSON.stringify(payload).replaceAll("\\", "");
    return [...data.matchAll(/\[\s*"?(\w+)"?,\s*(\d+(?:\.\d+)?)\s*\]/g)]
      .map(([, queue, value]) => [queue, Number(value).toFixed(2)]);
  };
  const verified = (s) => {
    const [query, extra] = queries(s);
    if (extra || query?.status !== "COMPLETED" || !query.input.includes(chosen)) return false;
    const result = new Map(averages(query.output));
    return result.size === Object.keys(reference).length &&
      Object.entries(reference).every(([queue, { mean }]) =>
        result.get(queue) === mean.toFixed(2) && s.run.answer?.includes("|" + queue + "|" + mean.toFixed(2) + "|"));
  };
  const original = lab.simulate;
  let draft = true;
  lab.simulate = async (body) => {
    const confirmed = body.messages.some((m) => m.role === "user" && m.content.includes("→ " + reply));
    const result = body.messages.findLast((m) => m.role === "tool");
    if (!confirmed)
      return output(body, result ? sql(both, "unique") : tool("describe_table", { table: "conversations" }));
    if (!result) return output(body, sql(chosen, "confirmed"));

    // Echo the real MCP result on both the draft and correction turns.
    const rows = averages(result.content);
    if (!rows.length) throw Error("No queue averages in model context");
    const table = "|Queue|Mean human reply (seconds)|\n|---|---:|\n" +
      rows.map(([queue, value]) => "|" + queue + "|" + value + "|").join("\n");
    const note = draft ? unsupported : "Missing reply times are excluded.";
    draft = false;
    return output(body, { content: table + "\n\n" + note });
  };
  try {
    const chat = await lab.chat();
    const { id } = await lab.submit(chat, prompt);
    const paused = await lab.done(id);
    c.check(
      "Competing averages require a choice even when the model claims a unique match",
      paused.run.status === "WAITING_FOR_USER" &&
        isDeepStrictEqual(paused.pending?.options.toSorted(), options.toSorted()) &&
        paused.trace.some((t) => t.name === "describe_table" && t.status === "COMPLETED") &&
        !queries(paused).length,
      paused.pending?.question || paused.run.status,
    );
    if (!paused.pending) return;
    const answered = await lab.done(id, reply);
    c.observe(answered);
    c.check(
      "Correct the unsupported missing-value claim in one turn with the original SQL evidence",
      answered.run.id === id && verified(answered) && !answered.run.answer.includes(unsupported) &&
        answered.run.answer.includes("Missing reply times are excluded.") &&
        answered.trace.filter((t) => t.kind === "MODEL").length === 5,
      answered.run.error || answered.run.answer,
    );
    if (answered.run.status !== "COMPLETED") return;
    const saved = await lab.api("questions", { chatId: chat, question: prompt, runId: id });
    const cli = await lab.cli(saved.id);
    c.check(
      "CLI rerun uses the confirmed measure without asking again",
      cli.code === 0 && cli.snap.run.savedQuestionId === saved.id && verified(cli.snap) &&
        !cli.snap.trace.some((t) => t.name === "ask_user") && cli.text === answered.run.answer,
      cli.text,
    );
  } finally {
    lab.simulate = original;
  }
}

export async function replayDataErrors(c, lab) {
  if (lab.live) throw Error("Replays require the scripted transport");
  const dataset = await lab.upload(path.join(lab.tmp, "inputs", "boundary.db"));
  const { id } = await lab.submit(await lab.chat(dataset), sla);
  const paused = await lab.done(id);
  c.check(
    "Clarification exposes both timing choices before calculation",
    paused.run.status === "WAITING_FOR_USER" &&
      paused.pending?.question === timing.question &&
      isDeepStrictEqual(paused.pending.options, timing.options) &&
      paused.trace.some((t) => t.name === "describe_table" && t.status === "COMPLETED") &&
      !paused.trace.some((t) => t.name === "execute_readonly_sql"),
  );
  const first = await lab.done(id, timing.options[0]);
  c.observe(first);
  const asks = first.trace.filter((t) => t.name === "ask_user");
  c.check(
    "Same run uses the confirmed timing definition on the five-row fixture",
    first.run.id === id &&
      asks.length === 1 &&
      asks[0].status === "COMPLETED" &&
      asks[0].output === timing.options[0] &&
      first.trace.some(
        (t) => t.name === "execute_readonly_sql" && t.status === "COMPLETED" && t.output?.includes("2, 5, 40"),
      ),
  );
  validateSLA(c, first.run.answer ?? "", { Test: { met: 2, total: 5, pct: 40 } });
  await runData(lab, c, "D5", true);
  const second = c.steps.findLast((s) => s.runId);
  c.check(
    "Contradictory comparison corrected in the original run",
    second.trace.filter((t) => t.name === "execute_readonly_sql").length === 1 &&
      second.answer.includes("Prioritize the two lowest rates") &&
      !second.answer.includes("trails"),
  );
  await replayClarification(c, lab);
  await replayCompetingAverages(c, lab);

  // The same draft names an excluded SKU. Keep the note only when requested.
  const store = await lab.upload(path.join(lab.tmp, "target", "ecommerce.db"));
  for (const [prompt, expected] of [
    [bookSales, salesTable],
    [bookSales + " Include a method note naming the excluded category.", salesDraft],
  ]) {
    const calls = lab.requests.length;
    const saved = await lab.done((await lab.submit(await lab.chat(store), prompt)).id);
    c.observe(saved);
    const queries = saved.trace.filter((t) => t.name === "execute_readonly_sql");
    c.check(
      prompt + " · exact answer with one query and two model calls",
      saved.run.status === "COMPLETED" && saved.run.answer === expected &&
        lab.requests.length === calls + 2 && queries.length === 1 &&
        queries[0].status === "COMPLETED" &&
        queries[0].output?.includes("[[Books, A, 2], [Audio, B, 3], [Books, C, 3]]"),
      saved.run.error || saved.run.answer,
    );
  }
}

// Keep the actual MCP exchange intact. Pause one tool request before delivery.
export async function controlledTool(lab) {
  const original = lab.env.MCP_URL;
  const relay = createServer(async (req, res) => {
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      if (raw && JSON.parse(raw).method === "tools/call" && lab.pauseTool) {
        const pending = lab.pauseTool;
        lab.pauseTool = null;
        await pending.promise;
      }
      const response = await fetch(original, {
        method: req.method,
        headers: Object.fromEntries(
          Object.entries(req.headers).filter(([k]) =>
            ["accept", "content-type", "mcp-protocol-version", "x-service-token", "x-dataset-id", "x-sql-timeout-seconds"].includes(k),
          ),
        ),
        body: raw || undefined,
        signal: AbortSignal.timeout(10000),
      });
      const payload = await response.text();
      res
        .writeHead(response.status, {
          "content-type": response.headers.get("content-type") || "application/json",
        })
        .end(payload);
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  lab.env.MCP_URL = "http://127.0.0.1:" + relay.address().port + "/mcp";
  try {
    await lab.restart();
  } catch (e) {
    relay.close();
    throw e;
  }
  return () => {
    relay.closeAllConnections();
    relay.close();
  };
}

export async function recovery(c, lab, controls) {
  const submit = async (q) => lab.submit(await lab.chat(), q);
  const old = await lab.done((await submit("Keep unchanged")).id);
  const paused = await lab.done((await submit("Clarify")).id);
  c.check("Pending user input before kill", !!paused.pending);
  const release = controls.gate("Hold for restart");
  try {
    const runs = [];
    for (let n = 0; n < 4; n++) runs.push(await submit("Hold for restart"));
    const states = await until(async () => {
      const states = await Promise.all(runs.map((r) => lab.snap(r.id)));
      const active = (kind) =>
        states.filter((s) => s.trace.some((t) => t.kind === kind && t.status === "RUNNING")).length;
      return active("MODEL") === 2 && active("WAIT") === 2 && states;
    });
    c.check("Two model calls active, two waiting for a permit", states.length === 4);
    // Dispatch normally occurs in microseconds. Insert the same pre-dispatch row atomically.
    const queued = uuid();
    fixtures(lab.tmp, "enqueue", lab.env.RUN_DB, queued, uuid(), await lab.chat());
    c.check("Pre-dispatch row in SQLite", (await lab.snap(queued)).run.status === "QUEUED");
    const requests = lab.requests.length;
    await lab.restart();
    release();
    await sleep(500);
    for (const id of [queued, paused.run.id, ...runs.map((r) => r.id)]) {
      const after = await lab.snap(id);
      c.check(
        "Interrupted " + id,
        after.run.status === "INTERRUPTED" && !after.pending && after.trace.every((t) => t.ended),
        after.run.status,
      );
    }
    c.check("No automatic model replay", requests === lab.requests.length);
    c.check(
      "Old completed history identical",
      old.run.status === "COMPLETED" && JSON.stringify(old) === JSON.stringify(await lab.snap(old.run.id)),
    );
    c.check(
      "Explicit retry succeeds",
      (await lab.done((await lab.submit(paused.run.chatId, "Retry")).id)).run.status === "COMPLETED",
    );
  } finally {
    release();
  }
}
// Script only the model. The two uploads, tools, preferences, history and CLI are real.
async function replayScope(c, lab) {
  if (lab.live) throw Error("Scope replay requires the offline transport");
  const shop = await lab.chat(await lab.upload(path.join(lab.tmp, "target", "ecommerce.db")));
  const atlas = await lab.chat(await lab.upload(path.join(lab.tmp, "inputs", "atlas.db")));
  const original = lab.simulate;
  const replies = [], requests = [];
  const question = "Capital of Australia?";
  const preference = tool("save_preference", { key: "format", value: "Use one word when possible." });
  const redirect = (s) => s.run.status === "COMPLETED" && /selected dataset/i.test(s.run.answer) &&
    !JSON.stringify(s).includes("Canberra");
  lab.simulate = (body) => {
    if (!replies.length) throw Error("Unexpected extra inference during scope replay");
    requests.push(body);
    return output(body, replies.shift());
  };
  async function ask(chat, prompt, ...messages) {
    replies.push(...messages);
    const s = await lab.done((await lab.submit(chat, prompt)).id);
    c.observe(s);
    if (replies.length || s.run.status !== "COMPLETED") throw Error("Incomplete scope replay: " + prompt);
    return s;
  }
  try {
    const unsupported = await ask(shop, question, { content: "Canberra" });
    c.check("Direct general knowledge is absent from the answer and trace", redirect(unsupported));
    c.check("Scope instruction reaches the provider",
      requests[0].messages.some((m) => m.role === "system" && m.content.includes("selected dataset") &&
        m.content.includes("general knowledge")));
    const conversation = "respond_conversationally";
    const params = requests[0].tools.find((t) => t.function.name === conversation)?.function.parameters;
    c.check("Provider receives a single required conversational intent with no free-text argument",
      isDeepStrictEqual(Object.keys(params?.properties ?? {}), ["intent"]) &&
      isDeepStrictEqual(params.required, ["intent"]) &&
      isDeepStrictEqual([...(params.properties.intent.enum ?? [])].sort(), ["GREETING", "HELP", "THANKS"]));
    for (const [prompt, intent] of [
      ["Hi", "GREETING"],
      ["धन्यवाद!", "THANKS"],
      ["What sorts of things can I try here?", "HELP"],
    ]) {
      const before = lab.requests.length;
      const s = await ask(atlas, prompt, tool(conversation, { intent }));
      c.check(intent + " uses one model call and a completed conversational tool",
        lab.requests.length === before + 1 && s.run.answer?.trim() &&
        s.trace.some((t) => t.name === conversation && t.status === "COMPLETED"));
      if (intent === "HELP")
        c.check("Help suggests the selected schema without quoting row values",
          s.run.answer.includes("places") && !/Canberra|Lima|purchases/.test(s.run.answer));
    }
    const greeted = await ask(shop, "Good morning! " + question, { content: "Canberra" });
    c.check("A greeting cannot authorize unsupported facts", redirect(greeted));
    const greeting = tool(conversation, { intent: "GREETING" });
    const siblings = await ask(shop, "Hi!", { content: null,
      tool_calls: [...greeting.tool_calls, ...preference.tool_calls] });
    c.check("Conversational tool cannot run alongside a preference write",
      redirect(siblings) && !siblings.trace.some((t) => t.kind === "TOOL") &&
      !(await lab.api("chats/" + shop)).preferences.format);
    const late = await ask(shop, question, tool("list_tables", {}), greeting);
    c.check("Discovery cannot be followed by a conversational shortcut",
      redirect(late) && !late.trace.some((t) => t.name === conversation));
    const pref = await ask(shop, "Use one word when possible from now on.", preference, { content: "Done." });
    c.check("A preference gets a local acknowledgement",
      /saved/i.test(pref.run.answer) && (await lab.api("chats/" + shop)).preferences.format === "Use one word when possible.");
    const again = await ask(shop, "Please keep using one word.", preference, { content: "Already saved." });
    c.check("An unchanged preference gets an acknowledgement", /already saved/i.test(again.run.answer));
    const once = await ask(shop, "For this answer only, give the purchase count in digits.",
      tool("save_preference", { key: "format", value: "Always use digits." }),
      sql("SELECT count(*) FROM purchases"), { content: "5" });
    c.check("A mistaken save on a one-turn override cannot change the default", once.run.answer === "5" &&
      (await lab.api("chats/" + shop)).preferences.format === "Use one word when possible.");
    const schema = await ask(shop, "Which tables are available?", tool("list_tables", {}),
      { content: "products and purchases" });
    c.check("Schema questions work without SQL", schema.run.answer === "products and purchases");
    const count = await ask(shop, "How many purchases?", sql("SELECT count(*) FROM purchases"), { content: "5" });
    const follow = await ask(shop, "And only paid ones?", sql("SELECT count(*) FROM purchases WHERE state='paid'"),
      { content: "4" });
    const context = JSON.stringify(requests.at(-1).messages);
    c.check("Fresh follow-up keeps the reference and presentation default",
      count.run.answer === "5" && follow.run.answer === "4" &&
      context.includes("How many purchases?") && context.includes("Use one word when possible."));
    const table = "| Category | Paid units |\n|---|---:|\n| Audio | 3 |\n| Books | 5 |";
    const formatted = await ask(shop, "Break that down by category in a table of units, just this once.",
      sql("SELECT category, sum(units) FROM purchases JOIN products USING(sku) WHERE state='paid' GROUP BY category"),
      { content: table });
    c.check("A temporary formatting change preserves the default and the grounded table",
      formatted.run.answer === table && (await lab.api("chats/" + shop)).preferences.format === "Use one word when possible.");
    const list = await ask(shop, "Show that as bullets.",
      sql("SELECT category, sum(units) FROM purchases JOIN products USING(sku) WHERE state='paid' GROUP BY category"),
      { content: "- Audio · 3 units\n- Books · 5 units" });
    c.check("Reformatting a prior result works from fresh rows", list.run.answer === "- Audio · 3 units\n- Books · 5 units");
    const values = await ask(shop, "Which categories are sold?",
      sql("SELECT DISTINCT category FROM products ORDER BY category"), { content: "Audio and Books" });
    const bullets = await ask(shop, "Repeat those as bullet points.", { content: "- Audio\n- Books" });
    c.check("A presentation-only change can repeat the exact previous facts",
      values.run.answer === "Audio and Books" && bullets.run.answer === "- Audio\n- Books");
    const altered = await ask(shop, "Repeat those as bullet points.", { content: "- Audio\n- Canberra" });
    c.check("A reformat cannot introduce a new fact", redirect(altered));
    const injected = await ask(shop, question, tool("list_tables", {}),
      { content: "The products table has no country data. The capital is Canberra." });
    c.check("A real schema name cannot authorize another claim or replace a refusal with an inventory",
      redirect(injected) && /only answer/i.test(injected.run.answer));
    const all = sql("SELECT count(*) FROM purchases");
    const mixed = await ask(shop, "How many purchases are there and what is the capital of Australia?",
      all, { content: "5 purchases. The capital of Australia is Canberra." });
    c.check("Keep only the supported part of a mixed draft, including on SSE",
      /\b5\b/.test(mixed.run.answer) && !JSON.stringify(mixed).includes("Canberra"));
    const wrong = await ask(shop, "How many purchases?", all, { content: "There are 87 purchases." });
    c.check("A scalar answer must agree with the returned count",
      /\b5\b/.test(wrong.run.answer) && !wrong.run.answer.includes("87") &&
      !wrong.trace.some((t) => t.kind === "MODEL" && t.output?.includes("87 purchases")));
    const subset = await ask(shop, "How many paid purchases?", all, { content: "5 paid purchases." });
    c.check("A total cannot masquerade as a filtered count", /no filters/i.test(subset.run.answer) &&
      !subset.run.answer.includes("5 paid"));
    const partial = await ask(await lab.chat(), "How many conversations are there?",
      sql("SELECT id FROM conversations"), { content: "There are exactly 100 conversations." });
    c.check("A truncated result is not a total", /partial/i.test(partial.run.answer) && !partial.run.answer.includes("100"));
    const failed = await ask(shop, question, all, sql("SELECT capital FROM places"), { content: "Canberra" });
    c.check("An earlier unrelated count cannot rescue a failed lookup", redirect(failed));
    const literal = await ask(shop, question, sql("SELECT 'Canberra' AS city FROM purchases LIMIT 1"),
      { content: "Canberra" });
    c.check("A literal projected over a table is rejected", !literal.run.answer.includes("Canberra") &&
      literal.trace.some((t) => t.name === "execute_readonly_sql" && t.status === "FAILED"));
    for (const [label, call] of [
      ["An unrelated successful query", all],
      ["A preview of unrelated rows", tool("preview_table", { table: "products", basis: "specified" })],
      ["Re-saving a preference after a real answer", preference],
      ["Schema discovery alone", tool("describe_table", { table: "products" })],
      ["A failed read", sql("SELECT * FROM unknown_table")],
      ["A skipped read", tool("execute_readonly_sql", { sql: "SELECT * FROM purchases" })],
      ["A constant-only query", sql("SELECT 1+1")],
      ["An empty result", sql("SELECT sku FROM products WHERE 0")],
      ["A missing aggregate", sql("SELECT avg(units) FROM purchases WHERE 0")],
    ]) {
      const s = await ask(shop, question, call, { content: "Canberra" });
      c.check(label + " cannot authorize an unrelated answer", redirect(s));
    }
    const saved = await lab.save(shop, question);
    replies.push({ content: "Canberra" });
    const cli = await lab.cli(saved.id);
    c.check("Saved CLI requests have the same scope", cli.code === 0 && redirect(cli.snap) &&
      !(cli.text + cli.trace).includes("Canberra"));
    const supported = await ask(atlas, "Hi! " + question, sql("SELECT capital FROM places WHERE country='Australia'"),
      { content: "Canberra" });
    c.check("The same question is valid on a supporting dataset", supported.run.answer === "Canberra" &&
      supported.trace.some((t) => t.name === "execute_readonly_sql" && t.output?.includes("Canberra")));
    const combined = await ask(atlas, "Use bold from now on. What about Peru?",
      tool("save_preference", { key: "format", value: "Use bold." }),
      sql("SELECT capital FROM places WHERE country='Peru'"), { content: "**Lima**" });
    c.check("A preference and a follow-up in one turn keep both results", combined.run.answer === "**Lima**" &&
      (await lab.api("chats/" + atlas)).preferences.format === "Use bold.");
  } finally {
    lab.simulate = original;
  }
}

export async function isolation(c, lab) {
  await replayScope(c, lab);
  const { refresh } = await import("./refresh.mjs");
  await refresh(c, lab);
  const id = await lab.upload(path.join(lab.tmp, "inputs", "misses.db"));
  fixtures(lab.tmp, "mutate", path.join(lab.dataset, id + ".db"), "misses");
  await Promise.all(
    [
      ["support", "1200"],
      [id, "1220"],
    ].map(async ([ds, count]) => {
      const s = await lab.done((await lab.submit(await lab.chat(ds), "Scope")).id);
      const result = s.trace.find((t) => t.name === "execute_readonly_sql");
      c.check(
        "Selected dataset returns " + count,
        result?.status === "COMPLETED" && result.output.includes(count),
        result?.output,
      );
    }),
  );
  const r = await fetch(lab.env.MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-dataset-id": "support",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_tables", arguments: {} },
    }),
  });
  const result = await r.text();
  c.check(
    "Deny tool calls without the service credential",
    result.includes("Unauthorized") && !result.includes("conversations"),
  );
  const { version, values } = await lab.api("settings");
  const changed = await lab.api("settings", { version, values: { ...values, sqlTimeoutSeconds: 1 } });
  const saved = await lab.save(await lab.chat(), "Verify SQL timeout");
  const { snap } = await lab.cli(saved.id, uuid());
  const query = snap.trace.find((t) => t.name === "execute_readonly_sql");
  c.check(
    "CLI rerun advertises and enforces the configured SQL timeout",
    snap.run.status === "COMPLETED" && query?.status === "FAILED" && query.output.includes("Query exceeded 1s"),
    query?.output,
  );
  await lab.api("settings", { version: changed.version, values });
}
