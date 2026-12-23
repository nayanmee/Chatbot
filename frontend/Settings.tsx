import { FormEvent, useEffect, useRef, useState } from "react";
import { Cpu, Database, History, RotateCcw, X } from "lucide-react";
import "./settings.css";

const sections = [
  {
    heading: "Execution limits",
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
      [
        "sqlTimeoutSeconds",
        "SQL query timeout",
        "Time allowed per query in new web and CLI runs.",
        "seconds",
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
        "Allow space for the temporary upload and the saved database.",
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
        "Summarize older messages when chat history reaches this estimate. The model’s context limit stays fixed.",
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
  bounds: Record<Key, { min: number; max: number | null }>;
};
const DISK_ONLY = -1;
const keys = sections.flatMap(({ fields }) => fields.map(([key]) => key));

export function Settings({ onClose }: { onClose: (saved: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Values>();
  const [diskOnly, setDiskOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);

  function edit(values: Values, defaults: Values) {
    const useDisk = values.uploadMb === DISK_ONLY;
    setDiskOnly(useDisk);
    setDraft(
      useDisk
        ? {
            ...values,
            uploadMb: defaults.uploadMb > 0 ? defaults.uploadMb : 32,
          }
        : values,
    );
  }

  async function load() {
    setError("");
    setSnapshot(undefined);
    setStale(false);
    try {
      const r = await fetch("/api/settings", { cache: "no-store" });
      if (!r.ok) throw Error();
      const next: Snapshot = await r.json();
      setSnapshot(next);
      edit(next.values, next.defaults);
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
    if (key === "uploadMb" && diskOnly) return true;
    const { min, max } = snapshot.bounds[key];
    return (
      Number.isSafeInteger(draft[key]) &&
      draft[key] >= min &&
      (max == null || draft[key] <= max)
    );
  }
  const values = diskOnly && draft ? { ...draft, uploadMb: DISK_ONLY } : draft;
  const changed = keys.some((key) => values?.[key] !== snapshot?.values[key]);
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
        body: JSON.stringify({ version: snapshot.version, values }),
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
                  const automatic = key === "uploadMb" && diskOnly;
                  const range =
                    max == null
                      ? "Minimum " + min + " MB"
                      : min.toLocaleString() + "–" + max.toLocaleString();
                  const invalid = !valid(key);
                  const update = (value: number) => {
                    setDraft({ ...draft, [key]: value });
                    setError("");
                  };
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
                            max={max ?? undefined}
                            disabled={automatic}
                            placeholder={automatic ? "No size cap" : ""}
                            step={1}
                            required
                            inputMode="numeric"
                            aria-describedby={
                              key + "-description " + key + "-range"
                            }
                            aria-invalid={invalid}
                            value={
                              automatic || Number.isNaN(draft[key])
                                ? ""
                                : draft[key]
                            }
                            onChange={(e) => update(e.target.valueAsNumber)}
                          />
                          {!automatic && <span>{unit}</span>}
                        </div>
                        <small id={key + "-range"}>
                          {automatic ? "Disk space only" : range}
                        </small>
                      </div>
                      {key === "compactTokens" && max != null && (
                        <input
                          type="range"
                          id="compactTokens-slider"
                          className="summary-slider"
                          aria-label="Adjust summary threshold"
                          aria-describedby="compactTokens-description"
                          aria-valuetext={
                            invalid
                              ? undefined
                              : draft[key].toLocaleString() + " tokens"
                          }
                          min={min}
                          max={max}
                          step={1}
                          value={invalid ? snapshot.values[key] : draft[key]}
                          onChange={(e) => update(e.target.valueAsNumber)}
                        />
                      )}
                      {key === "uploadMb" && (
                        <label className="disk-only">
                          <input
                            type="checkbox"
                            checked={diskOnly}
                            onChange={(event) =>
                              setDiskOnly(event.target.checked)
                            }
                          />
                          Use available disk space
                        </label>
                      )}
                      {invalid && (
                        <p className="setting-error" role="alert">
                          {max == null
                            ? "Enter a positive whole number of MB."
                            : "Use a whole number from " +
                              min.toLocaleString() +
                              " to " +
                              max.toLocaleString() +
                              "."}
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
              if (snapshot) edit(snapshot.defaults, snapshot.defaults);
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
