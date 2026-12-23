import { FormEvent, useEffect, useRef, useState } from "react";
import { Cpu, Database, History, KeyRound, RotateCcw, X } from "lucide-react";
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

export type ApiKeyStatus = {
  configured: boolean;
  source: "saved" | "environment" | "none";
  revision: string;
  hasEnvironment: boolean;
};
const keyEndpoint = "/api/settings/api-key";
// Never display a response body that could include submitted credentials.
const keyErrors: Partial<Record<number, string>> = {
  400: "Invalid API key. Check the key and retry.",
  402: "Check your Sarvam credits and billing, then retry.",
  403: "This key does not have access to the configured model.",
  429: "Sarvam’s request limit was reached. Please retry later.",
  500: "Could not update the key on this server. Check the server and retry.",
  503: "Sarvam verification is unavailable. Please retry later.",
};

function ApiKeySettings({
  disabled,
  updating,
  setUpdating,
  onKeyChange,
}: {
  disabled: boolean;
  updating: boolean;
  setUpdating: (busy: boolean) => void;
  onKeyChange?: (status: ApiKeyStatus) => void;
}) {
  // The draft lives only in the masked input, outside the limits form.
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<ApiKeyStatus>();
  const [hasDraft, setHasDraft] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function load(refresh = false) {
    setError("");
    setHasDraft(false);
    try {
      const r = await fetch(keyEndpoint, { cache: "no-store" });
      if (!r.ok) throw Error();
      const next: ApiKeyStatus = await r.json();
      setStatus(next);
      if (refresh) onKeyChange?.(next);
    } catch {
      setError("Could not load the API key status.");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function change(remove: boolean) {
    const key = input.current?.value.trim();
    if (!status || disabled || updating || (!remove && !key)) return;
    setUpdating(true);
    setError("");
    setMessage("");
    try {
      const r = await fetch(
        keyEndpoint,
        remove
          ? { method: "DELETE", headers: { "If-Match": status.revision } }
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ apiKey: key, revision: status.revision }),
            },
      );
      if (r.status === 409) {
        setStatus(undefined);
        setRemoving(false);
        setError(
          "The API key changed in another window. Reload before trying again.",
        );
        return;
      }
      if (!r.ok) {
        setError(
          keyErrors[r.status] ??
            (remove
              ? "Could not remove the saved key. Please retry."
              : "Could not verify the API key. Check it and retry."),
        );
        return;
      }
      const next: ApiKeyStatus = await r.json();
      if (input.current) input.current.value = "";
      setHasDraft(false);
      setRemoving(false);
      setStatus(next);
      setMessage(remove ? "Saved key removed." : "Key verified and saved.");
      onKeyChange?.(next);
    } catch {
      setStatus(undefined);
      setRemoving(false);
      setError("Could not confirm the update. Reload the key status to check.");
    } finally {
      setUpdating(false);
    }
  }

  return (
    <form
      className="api-key-settings"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (!removing) void change(false);
      }}
    >
      <fieldset disabled={disabled || updating}>
        <legend>
          <KeyRound /> Model access
        </legend>
        <div className="api-key-title">
          <label htmlFor="sarvam-api-key">Sarvam API key</label>
          {status && (
            <small className={status.configured ? "key-active" : ""}>
              {status.source === "saved"
                ? "Saved locally"
                : status.source === "environment"
                  ? "Using environment key"
                  : "No key set"}
            </small>
          )}
        </div>
        <p id="key-help">
          One key for this local workspace, saved separately from limits.
          {status?.configured && " Enter a new key to replace it."}
        </p>
        {status && (
          <>
            <div className="api-key-entry">
              <div className="setting-input">
                <input
                  id="sarvam-api-key"
                  ref={input}
                  type="password"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-describedby="key-help"
                  aria-invalid={!!error && !removing}
                  placeholder={
                    status.configured ? "••••••••" : "Paste your key"
                  }
                  disabled={removing}
                  onChange={(event) => {
                    setHasDraft(!!event.target.value.trim());
                    setMessage("");
                    setError("");
                  }}
                />
              </div>
              <button
                type="submit"
                className="primary"
                disabled={!hasDraft || removing}
              >
                Verify and save
              </button>
            </div>
            {status.source === "saved" &&
              (removing ? (
                <div className="api-key-remove">
                  <p>
                    {status.hasEnvironment
                      ? "Remove this key and switch back to the environment key?"
                      : "Remove this key? New questions will need another key."}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setRemoving(false);
                      setError("");
                    }}
                  >
                    Keep key
                  </button>
                  <button
                    type="button"
                    className="key-danger"
                    onClick={() => change(true)}
                  >
                    Confirm removal
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="key-danger"
                  onClick={() => {
                    setRemoving(true);
                    setMessage("");
                    setError("");
                  }}
                >
                  Remove saved key
                </button>
              ))}
          </>
        )}
        {error && (
          <div className="api-key-error" role="alert">
            {error}
            {!status && (
              <button type="button" onClick={() => load(true)}>
                Reload key status
              </button>
            )}
          </div>
        )}
        <div role="status" className="key-active">
          {updating
            ? removing
              ? "Removing saved key…"
              : "Verifying with Sarvam…"
            : !status && !error
              ? "Loading API key status…"
              : message}
        </div>
      </fieldset>
    </form>
  );
}

export function Settings({
  onClose,
  onKeyChange,
}: {
  onClose: (saved: boolean) => void;
  onKeyChange?: (status: ApiKeyStatus) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Values>();
  const [diskOnly, setDiskOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updatingKey, setUpdatingKey] = useState(false);
  const busy = saving || updatingKey;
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
  const canSave = changed && keys.every(valid) && !busy && !stale;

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
        if (!busy) onClose(false);
      }}
    >
      <div className="settings-layout">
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
            disabled={busy}
            onClick={() => onClose(false)}
          >
            <X />
          </button>
        </div>
        <div className="settings-body">
          <ApiKeySettings
            disabled={saving}
            updating={updatingKey}
            setUpdating={setUpdatingKey}
            onKeyChange={onKeyChange}
          />
          <form id="workspace-limits" onSubmit={save} noValidate>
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
          </form>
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
            disabled={!snapshot || busy || stale}
            onClick={() => {
              if (snapshot) edit(snapshot.defaults, snapshot.defaults);
              setError("");
            }}
          >
            <RotateCcw /> Restore defaults
          </button>
          <button type="button" disabled={busy} onClick={() => onClose(false)}>
            Cancel
          </button>
          <button
            className="primary"
            form="workspace-limits"
            disabled={!canSave}
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
