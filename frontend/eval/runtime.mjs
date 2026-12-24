import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { createHash, randomUUID as uuid } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

export const root = process.cwd();
const interpreter = process.env.PYTHON || "python3";
const python = interpreter.includes("/") ? path.resolve(interpreter) : interpreter;
const appModel = fs
  .readFileSync("src/main/java/app/ProviderModel.java", "utf8")
  .match(/MODEL_ID\s*=\s*"([^"]+)"/)?.[1];
export const model = process.env.EVAL_MODEL || appModel || "application default";
export const judgeModel = process.env.EVAL_JUDGE_MODEL || "deepseekv4.1-flash-1214";
const keyfile = process.env.STRAND_ENV_FILE;
const offline = process.argv.includes("--offline") || process.argv.includes("--report");
const selection = process.argv.find((arg) => /^--focused(?:=|$)/.test(arg));
export const focused = !!selection;
export const focusId = selection?.split("=")[1];
const key = offline
  ? ""
  : process.env.STRAND_API_KEY ||
    (keyfile
      ? fs
          .readFileSync(keyfile, "utf8")
          .match(/^STRAND_API_KEY=(.+)$/m)?.[1]
          ?.trim()
      : "");
delete process.env.STRAND_API_KEY;
delete process.env.SARVAM_API_KEY;
delete process.env.STRAND_ENV_FILE;
delete process.env.MCP_TOKEN;
export const canPay = !!key;
const token = uuid();
export function clean(value) {
  let text = String(value);
  for (const secret of [key, token]) if (secret) text = text.replaceAll(secret, "[redacted]");
  return text
    .replace(/(?<![\p{L}\p{N}_])sk[_-][\w-]{8,}/giu, "[redacted]")
    .replaceAll(root, "[project]")
    .replaceAll(process.env.HOME || "/nonexistent/", "[home]");
}
export class Blocked extends Error {}
export const usage = {
  model: 0,
  judge: 0,
  modelTokens: 0,
  judgeTokens: 0,
  missing: 0,
  inputTokens: 0,
  outputTokens: 0,
};
export const limits = {
  calls: Number(process.env.EVAL_CALLS || 360),
  tokens: Number(process.env.EVAL_TOKENS || 450000),
};
for (const value of Object.values(limits)) assert(Number.isSafeInteger(value) && value > 0);
export function focusedLimits(id, budget) {
  // The D1/D5 pair and the two-turn refusal/recovery scenario each send two prompts.
  const prompts = !id || id === "G4" ? 2 : 1;
  return {
    calls: Math.min(budget.calls, prompts * 6),
    tokens: Math.min(budget.tokens, prompts * 9000),
  };
}
if (focused) Object.assign(limits, focusedLimits(focusId, limits));
export async function infer(kind, body) {
  if (!key) throw new Blocked("No live credentials");
  if (focused) {
    if (kind !== "model" || usage.missing) throw new Blocked("Focused run requires metered model calls only");
    if (Buffer.byteLength(JSON.stringify(body)) > 16000) throw new Blocked("Focused request size exceeded");
    body = { ...body, max_tokens: Math.min(body.max_tokens || 2048, 2048) };
  }
  if (usage.model + usage.judge >= limits.calls || usage.modelTokens + usage.judgeTokens >= limits.tokens)
    throw new Blocked("Evaluation budget reached");
  usage[kind]++;
  const response = await fetch("https://api.sarvam.ai/v2/chat/completions", {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({
      ...body,
      model: kind === "judge" ? judgeModel : process.env.EVAL_MODEL || body.model,
    }),
    signal: AbortSignal.timeout(58000),
  });
  if (!response.ok) throw new Blocked("Provider HTTP " + response.status);
  const data = await response.json();
  usage.inputTokens += data.usage?.prompt_tokens || 0;
  usage.outputTokens += data.usage?.completion_tokens || 0;
  if (data.usage?.total_tokens) usage[kind + "Tokens"] += data.usage.total_tokens;
  else usage.missing++;
  return data;
}
export const exec = (program, args, opts = {}) => {
  const r = spawnSync(program, args, { encoding: "utf8", timeout: 120000, maxBuffer: 8000000, ...opts });
  if (r.error || r.status !== 0)
    throw new Error(clean(r.error || r.stderr?.slice(-500) || r.stdout?.slice(-500) || "Command failed"));
  return r.stdout.trim();
};
export function fixtures(cwd, ...args) {
  return exec(python, [path.resolve("frontend/eval/fixtures.py"), ...args], { cwd });
}
export async function until(f, seconds = 12) {
  const end = Date.now() + seconds * 1000;
  do {
    const v = await f();
    if (v) return v;
    await sleep(100);
  } while (Date.now() < end);
  throw new Error("Timed out after " + seconds + "s");
}
async function port() {
  const s = http.createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = s.address().port;
  s.close();
  return p;
}
const children = new Set();
function start(program, args, env, cwd) {
  const p = spawn(program, args, { cwd, env: { ...process.env, ...env }, stdio: "ignore" });
  p.on("error", () => children.delete(p));
  children.add(p);
  p.once("exit", () => children.delete(p));
  return p;
}
process.on("exit", () => {
  for (const child of children) child.kill("SIGKILL");
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));
async function stop(p) {
  if (!p || !children.has(p)) return;
  const ended = once(p, "exit");
  p.kill("SIGKILL");
  await ended;
}
export const cp = () =>
  [
    path.resolve("target/test-classes"),
    path.resolve("target/classes"),
    fs.readFileSync("target/eval-cp", "utf8").trim(),
  ].join(path.delimiter);
