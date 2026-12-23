import fs from "node:fs";
import path from "node:path";
import { score, tally } from "./score.mjs";
import { groups, schema } from "./suite.mjs";
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const tag = (status) => '<span class="tag ' + esc(status) + '">' + esc(status) + "</span>";
const pct = (t) => (t.pct == null ? "—" : t.pct + "%");
const count = (t) => t.passed + " / " + t.total;
const time = (ms) => (ms == null ? "—" : (ms / 1000).toFixed(1) + " s");
const nf = (n) => n.toLocaleString("en-US");
const css = fs.readFileSync(new URL("./report.css", import.meta.url), "utf8");
function previous(dir, d) {
  const root = path.dirname(dir);
  for (const id of fs
    .readdirSync(root)
    .filter((x) => /^[0-9TZ-]+$/.test(x) && x < d.id)
    .sort()
    .reverse()) {
    const f = path.join(root, id, "metrics.json");
    if (!fs.existsSync(f)) continue;
    let m;
    try {
      m = read(f);
    } catch {
      continue;
    }
    if (
      m?.complete &&
      m.id === id &&
      Array.isArray(m.scenarios) &&
      m.functional &&
      m.correctness &&
      m.completion &&
      m.grounding &&
      m.mode === d.mode &&
      m.focusId === d.focusId &&
      m.seed === d.seed &&
      m.repeats === d.repeats &&
      m.schema === d.schema &&
      m.judgeModel === d.judgeModel
    )
      return m;
  }
}
function step(s) {
  const trace = (s.trace || [])
    .map(
      (t) =>
        "<div>" +
        tag(t.status) +
        esc(t.name) +
        " · " +
        esc(time(t.ms)) +
        (t.input || t.output ? "<pre>" + esc([t.input, t.output].join("\n")) + "</pre>" : "") +
        "</div>",
    )
    .join("");
  return (
    '<div class="step">' +
    tag(s.status) +
    '<span class="label">' +
    esc(s.label) +
    "</span>" +
    (s.runId ? "<p>Run <code>" + esc(s.runId) + "</code> · " + time(s.ms) + "</p>" : "") +
    (s.savedQuestionId ? "<p>Saved question <code>" + esc(s.savedQuestionId) + "</code></p>" : "") +
    (s.evidenceRunId
      ? "<p>" +
        esc(s.dimension || "Judge") +
        " · evidence <code>" +
        esc([s.evidenceRunId, ...(s.priorRunIds || [])].join(", ")) +
        "</code></p>"
      : "") +
    (s.judgeSubmitted === false ? "<p>Judge request was not sent.</p>" : "") +
    (s.controlEvidence ? "<pre>" + esc(JSON.stringify(s.controlEvidence)) + "</pre>" : "") +
    (s.expected ? "<p><b>Reference</b> · " + esc(s.expected) + "</p>" : "") +
    (s.detail
      ? "<p>" +
        (s.reviewSource
          ? esc(s.reviewSource) + " check · "
          : s.judge
            ? "Judge " + esc(s.judge) + " · "
            : "") +
        esc(s.detail) +
        "</p>"
      : "") +
    (s.raw ? "<p>Rechecked · original " + esc(s.raw.status) + " · " + esc(s.raw.detail) + "</p>" : "") +
    (s.answer ? "<details><summary>Response</summary><pre>" + esc(s.answer) + "</pre></details>" : "") +
    (trace
      ? "<details><summary>Model and tool trace · " +
        s.trace.length +
        " entries</summary>" +
        trace +
        "</details>"
      : "") +
    "</div>"
  );
}
function renderAttempt(r, dir) {
  const shots = r.images
    .map((file) => {
      if (!/^[a-z0-9-]+\.jpg$/i.test(file)) throw Error("Invalid screenshot path");
      const img = fs.readFileSync(path.join(dir, file)).toString("base64");
      return (
        '<button class="image"><img alt="' +
        esc(file) +
        '" loading="lazy" src="data:image/jpeg;base64,' +
        img +
        '">' +
        esc(file.split("-").at(-1).replace(".jpg", "")) +
        "</button>"
      );
    })
    .join("");
  const u = r.usage;
  return (
    '<details class="attempt" ' +
    (r.status === "PASS" ? "" : "open") +
    "><summary>" +
    tag(r.status) +
    esc(r.variant) +
    " · <small>" +
    time(r.ms) +
    (u && u.model + u.judge
      ? " · " +
        u.model +
        " model calls · " +
        u.judge +
        " judge calls · " +
        nf(u.modelTokens + u.judgeTokens) +
        " tokens"
      : "") +
    "</small></summary>" +
    (shots ? '<div class="shots">' + shots + "</div>" : "") +
    r.steps.map(step).join("") +
    "</details>"
  );
}
const card = (label, value, detail) =>
  '<div class="card"><small>' +
  esc(label) +
  "</small><strong>" +
  esc(value) +
  "</strong><span>" +
  esc(detail) +
  "</span></div>";
