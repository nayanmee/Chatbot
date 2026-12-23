import { useEffect, useState } from "react";
import {
  Activity,
  Check,
  ChevronRight,
  CircleAlert,
  Clock,
  Copy,
  Timer,
  Sparkles,
  Wrench,
} from "lucide-react";
import "./execution-trace.css";

export type Span = {
  seq: number;
  kind: "MODEL" | "COMPACTION" | "TOOL" | "WAIT";
  name: string;
  status: string;
  input?: string | null;
  output?: string | null;
  started: number;
  ended: number | null;
  promptTokens?: number | null;
};

function time(ms: number) {
  if (ms < 1000) return Math.round(ms) + " ms";
  if (ms < 60000) return +(ms / 1000).toFixed(2) + " s";
  if (ms >= 3600000)
    return (
      Math.floor(ms / 3600000) + "h " + Math.floor((ms % 3600000) / 60000) + "m"
    );
  return Math.floor(ms / 60000) + "m " + Math.floor((ms % 60000) / 1000) + "s";
}

function Payload({ label, text }: { label: string; text: string }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("Copied");
    } catch {
      setFeedback("Copy unavailable");
    }
  }

  return (
    <span className="trace-payload" data-field={label}>
      <span className="trace-field">
        {label}
        <button
          type="button"
          onClick={copy}
          aria-label={"Copy " + label.toLowerCase()}
        >
          {feedback === "Copied" ? <Check /> : <Copy />}
          <span aria-live="polite">{feedback || "Copy"}</span>
        </button>
      </span>
      <code>{text}</code>
    </span>
  );
}

function Step({
  span,
  start,
  scale,
  now,
}: {
  span: Span;
  start: number;
  scale: number;
  now: number;
}) {
  const { kind, name, status, input, output } = span;
  const failed = status === "FAILED";
  const state = status.toLowerCase().replaceAll("_", " ");
  const offset = span.started - start;
  const duration = Math.max(0, (span.ended ?? now) - span.started);
  const Icon = kind === "WAIT" ? Timer : kind === "TOOL" ? Wrench : Sparkles;
  const timing = "Start +" + offset + " ms · Duration " + duration + " ms";
  return (
    <details className="step" data-kind={kind} data-status={status}>
      <summary className="trace-grid">
        <span className="trace-name">
          <ChevronRight className="trace-chevron" />
          <Icon className="trace-kind" aria-label={kind.toLowerCase()} />
          <span>{name}</span>
        </span>
        <span className="trace-status" title={state}>
          {status === "COMPLETED" ? (
            <Check aria-label="Completed" />
          ) : (
            <>
              {failed ? <CircleAlert /> : <Clock />}
              {state}
            </>
          )}
        </span>
        <span className="trace-time" title={timing}>
          {time(duration)}
        </span>
        <span className="trace-track" aria-hidden="true" title={timing}>
          <span
            className="trace-bar"
            style={{
              left: `min(${(100 * offset) / scale}%, 100% - 3px)`,
              width: (100 * duration) / scale + "%",
            }}
          />
        </span>
      </summary>
      <div className="trace-detail">
        <div className="trace-meta">
          <strong>{state}</strong>
          <span>{timing}</span>
        </div>
        {input || output ? (
          <pre>
            {input && <Payload label="Input" text={input} />}
            {output && (
              <Payload label={failed ? "Error" : "Output"} text={output} />
            )}
          </pre>
        ) : (
          <p>
            {kind === "WAIT"
              ? "Time spent waiting for a model permit."
              : "No input or output recorded."}
          </p>
        )}
      </div>
    </details>
  );
}

export function ExecutionTrace({ trace }: { trace: Span[] }) {
  const [open, setOpen] = useState(false);
  const [failedOnly, setFailedOnly] = useState(false);
  const [now, setNow] = useState(Date.now);
  const live = trace.some((span) => span.ended == null);
  const failures = trace.filter((span) => span.status === "FAILED");
  // SSE sends new snapshots only when the state changes.
  useEffect(() => {
    if (!open || !live) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [open, live]);

  // A shared wall clock preserves parallel work, idle gaps and time waiting for a reply.
  const start = trace.length ? Math.min(...trace.map((s) => s.started)) : 0;
  const end = Math.max(
    start,
    ...trace.map((s) => s.ended ?? Math.max(s.started, now)),
  );
  const elapsed = end - start;
  const ticks =
    elapsed === 0 ? [0] : elapsed < 4 ? [0, 1] : [0, 0.25, 0.5, 0.75, 1];
  return (
    <details
      className="execution-trace"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronRight className="trace-chevron" />
        <Activity />
        <span>Execution details</span>
        <span className="trace-count">
          {trace.length} {trace.length === 1 ? "step" : "steps"}
          {trace.length > 0 && " · " + (live && !open ? "Live" : time(elapsed))}
        </span>
        {failures.length > 0 && (
          <span className="trace-failed">{failures.length} failed</span>
        )}
      </summary>
      {/* Keep rows mounted so Tab works immediately, before the native toggle event. */}
      {trace.length ? (
        <div className="trace-panel">
          <div className="trace-toolbar">
            <strong>Waterfall</strong>
            <span className="trace-legend">
              <span>Model</span>
              <span>Tool</span>
              <span>Wait</span>
            </span>
            {failures.length > 0 && (
              <button
                type="button"
                aria-pressed={failedOnly}
                onClick={() => setFailedOnly(!failedOnly)}
              >
                Failed only
              </button>
            )}
          </div>
          <div className="trace-grid trace-header" aria-hidden="true">
            <span>Step</span>
            <span className="trace-time">Duration</span>
            <span className="trace-axis">
              {ticks.map((tick) => (
                <span key={tick}>
                  {tick === 0 ? "0" : time(tick * elapsed)}
                </span>
              ))}
            </span>
          </div>
          {(failedOnly && failures.length ? failures : trace).map((span) => (
            <Step
              key={span.seq}
              span={span}
              start={start}
              scale={elapsed || 1}
              now={now}
            />
          ))}
        </div>
      ) : (
        <p className="trace-empty">No steps recorded yet.</p>
      )}
    </details>
  );
}