export class Lab {
  constructor(tmp, live) {
    this.tmp = tmp;
    this.live = live;
    this.requests = [];
    this.dataset = path.join(tmp, "datasets");
    fs.mkdirSync(this.dataset, { recursive: true });
    this.base = path.join(this.dataset, "support.db");
    fixtures(tmp, "seed", this.base);
    this.token = uuid();
  }
  async start() {
    this.gateway = http.createServer(async (req, res) => {
      if (req.headers["x-test-token"] !== token || req.url != "/v2/chat/completions") {
        res.writeHead(403).end();
        return;
      }
      try {
        let raw = "";
        for await (const b of req) raw += b;
        const body = JSON.parse(raw);
        this.requests.push(body.messages.filter((m) => m.role === "user").map((m) => m.content));
        const reply = this.live ? await infer("model", body) : await this.simulate(body);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
      } catch (e) {
        this.fault = e;
        res.writeHead(503).end();
      }
    });
    this.gateway.listen(0, "127.0.0.1");
    await once(this.gateway, "listening");
    const mcp = await port();
    this.port = await port();
    this.url = "http://127.0.0.1:" + this.port;
    this.env = {
      MCP_PORT: String(mcp),
      MCP_URL: "http://127.0.0.1:" + mcp + "/mcp",
      DATASET_ROOT: this.dataset,
      MCP_TOKEN: this.token,
      RUN_DB: path.join(this.tmp, "history.db"),
      EVAL_TOKEN: token,
      EVAL_TIMEOUT_MS: this.live ? "60000" : "3000",
      EVAL_PROVIDER_PORT: String(this.gateway.address().port),
    };
    this.mcp = start(python, [path.resolve("mcp_server/server.py")], this.env, this.tmp);
    await this.ready(this.mcp, this.env.MCP_URL);
    await this.restart();
    return this;
  }
  async ready(child, url) {
    await until(async () => {
      if (!children.has(child)) throw new Blocked("Service failed to start: " + url);
      return fetch(url, { signal: AbortSignal.timeout(1000) })
        .then((r) => r.ok || r.status === 406)
        .catch(() => false);
    }, 25);
  }
  async restart(compact = 8000) {
    await stop(this.server);
    this.server = start(
      "java",
      [
        "-cp",
        cp(),
        "app.EvaluationServer",
        "--server.address=127.0.0.1",
        "--server.port=" + this.port,
        "--COMPACT_TOKENS=" + compact,
        "--MODEL_LIMIT=2",
        // Reserve synthesis for each prompt before the shared evaluation cap is hit.
        ...(focused ? ["--MAX_MODEL_CALLS=6"] : []),
      ],
      this.env,
      this.tmp,
    );
    await this.ready(this.server, this.url + "/api/datasets");
  }
  async close() {
    await stop(this.server);
    await stop(this.mcp);
    this.gateway?.closeAllConnections();
    this.gateway?.close();
  }
  async api(route, obj) {
    const response = await fetch(this.url + "/api/" + route, {
      signal: AbortSignal.timeout(12000),
      ...(obj
        ? {
            method: "POST",
            ...(obj instanceof FormData
              ? { body: obj }
              : { headers: { "content-type": "application/json" }, body: JSON.stringify(obj) }),
          }
        : {}),
    });
    if (!response.ok) throw Error(route + " HTTP " + response.status);
    return response.json();
  }
  async upload(file) {
    const data = new FormData();
    data.set("file", new Blob([fs.readFileSync(file)]), path.basename(file));
    return (await this.api("datasets", data)).id;
  }
  async chat(dataset = "support") {
    return (await this.api("datasets/" + dataset + "/chats", {})).chatId;
  }
  save(chatId, question) {
    return this.api("questions", { chatId, question });
  }
  submit(chatId, question, requestId = uuid()) {
    return this.api("runs", { chatId, question, requestId, source: "WEB" });
  }
  snap(id) {
    return this.api("runs/" + id + "/snapshot");
  }
  // Evaluation fixtures are small, local and mutated only between turns. A dataset
  // ID alone survives replacement and cannot prove that earlier results still apply.
  async fixtureVersion(chatId) {
    const binding = (await this.api("bindings")).find((b) => b.chatId === chatId);
    const id = binding?.datasetId;
    if (!id || !/^[\w-]+$/.test(id)) return;
    const file = path.join(this.dataset, id + ".db");
    if (!fs.existsSync(file) || fs.existsSync(file + "-wal") || fs.existsSync(file + "-journal")) return;
    return id + "/" + createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  }
  async done(id, reply) {
    let answered = false;
    return until(
      async () => {
        const s = await this.snap(id);
        if (s.pending && reply && !answered) {
          answered = true;
          await this.api("runs/" + id + "/reply", { callId: s.pending.callId, answer: reply });
          return;
        }
        if (["QUEUED", "RUNNING"].includes(s.run.status)) return;
        if (this.live && s.run.status === "COMPLETED" && !s.run.savedQuestionId)
          s.fixtureVersion = await this.fixtureVersion(s.run.chatId);
        return s;
      },
      this.live ? 135 : 15,
    );
  }
  async cli(saved, key = uuid(), reply = "") {
    const p = spawn("java", ["-cp", cp(), "app.RunQuestion", saved, key], {
      env: { ...process.env, CHAT_URL: this.url },
      timeout: this.live ? 130000 : 18000,
    });
    children.add(p);
    p.stdin.on("error", () => {});
    let trace = "",
      text = "";
    p.stderr.on("data", (b) => (trace += b));
    p.stdout.on("data", (b) => (text += b));
    const closed = once(p, "close");
    p.once("close", () => children.delete(p));
    // A callback can answer from another client while this one's stdin stays open.
    if (typeof reply === "function") {
      try {
        await reply(() => trace);
      } catch (e) {
        p.kill();
        throw e;
      }
    } else p.stdin.end(reply);
    const [code] = await closed;
    const id = trace.match(/Run: ([0-9a-f-]+)/)?.[1];
    if (!id) throw Error("CLI failed before receiving run ID");
    return { id, key, text: text.trim(), code, snap: await this.snap(id), trace };
  }
}
