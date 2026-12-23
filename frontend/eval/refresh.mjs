import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fixtures } from "./runtime.mjs";
import { output, sql, tool } from "./scripted.mjs";

// Only the provider is scripted. Each replacement goes through the same
// revision-checked multipart upload as the UI, never directly to the active DB.
export async function refresh(c, lab) {
  if (lab.live) throw Error("Refresh replay requires the offline transport");
  const file = path.join(lab.tmp, "inputs", "weights.db");
  const id = await lab.upload(file);
  const chatId = await lab.chat(id);
  const route = "datasets/" + id;
  let current = (await lab.api("datasets")).find((d) => d.id === id);
  async function replace(kind, expected) {
    const rows = fixtures(lab.tmp, "mutate", file, kind);
    const data = new FormData();
    data.set("revision", current.revision);
    data.set("file", new Blob([fs.readFileSync(file)]), path.basename(file));
    const updated = await lab.api(route + "/update", data);
    const columns = (await lab.api(route + "/schema")).map((column) => column.name).sort();
    c.check(
      "Replace two values on the same dataset · " + kind,
      rows === "2" && updated.id === id && updated.revision !== current.revision &&
        isDeepStrictEqual(columns, ["gross_kg", "id", expected].sort()),
    );
    current = updated;
  }

  const first = "What is the average shipment weight in kilograms?";
  const follow = "Recalculate the mean from my first question and include the row count.";
  const later = "What is the highest gross weight?";
  const describe = () => tool("describe_table", { table: "weighings" });
  const measure = (name) => "SELECT count(*), avg(" + name + ") FROM weighings";
  const answer = (kg) => kg + " kg across 2 rows.";
  const replies = [], contexts = [];
  const original = lab.simulate;
  lab.simulate = (body) => {
    if (!replies.length) throw Error("Unexpected provider request during dataset refresh");
    contexts.push(JSON.stringify(body.messages.filter((m) => m.role !== "system")));
    return output(body, replies.shift());
  };
  const query = (s) => s.trace.filter((t) => t.name === "execute_readonly_sql");
  const verified = (s, field, kg) => {
    const [read, extra] = query(s);
    return !extra && read?.status === "COMPLETED" && read.input.includes(measure(field)) &&
      read.output.includes("[[2, " + kg + ".0]]") && s.run.status === "COMPLETED" &&
      s.run.answer === answer(kg);
  };
  async function turn(question, statement, content, basis = "specified") {
    replies.push(sql(statement, basis), { content });
    const s = await lab.done((await lab.submit(chatId, question)).id);
    if (s.run.answer !== content || replies.length) throw Error("Unexpected setup answer for " + question);
    return s;
  }

  try {
    replies.push(describe(), tool("ask_user", { question: "Which weight?", options: ["net_kg", "gross_kg"] }));
    const start = await lab.done((await lab.submit(chatId, first)).id);
    c.check("Choose a weight before reading rows", start.pending?.options.includes("net_kg") && !query(start).length);
    replies.push(sql(measure("net_kg"), "confirmed"), { content: answer(10) });
    const baseline = await lab.done(start.run.id, "Use net_kg");
    c.check("Original confirmed metric averages 10 kg over two rows", verified(baseline, "net_kg", 10));

    const intervening = [
      ["How many weighings?", "count(*)", "2"],
      ["Smallest shipment ID?", "min(id)", "1"],
      ["Largest shipment ID?", "max(id)", "2"],
      ["Total gross weight?", "sum(gross_kg)", "30"],
      ["Smallest gross weight?", "min(gross_kg)", "12"],
    ];
    for (const [prompt, expression, value] of intervening)
      await turn(prompt, "SELECT " + expression + " FROM weighings", value);
    const source = await turn(follow, measure("net_kg"), answer(10), "confirmed");
    await turn(later, "SELECT max(gross_kg) FROM weighings", "18");
    const saved = await lab.api("questions", { chatId, question: follow, runId: source.run.id });
    const intent = (prompt) => prompt.includes(first) && prompt.includes("Use net_kg") &&
      intervening.every(([question]) => prompt.includes(question)) && prompt.includes(follow) &&
      !prompt.includes(later) && !prompt.includes(answer(10)) && !prompt.includes(answer(7));

    await replace("weights", "net_kg");
    const index = contexts.length;
    replies.push(sql(measure("net_kg"), "confirmed"), { content: answer(7) });
    const fresh = await lab.cli(saved.id);
    c.observe(fresh.snap);
    c.check("Saved context retains the first request through five intervening turns, without later turns or answers",
      intent(contexts[index]));
    c.check("CLI recomputes 7 kg with the same row count", fresh.code === 0 && fresh.text === answer(7) &&
      fresh.snap.run.savedQuestionId === saved.id && verified(fresh.snap, "net_kg", 7));

    await replace("rename-weight", "contents_kg");
    const rerun = async () => lab.done((await lab.api("runs", {
      source: "WEB", savedQuestionId: saved.id, requestId: randomUUID(),
    })).id);
    // A stale plan and stale draft must not publish the previous answer on a failed read.
    replies.push(sql(measure("net_kg"), "confirmed"), { content: answer(7) });
    const stale = await rerun();
    c.observe(stale);
    const [failed] = query(stale);
    c.check("Removed confirmed column cannot turn a failed query into a stale answer",
      failed?.status === "FAILED" && /no such column.*net_kg/i.test(failed.output) &&
        /verify/i.test(stale.run.answer) && !/\d/.test(stale.run.answer), stale.run.answer);

    const next = contexts.length;
    const options = ["contents_kg", "gross_kg"];
    replies.push(describe(), tool("ask_user", { question: "What replaces net_kg?", options }));
    const paused = await rerun();
    c.check("Saved rerun discovers the replacement and pauses before reading a different measure",
      intent(contexts[next]) && !query(paused).length && isDeepStrictEqual(paused.pending?.options, options) &&
        paused.trace.some((t) => t.name === "describe_table" && t.output.includes("contents_kg") &&
          !t.output.includes("net_kg")));
    replies.push(sql(measure("contents_kg"), "confirmed"), { content: answer(5) });
    const chosen = await lab.done(paused.run.id, "Use contents_kg");
    c.observe(chosen);
    c.check("The same saved execution resumes with the new column and computes 5 kg from two rows",
      chosen.run.id === paused.run.id && contexts.at(-2).includes("Use contents_kg") &&
        verified(chosen, "contents_kg", 5) && !replies.length);

    const history = (await lab.api("runs")).filter((r) => r.savedQuestionId === saved.id);
    c.check("One saved question keeps each execution and the unchanged source answer and trace",
      saved.runId === source.run.id && isDeepStrictEqual(await lab.snap(source.run.id), source) &&
        isDeepStrictEqual(await lab.snap(fresh.id), fresh.snap) &&
        isDeepStrictEqual(history.map((r) => r.id), [chosen.run.id, stale.run.id, fresh.id]) &&
        history.every((r) => r.chatId === chatId && r.question === follow));
  } finally {
    lab.simulate = original;
  }
}