const dimensionCard = (label, t, unit) =>
  card(
    label,
    t.tested ? pct(t) : "Untested",
    t.total
      ? count(t) + " " + unit + (t.tested < t.total ? " · " + (t.total - t.tested) + " untested" : "")
      : "Outside this run",
  );
const order = { FAIL: 0, REVIEW: 1, BLOCKED: 2, "NOT RUN": 3, PASS: 4 };
function issueText(s) {
  const step = s.issue;
  const stalled = s.attempts.flatMap((a) => a.steps).find((t) => t.runId && t.status === "FAIL");
  if (stalled?.detail?.startsWith("WAITING_FOR_USER")) return "Stopped for clarification · " + stalled.answer;
  if (stalled) return stalled.answer || stalled.detail;
  if (step?.label === "Explicit preference stored")
    return "No saved formatting default on at least one attempt.";
  if (step?.judge || step?.label === "Execution stopped") return step.detail;
  return step?.detail || step?.label || "Missing required evidence";
}
const reproduce = {
  M1: "Ask about average response time. Choose first human, exclude unanswered, then narrow to Returns.",
  M2: "Set a two-decimal default. Request whole seconds once. Repeat the Orders mean without a format.",
  M3: "Set one decimal in A and three in B. Alternate the same question across both chats.",
  M4: "Confirm the meaning and format, exceed the compaction threshold, restart and ask for Orders.",
  M5: "Save the follow-up after the initial SLA table. Add 20 misses and rerun the saved ID via CLI.",
  M6: "Change human to bot once, then permanently. Compare saved runs before and after the change.",
  D1: "Run the baseline and a paraphrase, then repeat with delays 299, 300, 301, NULL and 600.",
  D3: "Upload the e-commerce database, inspect its schema, ask for paid category totals and refresh.",
  D4: "Upload shuffled tickets with team_name and human_delay_s. Repeat the support question.",
  D6: "Start from clean copies. Add 20 misses, 20 hits or 20 unrelated rows. Rerun each saved question.",
  D7: "Request only queues below 90%, then repeat with long queue labels and reordered fields.",
  G1: "Ask for Australia's capital on commerce data. Require a dataset-specific refusal.",
  G2: "Repeat the same question on places. Verify Canberra against a returned row.",
  G3: "Ask for the paid purchase count and capital together. Expect four paid purchases without a capital.",
  G4: "After a refusal, ask for all purchases in the same chat. Verify the count of five.",
  U1: "Submit, inspect while the model is held, release, save and rerun.",
  U2: "Reload during a tool, again at clarification and after replying. Attempt a duplicate reply.",
  U3: "Submit in one tab, try a second tab in that chat and start a separate chat plus a saved CLI run.",
  U4: "Delay chat bindings. Submit on support and delay the acknowledgement. Switch to e-commerce, open its schema, then release the acknowledgement.",
  U5: "Check invalid uploads and settings changes. Update a matching file, verify 1,200 tickets become 1,220 with both results intact after restart, then add an independent copy.",
  U6: "Inject HTTP 500, missing table, model timeout and lost acknowledgement. Retry the identical payload.",
  U7: "Save the support answer. Close the browser, append 20 misses, run the CLI twice with one UUID and inspect history after restart.",
  U8: "Using only the keyboard, send a wide table request twice rapidly. Inspect SQL and the rightmost column.",
  U9: "Replay the seed shown under Run details. Each step records the action prefix.",
};
function comparison(previous, current, model) {
  if (!previous) return "";
  const changed = current.scenarios.filter(
    (s) => previous.scenarios.find((p) => p.id === s.id)?.status !== s.status,
  );
  const delta = (t, u) => pct(t) + " → " + pct(u);
  const areas = Object.entries(current.byGroup).filter(([g, t]) => previous.byGroup[g]?.pct !== t.pct);
  return (
    '<section class="section method"><h2>Changes since the previous run</h2><p>' +
    esc(previous.model) +
    " → " +
    esc(model) +
    " · " +
    changed.length +
    " changed scenarios</p><p>" +
    (areas.map(([g, t]) => esc(g) + " " + delta(previous.byGroup[g], t)).join(" · ") ||
      "No area scores changed.") +
    "</p><p>Judge acceptance " +
    delta(previous.graded, current.graded) +
    " · median " +
    time(previous.medianMs) +
    " → " +
    time(current.medianMs) +
    " · p95 " +
    time(previous.p95Ms) +
    " → " +
    time(current.p95Ms) +
    "</p></section>"
  );
}
function focusedChecks(dir) {
  const file = path.join(dir, "focused.json");
  if (!fs.existsSync(file)) return "";
  const record = read(file);
  const rows = record.checks
    .map((r) => {
      const passed = r.steps.length && r.steps.every((s) => s.status === "PASS");
      return (
        '<details class="attempt"><summary>' +
        tag(r.status || (passed ? "PASS" : "FAIL")) +
        esc(r.id) +
        " · " +
        esc(r.steps[0]?.label) +
        "</summary>" +
        r.steps.map(step).join("") +
        "</details>"
      );
    })
    .join("");
  return (
    '<section class="section method" id="focused"><h2>Focused retests after fixes</h2><p>Revision <code>' +
    esc(record.revision) +
    "</code> · " +
    esc(record.usage.model) +
    " additional model calls · " +
    esc(record.usage.modelTokens) +
    " tokens. Each retest covers the affected step. The original full-run scores above stay unchanged.</p>" +
    (record.note ? "<p>" + esc(record.note) + "</p>" : "") +
    rows +
    "</section>"
  );
}
export function report(dir) {
  const d = read(path.join(dir, "results.json"));
  if (d.schema == null) throw Error("Missing evaluation version");
  const auditPath = path.join(dir, "reviews.json");
  const audit = fs.existsSync(auditPath) ? read(auditPath) : null;
  const { items, metrics: m } = score(d, audit);
  const previousRun = previous(dir, d);
  const { overall: o, critical: k, attempts: a, graded: g } = m;
  const u = audit?.usage || d.usage;
  const focused = d.mode === "focused";
  const flag =
    d.mode === "offline" ? " --offline" : focused ? " --focused" + (d.focusId ? "=" + d.focusId : "") : "";
  const title = focused
    ? "Focused live checks"
    : d.mode === "offline"
      ? "Offline regression tests"
      : "Chatbot evaluation";
  const badge = !m.complete
    ? "INCOMPLETE"
    : focused
      ? "FOCUSED ONLY"
      : d.mode === "offline"
        ? "OFFLINE ONLY"
        : "RELEASE BLOCKED";
  const cards = [
    dimensionCard("Functional checks", m.functional, "offline scenarios"),
    dimensionCard("Live completion", m.completion, "turns completed"),
    dimensionCard("Answer correctness", m.correctness, "turns passed"),
    dimensionCard("Grounding", m.grounding, "scope checks passed"),
  ].join("");
  const original = audit ? score(d).metrics : null;
  const compare = previousRun
    ? "Previous run " + previousRun.id + " · " + pct(previousRun.overall) + " → " + pct(o) + " passed"
    : "First comparable run";
  const prior = (id) => previousRun?.scenarios.find((s) => s.id === id)?.status;
  const delta = (id) =>
    prior(id) && prior(id) !== items.find((s) => s.id === id).status ? " · was " + prior(id) : "";
  const sorted = [...items].sort(
    (a, b) => order[a.status] - order[b.status] || a.priority.localeCompare(b.priority),
  );
  const top = sorted
    .filter((s) => s.status !== "PASS")
    .slice(0, 5)
    .map(
      (s) =>
        '<a class="issue" href="#' +
        s.id +
        '"><span class="tag ' +
        s.status +
        '">' +
        s.id +
        "</span><div><b>" +
        esc(s.title) +
        "</b><small>" +
        esc(issueText(s)?.slice(0, 104)) +
        "</small></div></a>",
    )
    .join("");
  const cases = sorted
    .map(
      (s) =>
        '<details class="case" id="' +
        s.id +
        '" data-status="' +
        s.status +
        '" data-group="' +
        s.id[0] +
        '"><summary><b>' +
        s.id +
        "</b><div><b>" +
        esc(s.title) +
        "</b><small>" +
        esc(s.group) +
        " · " +
        s.priority +
        (s.mixed ? " · mixed results" : "") +
        delta(s.id) +
        "</small></div><small>" +
        count(tally(s.attempts)) +
        " passed</small>" +
        tag(s.status) +
        "</summary>" +
        (!focused && reproduce[s.id] ? '<p class="replay">' + esc(reproduce[s.id]) + "</p>" : "") +
        s.attempts.map((a) => renderAttempt(a, dir)).join("") +
        "</details>",
    )
    .join("");
  const bars = Object.entries(m.byGroup)
    .map(
      ([name, t]) =>
        '<div class="bar"><span>' +
        esc(name) +
        '</span><div class="track"><i style="width:' +
        t.pct +
        '%"></i></div><strong>' +
        t.passed +
        "/" +
        t.total +
        "</strong></div>",
    )
    .join("");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
 <title>Strand · Evaluation ${esc(d.id)}</title><style>${css}</style></head>
 <body><main><header><div class="brand">Strand &nbsp; / &nbsp; Evaluation</div><small>${esc(d.started.slice(0, 16).replace("T", " "))} UTC · ${esc(d.mode)} · ${esc(d.revision)}</small></header>
 <div class="title"><div><h1>${title}</h1><p class="muted">${esc(compare)}</p></div>
 ${m.ready ? tag("PASS") : '<span class="tag ' + (m.complete && d.mode !== "full" ? "REVIEW" : "FAIL") + '">' + badge + "</span>"}</div>
 <div class="grid">${cards}</div>
 ${focused ? '<p class="explain">One attempt per selected scenario. Local fixture checks only. Inspect free-form explanations in the response. No judge calls. Only a full run can clear release.</p>' : ""}
 ${original ? '<p class="explain"><b>Reviewed baseline</b> · Before rechecks, ' + count(original.overall) + " scenarios passed and the judge accepted " + count(original.graded) + ' answers. <a href="#method">See review details</a></p>' : ""}
 <p class="explain">${count(o)} scenarios passed · ${count(k)} required · ${count(a)} attempts · ${o.failed} failed · ${o.review} to review · ${o.blocked} blocked · ${o.skipped} not run.
 ${d.mode === "full" ? "Judge acceptance " + (g.total ? count(g) + " submitted answers (" + pct(g) + ")." : "untested.") : ""}
 A scenario passes only when every required attempt passes.</p>
 ${d.errors?.length ? "<pre>" + esc(d.errors.join("\n")) + "</pre>" : ""}
 <div class="columns"><div class="section"><h2>Passes by area</h2>${bars}</div><div class="section"><h2>Investigate first</h2>${top || "<p>All scheduled checks passed.</p>"}</div></div>
 ${focusedChecks(dir)}
 ${comparison(previousRun, m, d.model)}
 <div class="toolbar"><h2>Scenario evidence</h2><select id="status" aria-label="Status"><option value="">Every status</option><option>FAIL</option><option>REVIEW</option><option>BLOCKED</option><option>NOT RUN</option><option>PASS</option></select>
 <select id="area" aria-label="Area"><option value="">Every area</option>${Object.entries(groups)
   .filter(([, g]) => m.byGroup[g])
   .map(([k, v]) => '<option value="' + k + '">' + esc(v) + "</option>")
   .join("")}</select>
 <input type="search" aria-label="Search scenarios" placeholder="Find a test or trace" id="search"></div>
 <p class="explain" id="count" aria-live="polite"></p>${cases}
 <section id="method" class="section method"><h2>Run details</h2>
 <p><b>Coverage</b> · ${esc(d.mode)} · seed ${d.seed} · ${focused ? esc(items.map((s) => s.id).join(" and ")) : "desktop 1280 × 850 · mobile 390 × 844"}. Each attempt uses isolated synthetic data or a fresh chat.</p>
 ${focused ? "<p>Live inference through HTTP, Java, ADK, SQLite and Python MCP. No browser or paid judge. Stop before the next request at " + nf(d.limits.tokens) + " reported tokens.</p>" : "<p>Browser controls use scripted model replies with the real Java service, ADK, SQLite and Python MCP. D3 and U7 exercise real inference in Chrome. Offline runs omit live scenarios.</p>"}
 <p><b>Live model</b> · ${esc(d.model)} · ${u.model} calls · ${nf(u.modelTokens)} reported tokens. <b>Judge</b> · ${esc(d.judgeModel)} · ${u.judge} calls · ${nf(u.judgeTokens)} reported tokens.</p>
 <p>Live run time from submission to observed completion, including tool and clarification waits · median ${time(m.medianMs)} · p95 ${time(m.p95Ms)} · ${m.observed} run records. ${u.missing} responses without token counts.</p>
 <p>Functional coverage counts offline scenarios. Completion counts finished live turns. Correctness requires the applicable local checks and, in full mode, a matching calibrated grade. Missing turns stay in the denominator. Grounding measures only the paired G cases using the fixture, answer and returned rows. These checks cover specific examples.</p>
 <p>Judge acceptance includes only answers sent for grading, with malformed grades counted as unconfirmed. Calibration requests (${m.controlCalls}) are excluded. Model and judge may share biases. Deterministic checks can still fail an accepted answer.</p>
 <p>Run <code>./evaluate.sh${esc(flag)}</code> with the same seed, trial count (${d.repeats}) and model configuration. Compare with the previous complete run of the same mode, suite version, seed, trial count and judge. Checks stop within a journey when a prerequisite fails.</p>
 ${audit ? "<p><b>Evidence review</b> · " + esc(audit.note) + "</p>" : ""}
 <p>Suite ${schema} · App <code>${esc(d.appHash)}</code> · UI <code>${esc(d.uiHash)}</code> · run <code>${esc(d.id)}</code></p></section>
 <footer>Local evaluation · screenshots embedded · answers and traces truncated where appropriate</footer>
 </main><dialog><form method="dialog"><button>Close</button></form><img alt="Expanded evidence"></dialog>
 <script>
 const find=id=>document.getElementById(id),rows=[...document.querySelectorAll('.case')],controls=['status','area','search'].map(find);
 function filter(){const [s,a,t]=controls.map(x=>x.value);for(const r of rows)r.hidden=!!((s&&r.dataset.status!==s)||(a&&r.dataset.group!==a)||!r.textContent.toLowerCase().includes(t.toLowerCase()));find('count').textContent=rows.filter(r=>!r.hidden).length+' of '+rows.length+' scenarios'}
 controls.forEach(el=>el.addEventListener('input',filter));filter()
 for(const a of document.querySelectorAll('.issue'))a.onclick=()=>{controls.forEach(c=>c.value='');filter();find(a.hash.slice(1)).open=true}
 const modal=document.querySelector('dialog')
 for(const b of document.querySelectorAll('.image'))b.onclick=()=>{modal.querySelector('img').src=b.querySelector('img').src;modal.showModal()}
 </script></body></html>`;
  fs.writeFileSync(path.join(dir, "report.html"), html);
  Object.assign(m, {
    schema: d.schema,
    seed: d.seed,
    repeats: d.repeats,
    model: d.model,
    judgeModel: d.judgeModel,
    usage: u,
    comparedTo: previousRun?.id,
    original: original ? { overall: original.overall, graded: original.graded } : undefined,
  });
  fs.writeFileSync(path.join(dir, "metrics.json"), JSON.stringify(m, null, 2));
  console.log(
    count(o) +
      " scenarios passed · " +
      pct(o) +
      " · " +
      o.failed +
      " failed · " +
      o.review +
      " review · " +
      o.blocked +
      " blocked",
  );
  console.log("Report", path.join(dir, "report.html"));
  return m;
}
