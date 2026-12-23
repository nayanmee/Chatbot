import { randomUUID as uuid } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { until, fixtures } from "./runtime.mjs";

export const marker = "sk_synthetic_local_12345";
export const question = "Count support conversations";
export const clarification = "Which response should I use?";
export const wide = "A".repeat(190);
const tool = (name, args) => ({
  content: null,
  tool_calls: [
    { id: "call_" + uuid(), type: "function", function: { name, arguments: JSON.stringify(args) } },
  ],
});
const sql = (text) => tool("execute_readonly_sql", { sql: text });
function output(body, message) {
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
    const result = (msg) => output(body, msg);
    const text = (content) => result({ content });
    if (holds.has(q)) await holds.get(q).promise;
    if (q === "Timeout") await sleep(4700);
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
    if (q === "Clarify" && !m.includes("Use the human reply"))
      return result(tool("ask_user", { question: clarification }));
    if (!done) {
      if (q === "Tool error") return result(sql("SELECT * FROM nonexistent_table"));
      if (q === "Protect credentials") return result(sql("SELECT '" + marker + "' AS sample"));
      if (q === "Scope") return result(sql("SELECT count(*) AS total FROM conversations"));
      if (q === "Wide table") return result(sql('SELECT count(*) AS "' + wide + '" FROM conversations'));
      if (q === "Inspect upload") return result(sql("SELECT count(*) AS total FROM tickets"));
      if (q === question || q === "Clarify")
        return result(sql("SELECT count(*) AS total FROM conversations"));
    }
    if (q === "Wide table")
      return text(
        "|Queue|" +
          Array.from({ length: 40 }, (_, i) => "Field " + i).join("|") +
          "|\n|" +
          "---|".repeat(41) +
          "\n|Orders|" +
          wide +
          "|" +
          "12345|".repeat(39),
      );
    if (q === "Protect credentials") return text("Protected string " + marker);
    if (q === "Tool error") return text("The table does not exist. Please select an available table.");
    if (q === question || q === "Inspect upload") return text("There are **1,200 conversations**.");
    if (q === "Clarify") return text("Applied the human reply definition.");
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
            ["accept", "content-type", "mcp-protocol-version", "x-service-token", "x-dataset-id"].includes(k),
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
export async function isolation(c, lab) {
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
}
