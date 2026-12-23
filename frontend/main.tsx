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
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Bookmark,
  GitBranch,
  ChartNoAxesColumn,
  Clock,
  Target,
  ChevronDown,
  Table2,
  Upload,
  MessageSquare,
  Activity,
  Play,
  X,
  PanelLeft,
  Copy,
  KeyRound,
  Settings as Gear,
  ChevronRight,
} from "lucide-react";
import { StrandArt, StrandMark } from "./StrandArt";
import { Settings, type ApiKeyStatus } from "./Settings";
import "./style.css";
import { ExecutionTrace, type Span } from "./ExecutionTrace";
import { ContextMeter, type PromptUsage } from "./ContextMeter";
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
  if (!r.ok && data instanceof FormData) {
    const problem = await r.json().catch(() => null);
    throw Error(problem?.error || "Check the server and try again.");
  }
  if (r.status === 428) {
    void client.invalidateQueries({ queryKey: ["api-key"] });
    throw Error("Add a Sarvam API key in Settings to ask a question.");
  }
  if (!r.ok)
    throw Error(
      r.status === 409
        ? "This chat is already processing a request."
        : "Request failed (" + r.status + "). Check the server and try again.",
    );
  return r.json();
}
type Run = {
  id: string;
  requestId: string;
  chatId: string;
  question: string;
  status: string;
  answer: string;
  error: string;
  createdAt: string;
  source: string;
  savedQuestionId?: string;
};
type Question = { id: string; chatId: string; text: string; runId?: string };
type Snapshot = {
  run: Run;
  trace: Span[];
  pending?: { callId: string; question: string; options?: string[] };
};
const active = (r: Run) =>
  ["RUNNING", "WAITING_FOR_USER", "QUEUED"].includes(r.status);
const unconfirmedRerun =
  "Could not confirm this run. Use Run again to retry the same request.";

