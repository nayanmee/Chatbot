import { useEffect, useRef, useState } from "react";

export type PromptUsage = { runId: string; tokens: number | null };

const format = (n: number) => n.toLocaleString("en-US");

export function ContextMeter({
  model,
  empty,
  pending,
  tokens,
}: {
  model?: { id: string; contextLength: number };
  empty: boolean;
  pending: boolean;
  tokens?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const limit = model?.contextLength;
  const percent = limit && tokens != null ? (tokens / limit) * 100 : null;
  const value =
    percent == null
      ? "—"
      : percent > 0 && percent < 0.01
        ? "<0.01%"
        : Number(percent.toFixed(2)) + "%";

  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div className="context-control" ref={root}>
      <button
        type="button"
        className="context-meter"
        aria-label={
          "Context usage, " + (percent == null ? "unavailable" : value)
        }
        aria-expanded={open}
        aria-controls={open ? "context-details" : undefined}
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="8" stroke="#565f71" />
          {percent != null && (
            <circle
              cx="10"
              cy="10"
              r="8"
              pathLength="100"
              stroke="currentColor"
              strokeLinecap="round"
              strokeDasharray={Math.min(percent, 100) + " 100"}
              transform="rotate(-90 10 10)"
            />
          )}
        </svg>
        Context {value}
      </button>
      {open && (
        <div className="context-popover" id="context-details">
          <strong>Context window</strong>
          {model && <div>{model.id}</div>}
          <div className="context-count" aria-live="polite">
            {tokens != null ? format(tokens) : "—"} /{" "}
            {limit ? format(limit) : "—"} tokens
          </div>
          {empty
            ? "Ask a question to see input tokens here."
            : tokens === undefined && pending
              ? "Waiting for the first model response."
              : tokens == null
                ? "No token count was reported for this prompt."
                : "Input to the last model call, including instructions, messages and tool results. The next prompt may differ."}
        </div>
      )}
    </div>
  );
}
