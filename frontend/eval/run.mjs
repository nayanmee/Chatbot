import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { Suite, seed, repeats, focusCases, focusSelection, schema } from "./suite.mjs";
import {
  Lab,
  fixtures,
  exec,
  clean,
  canPay,
  usage,
  model,
  judgeModel,
  focused,
  focusId,
} from "./runtime.mjs";
import { liveCases, runData } from "./live.mjs";

const args = process.argv.slice(2);
if (
  (focused && args.includes("--offline")) ||
  args.filter((x) => x.startsWith("--focused")).length > 1 ||
  args.some(
    (x) =>
      !["--offline", "--focused", "--report"].includes(x) &&
      !Object.keys(focusCases).some((id) => x === "--focused=" + id) &&
      !/^--resume=[0-9TZ-]+$/.test(x),
  )
)
  throw Error(
    "Usage: ./evaluate.sh [--offline | --focused[=D1|D5|G1|G2|G3|G4]] [--resume=RUN_ID] [--report]",
  );
const offline = args.includes("--offline");
const resume = args.find((x) => x.startsWith("--resume="))?.split("=")[1];
const stamp = new Date().toISOString();
const id = resume || stamp.replace(/[:.]/g, "-");
const dir = path.resolve("evaluations", id);
const report = async () => {
  const metrics = (await import("./report.mjs")).report(dir);
  if (process.env.EVAL_OPEN === "1" && process.platform === "darwin")
    exec("open", [path.join(dir, "report.html")]);
  return metrics;
};
if (args.includes("--report")) {
  if (!resume) throw Error("Supply --resume=RUN_ID to render an existing report");
  await report();
  process.exit(0);
}
const digest = createHash("sha256");
for (const file of exec("git", [
  "ls-files",
  "--",
  "src/main",
  "mcp_server",
  "demo",
  "frontend/src",
  "pom.xml",
  "frontend/package-lock.json",
]).split("\n")) {
  if (fs.existsSync(file)) digest.update(file).update(fs.readFileSync(file));
}
const ui = createHash("sha256");
for (const file of [
  "main.tsx",
  "StrandArt.tsx",
  "Settings.tsx",
  "settings.css",
  "ExecutionTrace.tsx",
  "execution-trace.css",
  "ContextMeter.tsx",
  "style.css",
  "index.html",
  "vite.config.mjs",
])
  ui.update(fs.readFileSync("frontend/" + file));
const meta = {
  uiHash: ui.digest("hex").slice(0, 12),
  id,
  started: stamp,
  revision: exec("git", ["rev-parse", "--short", "HEAD"]),
  appHash: digest.digest("hex").slice(0, 12),
  mode: offline ? "offline" : focused ? "focused" : "full",
  focusId,
  schema,
};
const suite = new Suite(dir, meta);
if (resume) {
  if (fs.existsSync(path.join(dir, "reviews.json")))
    throw Error("Reviewed baseline is read-only. Use --report or start a new run.");
  const prior = JSON.parse(fs.readFileSync(path.join(dir, "results.json")));
  for (const [k, v] of Object.entries({
    appHash: meta.appHash,
    mode: meta.mode,
    focusId,
    model,
    judgeModel,
    repeats,
    seed,
    schema: meta.schema,
  }))
    if (prior[k] !== v) throw Error("Resume configuration changed: " + k);
  if (prior.uiHash !== meta.uiHash) throw Error("UI changed");
  suite.results = prior.results;
  suite.meta.started = prior.started;
  suite.calibrated = prior.results.some((r) => r.id === "J1" && r.status === "PASS");
  Object.assign(usage, prior.usage);
} else fs.mkdirSync(dir, { recursive: true });
const skip = (id, v) => suite.results.some((r) => r.id === id && r.variant === v);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fieldnote-"));
const withLab = async (name, live, fn) => {
  const temp = path.join(tmp, name);
  const lab = new Lab(temp, live);
  fixtures(temp, "prepare", path.join(temp, "inputs"), String(seed));
  try {
    await lab.start();
    await fn(lab);
  } finally {
    await lab.close();
  }
};
const errors = [];
async function stage(name, fn) {
  try {
    await fn();
  } catch (e) {
    errors.push(name + " — " + clean(e.message).slice(0, 350));
    console.error(errors.at(-1));
  }
}
console.log("Strand ·", id, meta.mode, meta.appHash);
suite.save();
try {
  let built = false;
  await stage("Build", async () => {
    exec("node", ["--test", "frontend/eval/score.test.mjs", "frontend/eval/scope.test.mjs"]);
    if (!focused) {
      if (!fs.existsSync("frontend/node_modules/.bin/vite")) exec("npm", ["--prefix", "frontend", "ci"]);
      exec("npm", ["--prefix", "frontend", "run", "build"]);
    }
    exec("mvn", ["-q", "test-compile", "dependency:build-classpath", "-Dmdep.outputFile=target/eval-cp"]);
    built = true;
  });
  if (focused) {
    if (!canPay) errors.push("Set SARVAM_API_KEY or SARVAM_ENV_FILE to enable focused live checks");
    else if (built)
      await stage("Focused", () =>
        withLab("agent", true, async (lab) => {
          for (const id of focusSelection(focusId)) {
            await suite.run(id, "live 1", (c) => runData(lab, c, id, true));
            if (lab.fault) break;
          }
        }),
      );
  } else if (!offline) {
    if (canPay) {
      if (!skip("J1", "controls")) await suite.calibrate();
      if (built)
        await stage("Live", () => withLab("agent", true, (lab) => liveCases(suite, lab, () => true)));
    } else errors.push("Set SARVAM_API_KEY or SARVAM_ENV_FILE to enable live tests");
  }
  if (!focused) await stage("Local gates", async () => (await import("./gates.mjs")).gates(suite, built));
  if (built && !focused) {
    await stage("Waterfall", () => exec("node", ["frontend/eval/waterfall.test.mjs"]));
    await stage("Browser", async () => {
      const { browserCases } = await import("./browser.mjs");
      await browserCases(suite, withLab, skip, stage);
    });
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  suite.meta.errors = errors;
  suite.meta.finished = new Date().toISOString();
  suite.save();
}
const metrics = await report();
if (
  !metrics.complete ||
  metrics.critical.total !== metrics.critical.passed ||
  (meta.mode === "full" && !metrics.ready)
)
  process.exitCode = 1;