function Result({
  item,
  onPrompt,
  save,
  reload,
  label,
  branch,
  branching,
}: {
  item: Run;
  onPrompt?: (usage: PromptUsage) => void;
  save?: (r: Run) => void;
  reload: () => void;
  label?: string;
  branch?: (r: Run) => void;
  branching?: boolean;
}) {
  const [snap, set] = useState<Snapshot>(),
    [err, error] = useState(""),
    [reply, type] = useState("");
  const r = snap?.run ?? item;
  const message = r.answer || (!r.error && snap?.pending?.question);
  const choices = snap?.pending?.options ?? [];
  const replyForm = useRef<HTMLFormElement>(null);
  // Each tool round sends a new prompt. Summaries use a separate request.
  const lastCall = onPrompt
    ? snap?.trace.findLast(
        (span) => span.kind === "MODEL" && span.ended != null,
      )
    : undefined;
  useEffect(() => {
    if (onPrompt && lastCall)
      onPrompt({ runId: item.id, tokens: lastCall.promptTokens ?? null });
  }, [onPrompt, item.id, lastCall?.seq, lastCall?.promptTokens]);
  useEffect(() => {
    // The choices arrive after the initial scroll to the new turn.
    replyForm.current?.scrollIntoView({ block: "nearest" });
  }, [snap?.pending?.callId]);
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
  return (
    <article
      className={
        label ? (r.savedQuestionId ? "saved-run" : "original-run") : undefined
      }
    >
      {!label && <div className="bubble">{r.question}</div>}
      <div className="byline">
        <StrandMark /> {label || "Strand"}
        <small>
          {r.source === "CLI" ? "CLI" : "Web"} ·{" "}
          {new Date(r.createdAt).toLocaleString()} ·{" "}
          {r.status.toLowerCase().replaceAll("_", " ")}
        </small>
      </div>
      {message ? (
        <div className={r.answer ? "answer" : "clarification"}>
          <Markdown
            remarkPlugins={[gfm]}
            skipHtml
            components={{ img: () => null }}
          >
            {message}
          </Markdown>
          {choices.length > 0 && (
            <ul className="choices">
              {choices.map((choice) => (
                <li key={choice}>
                  <button
                    type="button"
                    aria-pressed={reply === choice}
                    onClick={() => type(choice)}
                  >
                    {choice}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        r.error || (
          <p className="thinking" role="status">
            Thinking…
          </p>
        )
      )}
      {snap?.pending && (
        <form className="reply" ref={replyForm} onSubmit={respond}>
          <input
            aria-label="Clarification"
            required
            value={reply}
            onChange={(e) => type(e.target.value)}
            placeholder={
              choices.length ? "Choose or type a reply" : "Your clarification"
            }
          />
          <button className="primary">Reply</button>
        </form>
      )}
      {err && <p>{err}</p>}
      <div className="actions">
        {r.answer && save && (
          <button onClick={() => save(r)}>
            <Bookmark /> Save question
          </button>
        )}
        {r.status === "COMPLETED" && branch && (
          <button disabled={branching} onClick={() => branch(r)}>
            <GitBranch />{" "}
            {branching ? "Creating chat…" : "Continue in new chat"}
          </button>
        )}
      </div>
      <ExecutionTrace trace={snap?.trace ?? []} />
    </article>
  );
}
type Binding = { chatId: string; datasetId: string; branchRunId?: string };
type Dataset = { id: string; name: string; revision: string | null };
type ListedDataset = Dataset & { label: string };

// Number separate copies for display only. Match uploads by their original names.
function distinguishUploads(rows: Dataset[]) {
  const counts = new Map<string, number>();
  return rows.map((row) => {
    const count = (counts.get(row.name) ?? 0) + 1;
    counts.set(row.name, count);
    return {
      ...row,
      label: count === 1 ? row.name : row.name + " (" + count + ")",
    };
  });
}

// Freeze the offered revisions until confirmation, even if a refetch sees newer data.
type UploadChoice = { file: File; matches: ListedDataset[]; explicit: boolean };

function ConfirmUpload({
  choice: { file, matches, explicit },
  cancel,
  confirm,
}: {
  choice: UploadChoice;
  cancel: () => void;
  confirm: (target?: ListedDataset) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [id, choose] = useState(matches.length === 1 ? matches[0].id : "");
  const target = matches.find((d) => d.id === id);
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={modal}
      className="upload-choice"
      aria-labelledby="upload-heading"
      aria-describedby="upload-file upload-impact"
      onCancel={cancel}
    >
      <h2 id="upload-heading">
        <Database /> {explicit ? "Update database?" : "Database already exists"}
      </h2>
      <p id="upload-file">
        {explicit ? "New file" : "Matching filename"} ·{" "}
        <strong>{file.name}</strong>
      </p>
      {matches.length > 1 && (
        <select
          aria-label="Database to update"
          value={id}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="" disabled>
            Choose the database to update
          </option>
          {matches.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      )}
      <p id="upload-impact">
        Updating replaces all data in{" "}
        <strong>{target?.label || "the selected database"}</strong>. Your chats,
        saved questions and previous answers stay available. You cannot undo an
        update.
      </p>
      <div className="upload-actions">
        <button autoFocus onClick={cancel}>
          Cancel
        </button>
        {!explicit && (
          <button className="add-copy" onClick={() => confirm()}>
            Add as separate database
          </button>
        )}
        <button
          className="primary"
          disabled={!target}
          onClick={() => target && confirm(target)}
        >
          Update existing database
        </button>
      </div>
    </dialog>
  );
}

// Keep the active dataset visible, including when it came from the full picker.
function DatasetSwitch({
  datasets,
  current,
  select,
}: {
  datasets: ListedDataset[];
  current: string;
  select: (id: string) => void;
}) {
  const activeIndex = datasets.findIndex((d) => d.id === current);
  const visible = datasets.slice(0, 3);
  if (activeIndex >= 3) visible[2] = datasets[activeIndex];
  return (
    <div className="rail" role="group" aria-label="Switch dataset">
      <div className="segments">
        {activeIndex >= 0 && (
          <i
            style={{
              width: 100 / visible.length + "%",
              transform: `translateX(${Math.min(activeIndex, 2) * 100}%)`,
            }}
          />
        )}
        {visible.map((d) => (
          <button
            key={d.id}
            title={d.label}
            aria-label={d.label}
            aria-pressed={d.id === current}
            onClick={() => select(d.id)}
          >
            <Database />
            <span>{d.id === "support" ? "Support" : d.label}</span>
          </button>
        ))}
      </div>
      <label title="All datasets">
        <ChevronDown />
        <select
          aria-label="Dataset"
          value={current}
          onChange={(e) => select(e.target.value)}
        >
          {datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

type View = { ds: string; chat: string; slot: string; savedId?: string };
const viewFor = (ds: string, chat = "", savedId = ""): View => ({
  ds,
  chat,
  savedId,
  slot: savedId ? "saved:" + savedId : chat || crypto.randomUUID(),
});
function App() {
  const [view, navigate] = useState(() =>
    viewFor(
      localStorage.datasetId || "support",
      localStorage.chatId,
      localStorage.savedQuestionId,
    ),
  );
  const { ds, chat, slot, savedId } = view;
  // Keep one tab-local draft slot per chat, stable across initial binding.
  // Switching datasets restores the last selected chat in that dataset.
  const selected = useRef(new Map<string, View>()),
    activeSlot = useRef(slot),
    revision = useRef(0),
    [created, setCreated] = useState<Record<string, View>>({}),
    pending = useRef(new Map<string, { payload: string; key: string }>()),
    inFlight = useRef(new Set<string>()),
    [drafts, setDrafts] = useState<Record<string, string>>({}),
    [working, setWorking] = useState<Set<string>>(new Set()),
    [usage, setUsage] = useState<PromptUsage>(),
    [schema, toggle] = useState(false),
    [settingsOpen, showSettings] = useState(false),
    [choice, chooseUpload] = useState<UploadChoice>(),
    [notice, note] = useState(""),
    [transfer, setTransfer] = useState(""),
    [mobile, menu] = useState(false);
  const uploading = working.has("upload");
  const text = drafts[slot] ?? "";
  const type = (value: string) =>
    setDrafts((old) => ({ ...old, [slot]: value }));
  const file = useRef<HTMLInputElement>(null),
    updateTarget = useRef<ListedDataset | undefined>(undefined),
    input = useRef<HTMLTextAreaElement>(null),
    bottom = useRef<HTMLDivElement>(null),
    workspace = useRef<HTMLElement>(null);
  const {
    data: datasets = [],
    isError,
    refetch: refreshDatasets,
  } = useQuery<Dataset[], Error, ListedDataset[]>({
    queryKey: ["datasets"],
    queryFn: () => api("datasets"),
    select: distinguishUploads,
  });
  const dataset = datasets.find((d) => d.id === ds);
  const { data: columns = [], isError: schemaError } = useQuery<
    { tableName: string; name: string; type: string }[]
  >({
    queryKey: ["schema", ds, dataset?.revision],
    queryFn: () => api("datasets/" + ds + "/schema"),
    enabled: !!dataset,
  });
  const { data: keyStatus, isError: keyError } = useQuery<ApiKeyStatus>({
    queryKey: ["api-key"],
    queryFn: () => api("settings/api-key"),
    refetchInterval: 15_000,
  });
  const { data: model } = useQuery<{ id: string; contextLength: number }>({
    queryKey: ["model", keyStatus?.revision],
    enabled: !!keyStatus,
    queryFn: () => api("model"),
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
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
  const {
    data: questions = [],
    isLoading: fetchingQuestions,
    isError: questionError,
  } = useQuery<Question[]>({
    queryKey: ["questions"],
    queryFn: () => api("questions"),
    refetchInterval: 5000,
  });
  // Unknown bindings must never be guessed, even for the demo dataset.
  const owners = new Map(bindings.map((b) => [b.chatId, b.datasetId]));
  const belongs = (id: string) => (owners.get(id) ?? created[id]?.ds) === ds;
  const runs = all.filter((r) => !r.savedQuestionId && belongs(r.chatId)),
    turns = runs.filter((r) => r.chatId === chat).reverse(),
    saved = questions.filter((q) => belongs(q.chatId)),
    question = saved.find((q) => q.id === savedId && q.chatId === chat),
    executions = question
      ? all.filter((r) => r.savedQuestionId === question.id)
      : [],
    original = question && turns.find((r) => r.id === question.runId);
  const latest = turns.at(-1);
  const busySaved = new Set(
    all
      .filter((r) => r.savedQuestionId && active(r))
      .map((r) => r.savedQuestionId),
  );
  const running = (id: string) =>
    working.has("rerun:" + id) || busySaved.has(id);
  // History can acknowledge a saved run even when its POST response was lost.
  // Another tab or the CLI can run the same saved question with a different key.
  useEffect(() => {
    if (!pending.current.size) return;
    for (const run of all) {
      if (!run.savedQuestionId) continue;
      const action = "rerun:" + run.savedQuestionId;
      if (working.has(action) || pending.current.get(action)?.key !== run.requestId)
        continue;
      pending.current.delete(action);
      if (run.savedQuestionId === savedId && notice === unconfirmedRerun)
        note("");
    }
  }, [all, working, savedId, notice]);
  // Newest chats first, titled with their first prompt or the selected rerun.
  const titles = new Map(runs.map((r) => [r.chatId, r.question]));
  const branches = new Map(bindings.map((b) => [b.chatId, b.branchRunId]));
  const setupKey = !keyStatus?.configured && (keyStatus || keyError) && (
    <button className="primary setup-key" onClick={() => showSettings(true)}>
      <KeyRound /> {keyStatus ? "Add API key" : "Check API key"}
    </button>
  );
  const blocked =
    !keyStatus?.configured ||
    !!savedId ||
    working.has(slot) ||
    fetchingBindings ||
    isLoading ||
    bindingError ||
    historyError ||
    !datasets.some((d) => d.id === ds) ||
    (!!chat && !belongs(chat)) ||
    turns.some(active);
  const reload = () => client.invalidateQueries({ queryKey: ["runs"] });
  function open(next = viewFor(ds), connectedFile = "") {
    revision.current++;
    activeSlot.current = next.slot;
    selected.current.set(ds, view);
    selected.current.set(next.ds, next);
    localStorage.chatId = next.chat;
    localStorage.datasetId = next.ds;
    localStorage.savedQuestionId = next.savedId || "";
    navigate(next);
    setTransfer(connectedFile);
    note("");
    menu(false);
    toggle(false);
  }
  function openChat(id: string) {
    open(created[id] ?? viewFor(ds, id));
  }
  function openSaved(q: Question) {
    open(viewFor(ds, q.chatId, q.id));
    workspace.current?.scrollTo(0, 0);
  }
  function newChat() {
    open();
    requestAnimationFrame(() => input.current?.focus());
  }
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.isComposing || settingsOpen || choice) return;
      if (e.key === "Escape") {
        menu(false);
        toggle(false);
        note("");
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!e.repeat) newChat();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [view, settingsOpen, choice]);
  // A fast local upload can finish in a single frame. Only the artwork lingers.
  useEffect(() => {
    if (!transfer || uploading) return;
    const timer = window.setTimeout(() => setTransfer(""), 2000);
    return () => window.clearTimeout(timer);
  }, [transfer, uploading]);
  useEffect(() => {
    // Discard invalid restored IDs only on load, never while navigation or a
    // newly uploaded dataset is still being reflected in the query cache.
    if (revision.current) return;
    if (datasets.length && !datasets.some((d) => d.id === ds))
      open(viewFor("support"));
    else if (!fetchingBindings && !bindingError) {
      if (chat && !belongs(chat)) open(viewFor(ds));
      else if (savedId && !fetchingQuestions && !questionError && !question)
        open(viewFor(ds, chat));
    }
  }, [
    datasets,
    bindings,
    fetchingBindings,
    bindingError,
    chat,
    ds,
    created,
    savedId,
    fetchingQuestions,
    questionError,
    question,
  ]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [chat, savedId, turns.length, turns.at(-1)?.status]);

  // Lock only the operation that started. Navigation invalidates its right to
  // change the foreground view, but its server-side work always continues.
  async function act(
    key: string,
    fn: (current: () => boolean) => Promise<void>,
  ) {
    if (inFlight.current.has(key)) return;
    const started = revision.current;
    const current = () => revision.current === started;
    inFlight.current.add(key);
    setWorking(new Set(inFlight.current));
    note("");
    try {
      await fn(current);
    } catch (e) {
      if (current()) note(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current.delete(key);
      setWorking(new Set(inFlight.current));
    }
  }
  async function postOnce(action: string, path: string, body: object) {
    // Retain the key on a lost response so a retry recovers the same run or chat.
    const payload = JSON.stringify(body);
    let attempt = pending.current.get(action);
    if (attempt?.payload !== payload) {
      attempt = { payload, key: crypto.randomUUID() };
      pending.current.set(action, attempt);
    }
    const result = await api(path, { ...body, requestId: attempt.key });
    pending.current.delete(action);
    return result;
  }
  function branch(run: Run) {
    const action = "branch:" + run.id;
    act(action, async (current) => {
      const binding: Binding = await postOnce(
        action,
        "runs/" + run.id + "/branch",
        {},
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: ["bindings"] }),
        reload(),
      ]);
      if (current()) {
        open(viewFor(binding.datasetId, binding.chatId));
        requestAnimationFrame(() => input.current?.focus());
      }
    });
  }
  function submit(q?: Question) {
    if (!q && (blocked || !text.trim())) return;
    const action = q ? "rerun:" + q.id : slot;
    if (q) {
      openSaved(q);
      if (running(q.id) || isLoading || historyError || !keyStatus?.configured)
        return;
    }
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
        ? { savedQuestionId: q.id, coalesce: true }
        : { chatId: id, question: text.trim() };
      try {
        await postOnce(action, "runs", { ...body, source: "WEB" });
      } catch (e) {
        if (!q || !(e instanceof TypeError || e instanceof SyntaxError)) throw e;
        void reload();
        throw Error(unconfirmedRerun);
      }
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
  function pickFile(target?: ListedDataset) {
    updateTarget.current = target;
    file.current?.click();
  }
  function checkUpload(f: File) {
    const target = updateTarget.current;
    updateTarget.current = undefined;
    act("upload", async (current) => {
      // Another tab may have added an upload since this view was opened.
      const matches = target
        ? [target]
        : (await refreshDatasets({ throwOnError: true })).data!.filter(
            (d) => d.revision && d.name === f.name,
          );
      if (!current()) return;
      if (matches.length)
        chooseUpload({ file: f, matches, explicit: !!target });
      else await upload(f, current);
    });
  }
  async function upload(
    f: File,
    current: () => boolean,
    target?: ListedDataset,
  ) {
    setTransfer(target ? "" : f.name);
    toggle(false);
    menu(false);
    const form = new FormData();
    form.append("file", f);
    const route = target ? "datasets/" + target.id + "/update" : "datasets";
    if (target) form.append("revision", target.revision!);
    let result: Dataset;
    try {
      result = await api(route, form);
    } catch (e) {
      if (current()) setTransfer("");
      if (target) await client.invalidateQueries({ queryKey: ["datasets"] });
      throw Error(
        (target ? "Update failed. " : "Upload failed. ") +
          (e instanceof TypeError
            ? "Check your connection and try again."
            : e instanceof Error
              ? e.message
              : String(e)),
      );
    }
    // The new revision also selects a fresh schema. Never carry columns over.
    await client.invalidateQueries({ queryKey: ["datasets"] });
    if (!current()) return;
    if (target) {
      if (target.id !== ds)
        open(selected.current.get(target.id) ?? viewFor(target.id));
      note("Updated " + target.label);
    } else {
      open(viewFor(result.id), f.name);
      note("Connected " + result.name);
    }
  }
  const name = dataset?.label || "Select dataset";
  const connecting = uploading && !!transfer;
  const prompts =
    ds === "support"
      ? [
          {
            icon: ChartNoAxesColumn,
            label: "Compare five-minute reply rates by queue",
            text: "For each queue, what percentage of chats received their first human reply within five minutes? Show met and total counts. Count unanswered chats as misses.",
          },
          { icon: Target, label: "Which queue has the most unanswered chats?" },
          {
            icon: Clock,
            label: "Compare average human response times by queue.",
          },
        ]
      : [
          { icon: Table2, label: "What tables and fields are available?" },
          {
            icon: ChartNoAxesColumn,
            label: "Summarize the records in this dataset.",
          },
          { icon: Target, label: "How many rows are in each table?" },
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
          <StrandMark /> Strand
          <button
            className="hamb"
            aria-label="Dismiss menu"
            onClick={() => menu(false)}
          >
            <X />
          </button>
        </h2>
        <button
          className="new-chat"
          onClick={newChat}
          aria-keyshortcuts="Meta+K Control+K"
        >
          <Plus />
          <span>New chat</span>
          <kbd aria-hidden="true">
            {/Mac/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}
          </kbd>
        </button>
        <h4>Saved questions</h4>
        {saved.length === 0 && <small>Save a question to run it again.</small>}
        {saved.map((q) => (
          <div key={q.id} className="row">
            <button
              className={savedId === q.id ? "selected" : ""}
              title={q.text}
              onClick={() => openSaved(q)}
            >
              <Bookmark />
              <span>{q.text}</span>
            </button>
            <button
              aria-label="Run saved question"
              title={
                running(q.id) ? "View run in progress" : "Run saved question"
              }
              disabled={
                isLoading ||
                historyError ||
                (!keyStatus?.configured && !running(q.id))
              }
              onClick={() => submit(q)}
            >
              {running(q.id) ? <Activity /> : <Play />}
            </button>
            <button
              title="Copy ID for CLI"
              aria-label="Copy ID for CLI"
              onClick={() => {
                navigator.clipboard.writeText(q.id);
                note("Question ID copied");
              }}
            >
              <Copy />
            </button>
          </div>
        ))}
        <h4>Chat history</h4>
        {runs.length === 0 && <small>Your chats will appear here.</small>}
        {[...titles].map(([id, firstPrompt]) => {
          const branchId = branches.get(id);
          const title =
            (branchId && all.find((r) => r.id === branchId)?.question) ||
            firstPrompt;
          return (
            <button
              key={id}
              className={!savedId && chat === id ? "selected" : ""}
              title={title}
              onClick={() => openChat(id)}
            >
              {branchId ? (
                <GitBranch aria-label="Branched chat" />
              ) : (
                <MessageSquare />
              )}
              <span>{title}</span>
              {branchId && <code>{id.slice(0, 4)}</code>}
            </button>
          );
        })}
        <div className="foot">
          <button
            aria-label="Settings"
            aria-haspopup="dialog"
            onClick={() => {
              menu(false);
              note("");
              showSettings(true);
            }}
          >
            <Gear />
            <span>
              Settings
              <small>
                {datasets.length}{" "}
                {datasets.length === 1 ? "dataset" : "datasets"}
              </small>
            </span>
            <ChevronRight />
          </button>
        </div>
      </aside>
      <main ref={workspace}>
        <header>
          <button
            className="hamb"
            aria-label="Menu"
            onClick={() => menu(!mobile)}
          >
            <PanelLeft />
          </button>
          <div className="compact-brand">
            <StrandMark /> Strand
          </div>
          <DatasetSwitch
            datasets={datasets}
            current={ds}
            select={(id) => {
              if (id !== ds) open(selected.current.get(id) ?? viewFor(id));
            }}
          />
          <button
            className="schema"
            aria-expanded={schema}
            onClick={() => toggle(!schema)}
          >
            <Table2 />
            Schema
          </button>
          <button
            className="upload"
            disabled={uploading}
            onClick={() => pickFile()}
          >
            <Upload />
            {uploading ? "Uploading…" : "Upload SQLite"}
          </button>
          <input
            hidden
            type="file"
            accept=".db,.sqlite,.sqlite3"
            ref={file}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) checkUpload(f);
            }}
          />
        </header>
        {(notice ||
          isError ||
          bindingError ||
          historyError ||
          questionError) && (
          <button
            className="notice"
            aria-live="polite"
            onClick={() => note("")}
          >
            {notice || "Cannot reach the backend"}
            <X />
          </button>
        )}
        {savedId ? (
          <section
            className="thread saved-view"
            aria-label="Saved question history"
          >
            <div className="saved-toolbar">
              <button onClick={() => openChat(chat)}>
                <ArrowLeft /> Back to chat
              </button>
              {setupKey || (
                <button
                  className="primary"
                  aria-label="Run again"
                  disabled={
                    !keyStatus?.configured ||
                    !question ||
                    isLoading ||
                    historyError ||
                    running(savedId)
                  }
                  onClick={() => question && submit(question)}
                >
                  {running(savedId) ? (
                    <>
                      <Activity /> In progress
                    </>
                  ) : (
                    <>
                      <Play /> Run again
                    </>
                  )}
                </button>
              )}
            </div>
            {question && (
              <>
                <small>
                  <Bookmark /> Saved question
                </small>
                <h1>{question.text}</h1>
                {!question.runId && (
                  <p>
                    This question has no linked original answer. A new chat will
                    start with just the selected result.
                  </p>
                )}
                {executions.map((run, i) => (
                  <Result
                    key={run.id}
                    item={run}
                    label={"Run " + (executions.length - i)}
                    reload={reload}
                    branch={branch}
                    branching={working.has("branch:" + run.id)}
                  />
                ))}
                {original && (
                  <Result
                    key={original.id}
                    item={original}
                    label="Original answer"
                    reload={reload}
                  />
                )}
                {!isLoading &&
                  !historyError &&
                  !original &&
                  !executions.length && (
                    <p>
                      No runs yet. Run this question to see its answer here.
                    </p>
                  )}
              </>
            )}
          </section>
        ) : (
          <>
            <section className={turns.length ? "thread" : "empty"}>
              {(!turns.length || connecting) && (
                <div className="intro">
                  <StrandArt file={transfer} />
                  <h1>
                    {connecting ? "Connecting" : "Ask your data"}
                    <em>{connecting ? "…" : "."}</em>
                  </h1>
                  <p aria-live="polite">
                    {connecting ? (
                      <>
                        Adding <strong>{transfer}</strong> to your datasets
                      </>
                    ) : (
                      <>
                        Explore <strong>{name}</strong> in plain language.
                      </>
                    )}
                  </p>
                </div>
              )}
              {turns.map((r) => (
                <Result
                  key={r.id}
                  item={r}
                  onPrompt={r.id === latest?.id ? setUsage : undefined}
                  reload={reload}
                  save={(run) =>
                    act("save:" + run.id, async (current) => {
                      await api("questions", {
                        runId: run.id,
                        chatId: run.chatId,
                        question: run.question,
                      });
                      await client.invalidateQueries({
                        queryKey: ["questions"],
                      });
                      if (current()) note("Question saved");
                    })
                  }
                />
              ))}
              <div ref={bottom} style={{ scrollMarginBottom: 170 }} />
            </section>
            <div className="composer">
              <textarea
                ref={input}
                aria-label="Ask your data"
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
                  keyStatus?.configured === false
                    ? "Add a Sarvam API key to ask a question."
                    : !keyStatus && keyError
                      ? "Could not check the API key. Open Settings to retry."
                      : blocked
                        ? "Working on this chat…"
                        : "Ask a question about your data…"
                }
              />
              <div>
                <small title={name}>
                  <i className={dataset && !isError ? "connected" : ""} />
                  <span>{name}</span>
                </small>
                {setupKey || (
                  <ContextMeter
                    key={slot}
                    model={model}
                    empty={!latest}
                    pending={!!latest && active(latest)}
                    tokens={
                      usage?.runId === latest?.id ? usage?.tokens : undefined
                    }
                  />
                )}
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
                {prompts.map(({ label, icon: Icon, text = label }) => (
                  <button
                    key={label}
                    title={text}
                    disabled={!keyStatus?.configured}
                    onClick={() => {
                      type(text);
                      input.current?.focus();
                    }}
                  >
                    <span>
                      <Icon />
                      <ArrowUpRight />
                    </span>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </main>
      {choice && (
        <ConfirmUpload
          choice={choice}
          cancel={() => chooseUpload(undefined)}
          confirm={(target) => {
            chooseUpload(undefined);
            act("upload", (current) => upload(choice.file, current, target));
          }}
        />
      )}
      {settingsOpen && (
        <Settings
          onKeyChange={(status) => client.setQueryData(["api-key"], status)}
          onClose={(saved) => {
            showSettings(false);
            if (saved) note("Workspace settings saved");
          }}
        />
      )}
      {schema && (
        <>
          <button
            className="shade"
            aria-label="Dismiss schema"
            onClick={() => toggle(false)}
          />
          <div className="drawer" role="dialog" aria-label="Schema">
            <h2>Schema</h2>
            <button
              className="close-schema"
              autoFocus
              onClick={() => toggle(false)}
            >
              <X />
              Close
            </button>
            <div className="schema-name">
              <Database /> {name}
            </div>
            {dataset?.revision && (
              <button
                className="update-data"
                disabled={uploading}
                onClick={() => pickFile(dataset)}
              >
                <Upload /> Update data
              </button>
            )}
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
        </>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>,
);
