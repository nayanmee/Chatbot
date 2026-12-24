# Low-level design

## 1 · Domain model

```text
Dataset 1 ─── * Chat 1 ─── * SavedQuestion
                 │                 │
                 └── * Run * ──────┘
                        │
                        └── * RunEvent
```

| Entity | Owns |
|---|---|
| Dataset | Registered SQLite file identity |
| Chat | Dataset binding, conversational history and preferences |
| SavedQuestion | Originating chat, standalone question, dataset reference and confirmed meanings |
| Run | Request UUID, execution kind, entry point, status, timing, answer or failure |
| RunEvent | Ordered activity, sanitized tool details and model timings |

- Every run belongs to one chat. Only saved executions reference a saved question.
- Execution kind and entry point are separate. A web submission can be interactive or saved.
- One active interactive turn per chat. Saved executions share the model cap but have independent contexts.
- Saving a completed turn creates a saved question without adding a run. Link the original run as the baseline.
- A clarification reply targets a pending call in the same run.

## Workspace key

- `GET /api/settings/api-key` → configured, source, environment availability and a random revision. The browser never receives a stored key.
- `POST` with key + revision → fresh Provider `GET /v2/models` → confirm model and window → atomic owner-only file replacement → activate client. Failures leave the prior client and file intact.
- `DELETE` with `If-Match` revision → remove override and restore environment. Stale changes → 409. Missing key → 428 for new runs. History and duplicate requests remain available.
- Web and CLI pin the client at submission, including compaction and clarification. Rotating keys preserves the shared model semaphore.

## Saved history and branching

```text
Chat A    Q1 ─ Q2 ─ Q3 ─ Q4 ─ Q5 (80%) ─ Q6 … Q10
                              └─ Saved history → 75% → 72%
                                                  │
Chat B    Q1 ─ Q2 ─ Q3 ─ Q4 ─ Q5 (75%) ◀──────────┘
                                  └─ New follow-up
```

- `GET /api/questions` returns the exact source `runId`. Web history groups executions by `savedQuestionId`.
- `POST /api/runs` with `coalesce: true` joins the newest active execution of that saved ID. SQLite stores the second key in `joined_requests` so retries still resolve after completion.
- First start snapshots formatting in `run_preferences`. Clarification resumes reuse it. Older runs without a snapshot use empty defaults for branching.
- `POST /api/runs/{id}/branch` accepts a request UUID in `requestId`. Only completed saved runs qualify. A retry returns the same binding. Reused key with a different run → 409.
- One transaction creates a dataset binding, copies completed interactive turns strictly before the source, then copies the chosen result and formatting. Text-only saves without a baseline start with that result and saved meanings.
- `inherited_turns` records each turn’s meanings and references the original trace. The new chat builds its own summary. `GET /api/bindings` includes `branchRunId` for sidebar labels.

## Implemented chat lifecycle

- SQLite runs hold full turn history. Rehydrate ADK with the same chat ID and completed interactive turns. Saved executions use an isolated session ID.
- Long-running ask_user → atomic pending question and WAITING_FOR_USER. Reply transaction matches run + call ID and requeues once. A fresh ADK invocation gets the confirmed meaning and schema hints from that run. Model-call budget spans invocations.
- Durable trace rows record waits, model requests, compaction and tool calls. SSE reads a consistent snapshot every 150 ms per connected viewer and sends only changes, plus heartbeat comments.
- One application database per instance. Restart interrupts unfinished runs and open trace rows. No automatic provider replay.

### Conversational replies

- The first model decision can call `respond_conversationally` alone with exactly one intent (`GREETING`, `THANKS` or `HELP`). No separate classifier or follow-up generation.
- Java supplies the reply. Help examples use the current dataset’s schema, never row values. Factual requests and preferences keep their usual checks.
- A completed conversational tool trace keeps the exchange in visible history but out of future model context, compaction and saved-question references.

### Dataset scope · web and CLI

| Evidence available to the answering step | Response |
|---|---|
| Current SQL or preview rows with values | Require matching values. For direct counts, check the value and distinguish a whole-table read from a filter. Samples cannot establish totals. |
| Schema only | Allow a constrained description of observed names, types and sizes. Otherwise use verified inventory or a scope message. |
| New preference only | Acknowledge new and unchanged settings locally. Explicit one-turn overrides never change the default. |
| Empty result, missing values only or failed read | Explain the outcome with fixed text. |
| No evidence | Redirect to the selected dataset. Withhold the unsupported draft from the model trace. |

- History and clarification resolve intent. Recheck facts on follow-ups and saved runs. An explicit reformat may reuse the immediately previous interactive result with unchanged content and a successful data trace. A pending clarification takes precedence over the final-answer check.
- SQLite must report a read of a dataset table. Literal-only queries and catalog lookups cannot establish row evidence.

### Clarification contract

```json
{"question":"Which response should I use?","options":["First human reply","First bot reply"]}
```

