// A clean build with no local databases, no developer .env and no paid requests.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Blocked, exec } from "./runtime.mjs";

export async function packaging(c) {
  try {
    exec("docker", ["compose", "version"], { timeout: 10000 });
    exec("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: 15000 });
  } catch {
    throw new Blocked("Docker Compose and a running local engine are required for the startup test.");
  }

  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fieldnote-checkout-"));
  const project = "fieldnote-test-" + randomUUID();
  const env = { ...process.env, SARVAM_API_KEY: "", FIELDNOTE_PORT: "0" };
  for (const k of Object.keys(env)) if (k.startsWith("COMPOSE_")) delete env[k];
  const compose = (...args) =>
    exec("docker", ["compose", "-p", project, "-f", "compose.yaml", ...args], {
      cwd,
      env,
      timeout: args[0] === "up" ? 900000 : 60000,
    });
  const python = (...args) => compose("exec", "-T", "backend", "python3", ...args);
  const query = (sql) =>
    python(
      "-c",
      "import sqlite3,sys; db=sqlite3.connect('/data/datasets/support.db'); print(db.execute(sys.argv[1]).fetchone()[0]);db.commit()",
      sql,
    );
  const get = async (route) => {
    const host = compose("port", "backend", "8080");
    if (!/^127\.0\.0\.1:\d+$/.test(host)) throw Error("Expected a loopback-only port");
    const result = await fetch("http://" + host + route, {
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!result.ok) throw Error("HTTP " + result.status + " on " + route);
    return result;
  };
  let started = false;
  try {
    // Copy tracked sources (including uncommitted changes) without Git metadata.
    for (const file of exec("git", ["ls-files", "-z"]).split("\0").filter(Boolean)) {
      const dest = path.join(cwd, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file, dest);
    }
    if (!fs.existsSync(path.join(cwd, "compose.yaml"))) throw new Blocked("No tracked Compose definition");
    started = true;
    compose("up", "--build", "--wait", "--wait-timeout", "120");
    const html = await (await get("/")).text();
    const js = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    c.check("Built client served on loopback", !!js && (await (await get(js)).text()).length > 0);
    const key = await (await get("/api/settings/api-key")).json();
    c.check("Clean install starts without credentials", key.configured === false && key.source === "none");
    const schema = await (await get("/api/datasets/support/schema")).json();
    c.check(
      "Discover support columns",
      schema.some((col) => col.tableName === "conversations" && col.name === "queue"),
    );
    const count = () =>
      python(
        "-c",
        `
import json, urllib.request
from pathlib import Path
body = dict(jsonrpc="2.0", id=1, method="tools/call", params=dict(name="execute_readonly_sql",
            arguments=dict(basis="specified", sql="SELECT count(*) FROM conversations")))
req = urllib.request.Request("http://mcp:8787/mcp", data=json.dumps(body).encode(), headers={
    "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
    "X-Service-Token": Path("/run/fieldnote/mcp-token").read_text(), "X-Dataset-ID": "support"})
response = json.load(urllib.request.urlopen(req, timeout=5))
if "error" in response or response["result"].get("isError"):
    raise RuntimeError("MCP rejected the startup count query")
print(json.loads(response["result"]["content"][0]["text"])["rows"][0][0])
`,
      );
    const isolated = compose(
      "exec",
      "-T",
      "mcp",
      "python3",
      "-c",
      `
import os
assert 'SARVAM_API_KEY' not in os.environ and not os.path.exists('/data/state/runs.db')
assert os.statvfs('/data/datasets').f_flag & os.ST_RDONLY
print('ok')
`,
    );
    c.check("MCP sees read-only datasets without model credentials or history", isolated === "ok");
    c.check("First boot seeds 1,200 rows", count() === "1200");
    // Rename one fixture identifier. Running seed again would insert the original ID.
    query("UPDATE conversations SET id='seed-probe' WHERE id='Returns-0' RETURNING id");
    python("demo/support.py", "batch", "/data/datasets/support.db");
    const saved = python(
      "-c",
      `
import json, urllib.request, uuid
body = json.dumps(dict(chatId=str(uuid.uuid4()),question="Count rows")).encode()
req = urllib.request.Request("http://127.0.0.1:8080/api/questions", data=body, headers={"Content-Type":"application/json"})
print(json.load(urllib.request.urlopen(req, timeout=5))["id"])
`,
    );
    compose("up", "--wait", "--force-recreate", "--wait-timeout", "120");
    const after = count();
    c.check(
      "Recreation preserves the batch without reseeding",
      after === "1220" && query("SELECT count(*) FROM conversations WHERE id='seed-probe'") === "1",
      after + " rows",
    );
    const history = await (await get("/api/questions")).json();
    c.check(
      "Saved question survives container recreation",
      history.some((q) => q.id === saved),
    );
  } finally {
    try {
      if (started) compose("down", "--volumes", "--rmi", "local", "--timeout", "5");
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }
}
