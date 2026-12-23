import { FormEvent, useEffect, useRef, useState } from "react";
import { Cpu, Database, History, RotateCcw, X } from "lucide-react";
import "./settings.css";

const sections = [
  {
    heading: "Model execution",
    icon: Cpu,
    fields: [
      [
        "modelLimit",
        "Concurrent model calls",
        "Shared by web and CLI. Active calls finish if you lower the limit.",
        "calls",
      ],
      [
        "maxModelCalls",
        "Model calls per run",
        "Includes summaries and retries. Higher limits can use more credits.",
        "calls",
      ],
    ],
  },
  {
    heading: "Dataset uploads",
    icon: Database,
    fields: [
      [
        "uploadMb",
        "Maximum file size",
        "Largest SQLite file accepted in a single upload.",
        "MB",
      ],
      [
        "maxColumns",
        "Columns per database",
        "Total columns across all tables. Existing datasets remain available.",
        "columns",
      ],
    ],
  },
  {
    heading: "Chat history",
    icon: History,
    fields: [
      [
        "compactTokens",
        "Summary threshold",
        "Summarize older messages at this estimated token count.",
        "tokens",
      ],
      [
        "recentTurns",
        "Recent turns to keep",
        "Keep this many question and answer pairs in full during summaries.",
        "turns",
      ],
    ],
  },
] as const;

type Key = (typeof sections)[number]["fields"][number][0];
type Values = Record<Key, number>;
type Snapshot = {
  version: number;
  values: Values;
  defaults: Values;
  bounds: Record<Key, { min: number; max: number }>;
};
const keys = sections.flatMap(({ fields }) => fields.map(([key]) => key));

export function Settings({ onClose }: { onClose: (saved: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Values>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);

  async function load() {
    setError("");
    setSnapshot(undefined);
    setStale(false);
    try {
      const r = await fetch("/api/settings", { cache: "no-store" });
      if (!r.ok) throw Error();
      const next: Snapshot = await r.json();
      setSnapshot(next);
      setDraft(next.values);
    } catch {
      setError(
        "Could not load workspace settings. Check the server and retry.",
      );
    }
  }

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    void load();
    return () => modal.close();
  }, []);

  function valid(key: Key) {
    if (!snapshot || !draft) return false;
    const { min, max } = snapshot.bounds[key];
    return (
      Number.isInteger(draft[key]) && draft[key] >= min && draft[key] <= max
    );
  }
  const changed = keys.some((key) => draft?.[key] !== snapshot?.values[key]);
  const canSave = changed && keys.every(valid) && !saving && !stale;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!snapshot || !canSave) return;
    setSaving(true);
    setError("");
    try {
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: snapshot.version, values: draft }),
      });
      if (r.ok) {
        onClose(true);
        return;
      }
      setStale(r.status === 409);
      setError(
        (await r.json()).error || "Could not save settings. Please retry.",
      );
    } catch {
      setError(
        "Could not confirm the update. Reload settings to check the saved values.",
      );
      setStale(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      className="settings"
      aria-labelledby="settings-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose(false);
      }}
    >
      <form onSubmit={save} noValidate>
        <div className="settings-head">
          <div>
            <h2 id="settings-title">Workspace settings</h2>
            <p>
              Concurrency changes immediately. Other limits apply to new runs
              and uploads.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close settings"
            disabled={saving}
            onClick={() => onClose(false)}
          >
            <X />
          </button>
        </div>
        <div className="settings-body">
          {!snapshot && !error && <p role="status">Loading settings…</p>}
          {snapshot &&
            draft &&
            sections.map(({ heading, icon: Icon, fields }) => (
              <fieldset key={heading} disabled={saving || stale}>
                <legend>
                  <Icon />
                  {heading}
                </legend>
                {fields.map(([key, title, description, unit]) => {
                  const { min, max } = snapshot.bounds[key];
                  const range =
                    min.toLocaleString() + "–" + max.toLocaleString();
                  const invalid = !valid(key);
                  return (
                    <div key={key} className="setting">
                      <div>
                        <label htmlFor={key}>{title}</label>
                        <p id={key + "-description"}>{description}</p>
                      </div>
                      <div className="setting-value">
                        <div className="setting-input">
                          <input
                            type="number"
                            name={key}
                            id={key}
                            min={min}
                            max={max}
                            step={1}
                            required
                            inputMode="numeric"
                            aria-describedby={
                              key + "-description " + key + "-range"
                            }
                            aria-invalid={invalid}
                            value={Number.isNaN(draft[key]) ? "" : draft[key]}
                            onChange={(e) => {
                              setDraft({
                                ...draft,
                                [key]: e.target.valueAsNumber,
                              });
                              setError("");
                            }}
                          />
                          <span>{unit}</span>
                        </div>
                        <small id={key + "-range"}>{range}</small>
                      </div>
                      {invalid && (
                        <p className="setting-error" role="alert">
                          Use a whole number from {min.toLocaleString()} to{" "}
                          {max.toLocaleString()}.
                        </p>
                      )}
                    </div>
                  );
                })}
              </fieldset>
            ))}
        </div>
        {error && (
          <div className="settings-error" role="alert">
            {error}
            {(stale || !snapshot) && (
              <button type="button" onClick={load}>
                Reload settings
              </button>
            )}
          </div>
        )}
        <div className="settings-foot">
          <button
            type="button"
            className="restore"
            disabled={!snapshot || saving || stale}
            onClick={() => {
              setDraft(snapshot?.defaults);
              setError("");
            }}
          >
            <RotateCcw /> Restore defaults
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => onClose(false)}
          >
            Cancel
          </button>
          <button className="primary" disabled={!canSave}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