- Missing decision criterion → ask immediately. Uncertain fields → discover tables and columns first. Multiple plausible meanings for one concept → ask before reading rows.
- SQL and preview require a `basis`. Use `specified` for an explicit request, `confirmed` for a user decision and `unique` for a single plausible match after schema discovery.
- Missing basis, absent confirmation or no prior column discovery for `unique` → skip the read and return feedback. A concurrent description cannot qualify. Mixed tool batch with `ask_user` → dispatch only the first question.
- One requested average or total + two competing fields in a simple query → replace the batch with `ask_user` before dispatch. Check the described columns, explicit qualifiers and prior confirmations first. Offer either field, both separately or a custom reply.
- Keep up to 4,096 characters of recent table, column and type hints per active run. Drop them at completion or restart. Every new run discovers fresh schema through MCP.
- Both fields required. Question up to 2,000 characters. Up to 12 distinct, nonblank single-line options of at most 500 characters each. Use `[]` for open questions.
- Invalid arguments → tool feedback within the remaining call budget. A valid call stores the prompt and ordered options atomically. SSE and snapshots include the call ID.
- Web → select, optionally edit, then reply. CLI → enter a listed number or custom text. The submitted text becomes the clarification in memory.
- Existing question-only rows load with empty options. The renderer never infers choices from punctuation.

## Updating an uploaded dataset

- `POST /api/datasets` → new ID. Matching filenames trigger a choice in the client. Only an explicit update replaces data.
- `POST /api/datasets/{id}/update` → multipart file and revision from `GET /api/datasets`. The bundled demo has no revision. Stale selections after another update or a restart return 409.
- Stage beside the destination → check upload limits, SQLite integrity and schema → check revision and active runs → atomic file replacement → refresh schema. Keep the dataset ID and display name.
- Run admission and the final check and swap share one lock on the single backend. Queued, running and waiting web or CLI runs block updates to their dataset. Validation and query execution happen outside the lock.
- Original request UUID → recover the earlier result. New request UUID → run the saved question on the updated data.

## Workspace settings

- `GET /api/model` → configured model ID and context length. Cache the matching Provider catalog entry for six hours. If unavailable, use the last known limit or the documented 1,048,576 tokens and retry after five minutes.
- Each model trace saves nullable `promptTokens` alongside its output. SSE and historical snapshots expose the same value. The chat meter uses the latest finished `MODEL` step in the current turn, excluding compaction and generated tokens.
- The slider and numeric input share `compactTokens` (1–64,000). Compaction estimates chat history at four characters per token and keeps the configured number of recent turns intact.

- `GET /api/settings` → version, effective values, deployment defaults and allowed ranges.
- `POST /api/settings` → version and all seven values. Reject invalid input (400) and stale edits (409). Commit one SQLite row before applying the update.
- Resize the shared fair semaphore in place. Lowering capacity lets existing calls finish while new calls wait.
- Snapshot call, SQL and memory limits per run through clarification. Restart interrupts pending runs and discards those snapshots.
- Uploads → require multipart Content-Length. Check temporary and dataset storage before spooling, reserve space for concurrent transfers and enforce the exact file size after parsing. `uploadMb=-1` skips only the numeric size cap. Existing schemas remain readable up to 2,000 columns.

## Context and answer checks

- **Dataset navigation** · Show only server-confirmed chat bindings. Track the selected chat per dataset. Late acknowledgements clear only their own submitted draft. Unsent drafts remain in the tab until reload.
- **Save** · Optional `runId` must identify a completed interactive turn matching chat and question. Snapshot confirmed meanings through that turn and prior user requests within a 16,000-character budget. Keep the first request and newest requests, marking any omission. Text-only API saves use the current chat. Older saves keep their existing meanings.
- **Rerun** · Bind to the original dataset. Re-read formatting preferences, query current data and omit past answers. Subsequent definition changes affect new saves only.
- **Conversational tool** · Accept `respond_conversationally` alone on the first decision with exactly one `intent` value (`GREETING`, `THANKS` or `HELP`). The backend supplies the terminal reply. The tool accepts no free-form answer.
- **Intent** · Apply the current request, confirmed meanings and compatible chat defaults. Check row meaning, units, boundaries and joins before combining fields.
- **Clarification** · Validate the question and options. Pause for every well-formed request, including choices that combine similarly named fields. Return malformed calls to the model for correction.
- **Budget** · Skip optional compaction if it would spend the last tool call. If clarification leaves only synthesis, stop with a retryable budget error. Flag the last chance to call tools. Reserve the final dispatch for an answer. Invalid output, unsupported counts, predicted effects of missing measurements on a mean and conflicting percentage comparisons share one correction attempt within the remaining budget.
- **Presentation** · Put a clear table or bold numeric result ahead of a standalone field mapping or preference acknowledgement. Preserve caveats and explicit ordering instructions.
- **SQL** · The backend sends the run's `sqlTimeoutSeconds` via `X-SQL-Timeout-Seconds` on MCP requests. MCP advertises and enforces that deadline per query (1–60 s, default 20 s). The model cannot set it. Schema discovery uses separate byte-bounded pages with `total` and `nextOffset` for large schemas. SQL results report tables, observed columns and a scope for simple counts. SQLite checks elapsed time every 1,000 VM instructions. Read-only authorization, 100 rows, 65,536 JSON bytes and the 256-byte `LIKE` pattern limit still apply.
- **Model output** · Reject blank answers and DSML tool markup before Markdown formatting. Never run SQL from answer text. If correction fails or no calls remain, show a failure. Preserve older records and traces, show invalid answers as failed and omit them from chat memory.
- **Restricted lists** · Check the full draft first. For an explicit list-only request with one clear Markdown table, keep the table without surrounding commentary. Preserve requested explanations, caveats and multi-table results. The agent selects the rows.
