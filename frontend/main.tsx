import { useState, useRef, useEffect, FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import {
  Database,
  Plus,
  ArrowUp,
  ArrowUpRight,
  Bookmark,
  History,
  ChevronDown,
  Table2,
  Upload,
  MessageSquare,
  Activity,
  Play,
  X,
  PanelLeft,
  Copy,
} from "lucide-react";
import "./style.css";
const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
async function api(path: string, data?: object) {
  const r = await fetch(
    "/api/" + path,
    data
      ? {
          method: "POST",
          ...(data instanceof FormData
            ? { body: data }
            : {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(data),
              }),
        }
      : {},
  );
  if (!r.ok)
    throw Error(
      r.status === 409
        ? "This chat is already processing a request."
        : r.status === 413
          ? "Choose a database smaller than 32 MB."
          : "Request failed (" +
            r.status +
            "). Check the server and try again.",
    );
  return r.json();
}
type Run = {
  id: string;
  chatId: string;
  question: string;
  status: string;
  answer: string;
  error: string;
  createdAt: string;
  source: string;
  savedQuestionId?: string;
};
type Question = { id: string; chatId: string; text: string };
type Span = {
  seq: number;
  name: string;
  status: string;
  input: string;
  output: string;
  started: number;
  ended: number;
};
type Snapshot = {
  run: Run;
  trace: Span[];
  pending?: { callId: string; question: string };
};
const active = (r: Run) =>
  ["RUNNING", "WAITING_FOR_USER", "QUEUED"].includes(r.status);

// Markdown treats "(a) ... (b) ..." as prose. Only split a clear sequence
// after a question or list introduction. Leave existing Markdown untouched.
function inlineChoices(prompt: string) {
  if (/[\r\n\x60]/.test(prompt)) return;
  const parts = prompt.split(/\s+(?=\([a-z]\)\s)/i);
  const intro = parts.shift()!;
  if (parts.length < 2 || !/[?:]$/.test(intro)) return;
  if (!parts.every((part, i) => part.toLowerCase().startsWith("(" + String.fromCharCode(97 + i) + ") ")))
    return;
  const items = parts.map((part, i) => {
    const text = i === parts.length - 1 ? part : part.replace(/[,;]?(?:\s+or)?$/i, "");
    return "- **" + text.slice(0, 3) + "**" + text.slice(3);
  });
  return intro + "\n\n" + items.join("\n");
}

function Result({
  item,
  save,
  reload,
}: {
  item: Run;
  save: (r: Run) => void;
  reload: () => void;
}) {
  const [snap, set] = useState<Snapshot>(),
    [err, error] = useState(""),
    [reply, type] = useState("");
  const r = snap?.run ?? item;
  const message = r.answer || (!r.error && snap?.pending?.question);
  const choices = !r.answer && message && inlineChoices(message);
  useEffect(() => {
    let alive = true;
    if (!active(item)) {
      api("runs/" + item.id + "/snapshot")
        .then((d) => alive && set(d))
        .catch((e) => error(e.message));
      return;
    }
    const s = new EventSource("/api/runs/" + item.id + "/events");
    s.onerror = () => error("Reconnecting…");
    s.addEventListener("snapshot", (e) => {
      error("");
      const d = JSON.parse(e.data);
      set(d);
      if (!active(d.run)) {
        s.close();
        reload();
      }
    });
    return () => {
      alive = false;
      s.close();
    };
  }, [item.id, item.status]);
  async function respond(e: FormEvent) {
    e.preventDefault();
    try {
      await api("runs/" + r.id + "/reply", {
        callId: snap?.pending?.callId,
        answer: reply,
      });
      type("");
    } catch (e) {
      error(String(e));
    }
  }
  const trace = snap?.trace ?? [];
  const duration = Math.max(
    1,
    ...trace.map((t) => (t.ended ?? Date.now()) - t.started),
  );
  return (
    <article>
      <div className="bubble">{r.question}</div>
      <small>
        {r.source === "CLI" ? "CLI" : "Web"}
        {r.savedQuestionId ? " · Saved run" : ""} ·{" "}
        {new Date(r.createdAt).toLocaleString()} ·{" "}
        {r.status.toLowerCase().replaceAll("_", " ")}
      </small>
      {message ? (
        <div className={r.answer ? "answer" : choices ? "clarification choices" : "clarification"}>
          <Markdown
            remarkPlugins={[gfm]}
            skipHtml
            components={{ img: () => null }}
          >
            {choices || message}
          </Markdown>
        </div>
      ) : (
        r.error || "Thinking…"
      )}
      {snap?.pending && (
        <form className="reply" onSubmit={respond}>
          <input
            aria-label="Clarification"
            required
            value={reply}
            onChange={(e) => type(e.target.value)}
            placeholder="Your clarification"
          />
          <button className="primary">Reply</button>
        </form>
      )}
      {err && <p>{err}</p>}
      <div className="actions">
        {r.answer && !r.savedQuestionId && (
          <button onClick={() => save(r)}>
            <Bookmark /> Save question
          </button>
        )}
      </div>
      <details>
        <summary>
          <Activity /> Execution details · {trace.length} steps
        </summary>
        {trace.map((t) => (
          <details className="step" key={t.seq}>
            <summary>
              {t.name} · {t.status.toLowerCase()}{" "}
              {t.ended && " · " + (t.ended - t.started) + " ms"}
            </summary>
            <pre>
              {t.input}
              {"\n"}
              {t.output}
            </pre>
            <i
              style={{
                width:
                  Math.max(
                    1,
                    (100 * ((t.ended ?? Date.now()) - t.started)) / duration,
                  ) + "%",
              }}
            />
          </details>
        ))}
      </details>
    </article>
  );
}
type Binding = { chatId: string; datasetId: string };
type Dataset = { id: string; name: string };
type View = { ds: string; chat: string; slot: string };
const viewFor = (ds: string, chat = ""): View => ({
  ds,
  chat,
  slot: chat || crypto.randomUUID(),
});
function App() {
  const [view, navigate] = useState(() =>
    viewFor(localStorage.datasetId || "support", localStorage.chatId || ""),
  );
  const { ds, chat, slot } = view;
  // Keep one tab-local draft slot per chat, stable across initial binding.
  // Switching datasets restores the last selected chat in that dataset.
  const selected = useRef(new Map<string, View>()),
    activeSlot = useRef(slot),
    revision = useRef(0),
    [created, setCreated] = useState<Record<string, View>>({}),
    pending = useRef(new Map<string, { payload: string; key: string }>()),
    [drafts, setDrafts] = useState<Record<string, string>>({}),
    [working, setWorking] = useState<Set<string>>(new Set()),
    [schema, toggle] = useState(false),
    [notice, note] = useState(""),
    [mobile, menu] = useState(false);
  const text = drafts[slot] ?? "";
  const type = (value: string) =>
    setDrafts((old) => ({ ...old, [slot]: value }));
  const file = useRef<HTMLInputElement>(null),
    input = useRef<HTMLTextAreaElement>(null),
    bottom = useRef<HTMLDivElement>(null);
  const { data: datasets = [], isError } = useQuery<Dataset[]>({
    queryKey: ["datasets"],
    queryFn: () => api("datasets"),
  });
  const { data: columns = [], isError: schemaError } = useQuery<
    { tableName: string; name: string; type: string }[]
  >({
    queryKey: ["schema", ds],
    queryFn: () => api("datasets/" + ds + "/schema"),
  });
  const {
    data: bindings = [],
    isLoading: fetchingBindings,
    isError: bindingError,
  } = useQuery<Binding[]>({
    queryKey: ["bindings"],
    queryFn: () => api("bindings"),
    refetchInterval: 5000,
  });
  const {
    data: all = [],
    isLoading,
    isError: historyError,
  } = useQuery<Run[]>({
    queryKey: ["runs"],
    queryFn: () => api("runs"),
    refetchInterval: 5000,
  });
  const { data: questions = [] } = useQuery<Question[]>({
    queryKey: ["questions"],
    queryFn: () => api("questions"),
  });
  // Unknown bindings must never be guessed, even for the demo dataset.
  const owners = new Map(bindings.map((b) => [b.chatId, b.datasetId]));
  const belongs = (id: string) => (owners.get(id) ?? created[id]?.ds) === ds;
  const runs = all.filter((r) => belongs(r.chatId)),
    turns = runs.filter((r) => r.chatId === chat).reverse(),
    saved = questions.filter((q) => belongs(q.chatId));
  const blocked =
    working.has(slot) ||
    fetchingBindings ||
    isLoading ||
    bindingError ||
    historyError ||
    !datasets.some((d) => d.id === ds) ||
    (!!chat && !belongs(chat)) ||
    turns.some((r) => active(r) && !r.savedQuestionId);
  const reload = () => client.invalidateQueries({ queryKey: ["runs"] });
  function open(next = viewFor(ds)) {
    revision.current++;
    activeSlot.current = next.slot;
    selected.current.set(ds, view);
    selected.current.set(next.ds, next);
    localStorage.chatId = next.chat;
    localStorage.datasetId = next.ds;
    navigate(next);
    note("");
    menu(false);
    toggle(false);
  }
  function openChat(id: string) {
    open(created[id] ?? viewFor(ds, id));
  }
  useEffect(() => {
    // Discard invalid restored IDs only on load, never while navigation or a
    // newly uploaded dataset is still being reflected in the query cache.
    if (revision.current) return;
    if (datasets.length && !datasets.some((d) => d.id === ds))
      open(viewFor("support"));
    else if (chat && !fetchingBindings && !bindingError && !belongs(chat))
      open(viewFor(ds));
  }, [datasets, bindings, fetchingBindings, bindingError, chat, ds, created]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [chat, turns.length, turns.at(-1)?.status]);

  // Lock only the operation that started. Navigation invalidates its right to
  // change the foreground view, but its server-side work always continues.
  async function act(
    key: string,
    fn: (current: () => boolean) => Promise<void>,
  ) {
    if (working.has(key)) return;
    const started = revision.current;
    const current = () => revision.current === started;
    setWorking((old) => new Set(old).add(key));
    note("");
    try {
      await fn(current);
    } catch (e) {
      if (current()) note(String(e));
    } finally {
      setWorking((old) => {
        const next = new Set(old);
        next.delete(key);
        return next;
      });
    }
  }
  function submit(q?: Question) {
    if (!q && (blocked || !text.trim())) return;
    const action = q ? "rerun:" + q.id : slot;
    if (q) openChat(q.chatId);
    act(action, async () => {
      let id = q?.chatId || chat;
      if (!id) {
        const binding: Binding = await api("datasets/" + ds + "/chats", {});
        id = binding.chatId;
        const bound = { ...view, chat: id };
        setCreated((old) => ({ ...old, [id]: bound }));
        if (activeSlot.current === slot) {
          localStorage.chatId = id;
          localStorage.datasetId = ds;
          navigate(bound);
        }
        if (selected.current.get(ds)?.slot === slot)
          selected.current.set(ds, bound);
      }
      const body = q
        ? { savedQuestionId: q.id }
        : { chatId: id, question: text.trim() };
      const payload = JSON.stringify(body);
      let attempt = pending.current.get(action);
      if (attempt?.payload !== payload) {
        attempt = { payload, key: crypto.randomUUID() };
        pending.current.set(action, attempt);
      }
      await api("runs", { ...body, source: "WEB", requestId: attempt.key });
      pending.current.delete(action);
      if (!q)
        setDrafts((old) => {
          if (old[slot] !== text) return old;
          const next = { ...old };
          delete next[slot];
          return next;
        });
      await reload();
    });
  }
  const name = datasets.find((d) => d.id === ds)?.name || "Select dataset";
  const prompts =
    ds === "support"
      ? [
          "For each queue, what percentage of chats received their first human reply within five minutes? Show met and total counts. Count unanswered chats as misses.",
          "Which queue has the most unanswered chats?",
          "Compare average human response times by queue.",
        ]
      : [
          "What tables and fields are available?",
          "Summarize the records in this dataset.",
        ];
  return (
    <div className={"layout " + (mobile ? "mobile" : "")}>
      {mobile && (
        <button
          className="screen"
          aria-label="Close menu"
          onClick={() => menu(false)}
        />
      )}
      <aside>
        <h2>
          <span className="mark">✳</span>Fieldnote
          <button
            className="hamb"
            aria-label="Dismiss menu"
            onClick={() => menu(false)}
          >
            <X />
          </button>
        </h2>
        <button className="primary" onClick={() => open()}>
          <Plus />
          New chat
        </button>
        <h4>
          <Bookmark />
          Saved questions
        </h4>
        {saved.length === 0 && <small>Save a question to run it again.</small>}
        {saved.map((q) => (
          <div key={q.id} className="row">
            <button
              disabled={working.has("rerun:" + q.id)}
              title={q.text}
              onClick={() => submit(q)}
            >
              <Play />
              <span>{q.text}</span>
            </button>
            <button
              title="Copy ID for CLI"
              onClick={() => {
                navigator.clipboard.writeText(q.id);
                note("Question ID copied");
              }}
            >
              <Copy />
            </button>
          </div>
        ))}
        <h4>
          <History />
          Chat history
        </h4>
        {runs.length === 0 && <small>Your chats will appear here.</small>}
        {[...new Set(runs.map((r) => r.chatId))].map((id) => (
          <button
            key={id}
            className={chat === id ? "selected" : ""}
            onClick={() => openChat(id)}
          >
            <MessageSquare />
            <span>{runs.findLast((r) => r.chatId === id)?.question}</span>
          </button>
        ))}
        <div className="foot">
          <button
            disabled={working.has("upload")}
            onClick={() => file.current?.click()}
          >
            <Upload />
            Upload SQLite
          </button>
          <input
            hidden
            type="file"
            accept=".db,.sqlite,.sqlite3"
            ref={file}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f)
                act("upload", async (current) => {
                  const form = new FormData();
                  form.append("file", f);
                  const d = await api("datasets", form).catch(() => {
                    throw Error(
                      "Upload failed. Choose a standalone SQLite file with readable tables (max 32 MB and 500 columns).",
                    );
                  });
                  await client.invalidateQueries({ queryKey: ["datasets"] });
                  if (current()) {
                    open(viewFor(d.id));
                    note("Connected " + d.name);
                  }
                });
            }}
          />
        </div>
      </aside>
      <main>
        <header>
          <button
            className="hamb"
            aria-label="Menu"
            onClick={() => menu(!mobile)}
          >
            <PanelLeft />
          </button>
          <label>
            <Database />
            {name}
            <ChevronDown />
            <select
              aria-label="Dataset"
              value={ds}
              onChange={(e) =>
                open(
                  selected.current.get(e.target.value) ??
                    viewFor(e.target.value),
                )
              }
            >
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <button onClick={() => toggle(!schema)}>
            <Table2 />
            Schema
          </button>
        </header>
        {(notice || isError || bindingError || historyError) && (
          <button className="notice" onClick={() => note("")}>
            {notice || "Cannot reach the backend"}
            <X />
          </button>
        )}
        <section className={turns.length ? "thread" : "empty"}>
          {turns.length === 0 ? (
            <>
              <div className="hero">
                <Database size={35} />
                <b>✦</b>
              </div>
              <h1>Ask your data</h1>
              <p>
                Explore <strong>{name}</strong> in plain language.
              </p>
            </>
          ) : (
            turns.map((r) => (
              <Result
                key={r.id}
                item={r}
                reload={reload}
                save={(run) =>
                  act("save:" + run.id, async (current) => {
                    await api("questions", {
                      runId: run.id,
                      chatId: run.chatId,
                      question: run.question,
                    });
                    await client.invalidateQueries({ queryKey: ["questions"] });
                    if (current()) note("Question saved");
                  })
                }
              />
            ))
          )}
          <div ref={bottom} style={{ scrollMarginBottom: 170 }} />
        </section>
        <div className="composer">
          <textarea
            ref={input}
            disabled={blocked}
            value={text}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={
              blocked
                ? "Working on this chat…"
                : "Ask a question about your data…"
            }
          />
          <div>
            <small>
              <Database />
              {name}
            </small>
            <button
              disabled={blocked || !text.trim()}
              className="send"
              aria-label="Send question"
              onClick={() => submit()}
            >
              <ArrowUp />
            </button>
          </div>
        </div>
        {!turns.length && (
          <div className="ideas">
            <h4>Try a question</h4>
            {prompts.map((p) => (
              <button
                key={p}
                onClick={() => {
                  type(p);
                  input.current?.focus();
                }}
              >
                {p}
                <ArrowUpRight />
              </button>
            ))}
          </div>
        )}
      </main>
      {schema && (
        <div className="drawer">
          <button onClick={() => toggle(false)}>
            <X />
            Close
          </button>
          <h2>Schema</h2>
          {schemaError && <p>Schema unavailable. Check the dataset file.</p>}
          {[...new Set(columns.map((c) => c.tableName))].map((t) => (
            <div key={t}>
              <h4>{t}</h4>
              {columns
                .filter((c) => c.tableName === t)
                .map((c) => (
                  <p key={c.name}>
                    {c.name} <small>{c.type}</small>
                  </p>
                ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>,
);
