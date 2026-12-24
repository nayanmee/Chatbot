# Execution ownership

## Agreed

- Backend owns accepted runs, even after the browser disconnects.
- Database stores chat messages, run status, tool events and answers or failures.
- Reopening a chat loads its history and reconnects to any active run.

```mermaid
sequenceDiagram
    participant UI as Chat
    participant B as Backend
    participant D as Database
    UI->>B: Submit question
    B->>D: Save message and run
    B-->>UI: Run ID
    Note over UI: Browser closes
    B->>D: Record progress and tool activity
    B->>D: Save answer or failure
    UI->>B: Reopen chat
    B->>D: Read messages and runs
    D-->>B: History and latest status
    B-->>UI: Restore chat
```

## Backend restart (single instance)

**Single-instance assumption:** The previous backend must have stopped before recovery starts.

- Failure example → B starts while A is processing R1. B marks R1 interrupted even though A is still working.
- For multiple instances or overlapping restarts, track run ownership and recover only abandoned runs using leases or equivalent coordination.

- Startup → connect to persistent DB → commit recovery transaction → accept traffic.
- Mark all prior QUEUED and RUNNING runs INTERRUPTED. Preserve terminal runs and recorded traces.
- Recovery failure → stay unready and retry startup. No shutdown write required.
- Show “Execution interrupted. Retry to start a new run.”
- No automatic replay. The provider may have billed the interrupted call.
- Explicit Retry → new request ID and run. Another charge is possible.
- Network retry with the original request ID → return the original run and status.

## In-process execution

```mermaid
flowchart LR
    Web & CLI --> API
    subgraph Backend
        API --> E[Background executor]
        E --> M[Shared model call limit]
        E --> MCP[MCP client]
    end
    API --> DB[(Run history)]
    E --> DB
    M --> Provider
```

- One local backend process. No separate worker service or message broker.
- Independent chats can progress concurrently.
- Persist each accepted run before execution so waiting runs remain visible.
- Default capacity across both clients: two model calls. Additional calls wait in-process.

## Model concurrency

- One configurable semaphore per backend instance, shared by web and CLI. Default 2 permits.
- Acquire before each model call, including follow-ups. Release when the call ends, including on error.
- Hold through streaming if used. Release before tool execution or clarification.
- Offline test with a fake model → submit five distinct requests, hold two calls open, verify all five runs are visible, release one, observe a third start while the second stays open, then finish all five. Peak ≤2.

## Chat recovery and duplicate requests

- Reload → fetch backend history before enabling input. Block new interactive turns only while an interactive run is QUEUED, RUNNING or WAITING_FOR_USER. Accept its clarification reply.
- No browser storage dependency. Reuse the request UUID for network retries.
- Backend checks in order, atomically across concurrent submissions.

| Request | Outcome |
|---|---|
| Known UUID, same request | Return original run, even if finished |
| New interactive turn, chat busy | Reject and identify active run |
| New interactive turn, chat idle | Create run |
| Different idle chat | Allow independent run |
| Web click while a saved execution is active | Reopen the active result and its pending clarification |
| Deliberate saved execution, any chat state | Create an isolated run, even for the same saved question |

See [trade-offs](tradeoffs.md) for the lost UUID case.

## Browser communication

- REST → submit, cancel, save and fetch history.
- Server-Sent Events (SSE) → run status, tool activity and final answer.
- Backend history remains authoritative. A dropped stream never cancels a run.

## Full state recovery

- On reconnect, restore current run status, all tool traces and answer or failure from the backend.
- No event replay or browser-persisted cursor.
- Proposed handoff → subscribe first, buffer updates, load snapshot, apply only updates newer than the snapshot.
- Test → finish a tool and the run during reconnect. Verify complete trace, no duplicates and final answer.

## CLI execution

- Submit saved question via REST → print run ID → stream progress and tool activity via SSE → print answer or failure.
- Share browser endpoints and full state recovery. No open browser required.
- Closing the CLI disconnects the viewer. Execution continues and history remains available.

## Dataset onboarding

- Local SQLite datasets. Attach a second dataset through a UI upload.
- Discover tables, columns and available type information automatically.
- Accept native SQLite database files only. Reject unsupported files with a clear message.
- Validate the database content before registration. File extension alone is insufficient.

## Schema discovery

- Upload → validate SQLite file and discover structure. No model call.
- Capture table names, columns, declared types and keys where available.
- Query → model interprets relevant fields in context. Ask the user if meaning is ambiguous.
- Revisit enrichment if answer quality or token usage becomes a problem.
- SQLite is the source of truth for schema. Read current metadata through MCP on each run.
- Persist dataset registration only. No separate schema cache or invalidation. Revisit if profiling shows a bottleneck.

## MCP query tool

- Agreed direction → model generates SQL for a read-only MCP tool.
- Agreed controls → bind the registered dataset server-side, open read-only, accept one statement, authorize operations during SQLite preparation.
- Allow dataset reads and approved analytical functions. Deny all other operations by default.
- Enforce query timeout, SQL length, row and byte limits. Record rejected calls in the trace.
- Disable extension loading. Check defensive mode and trusted-schema settings for uploaded databases.
- Verify driver support before implementation. See [SQLite security guidance](https://www.sqlite.org/security.html).

## Security limitations and future improvements

Strand assumes trusted local use. The backend selects the dataset and MCP enforces read-only SQL independently of the model.

| Limitation | Proposed improvement |
|---|---|
| Prompt injection in user messages, rows or column names can distort answers. | Test direct overrides and malicious datasets against known results. |
| The model could mistake dataset text for a lasting user preference. | Require explicit user confirmation before saving a preference or definition. |
| Read-only queries can expose unnecessary sensitive values to the model or in saved traces. | Restrict sensitive columns and mask values before model calls and trace storage. |

## Agent and clarification

- One agent reviews its own SQL and results. No separate verifier model.
- Ambiguous meaning → agent calls `ask_user` → pause → pass the reply back to the agent before proceeding.
- Retain the clarification for subsequent turns. Keep it local to the chat unless captured in a saved question.
- Persist the pending question and execution context → WAITING_FOR_USER. Release the executor thread.
- Accept a clarification reply for the pending tool call, block unrelated submissions, and resume the same run ID.
- Release the permit immediately when the model call ends, including for `ask_user`. No grace period.
- Resumed calls join the same FIFO wait order as other calls. No reserved capacity.
- CLI displays the question, reads a terminal reply and submits it for the pending tool call. No browser required.
- Save confirmed meanings with the question and supply them as context on reruns. Recheck field availability before reuse.

## Answer presentation and correctness

- Persist the final Markdown answer per run. Render tables in the UI with raw HTML disabled. CLI prints Markdown.
- Lead with the answer. Comparisons need labeled tables with units. Recommendations explain each selection.
- Compare demo answers against tool results. Revisit structured rendering if values diverge or tables render inconsistently.
- Test the demo rule offline with independently expected results, boundary cases and changed data.

## Framework decision

- Java + Google ADK only. One agent → shared permit-limited BaseLlm adapter → model API V2 (DeepSeek V4.1 Flash).
- App owns run IDs, deduplication, persistence, restart policy and REST/SSE.
- Verify tool-call IDs across follow-ups and clarification. Test concurrency, failure cleanup and no automatic paid replay.

## Chat-level memory

- History, preferences and clarifications stay within their originating chat, even when two chats use the same dataset.
- Reopening a chat restores its context. **New chat** starts empty. **Continue in new chat** copies the selected context once.
- One ADK session per interactive chat. Saved runs use isolated context. Agent calls `save_preference` for explicit ongoing preferences.
- Persist structured preferences in chat state and supply them on subsequent turns, even after history compaction.
- One-off instructions apply to the current turn only.

## Saved questions

- Save → question, dataset ID, originating chat ID and confirmed business meanings.
- Rerun from UI or CLI → read the originating chat’s latest presentation preferences at run start. Explicit question instructions take precedence.
- Query current data. Do not replay old tool results or import the entire conversation.
- Preserve the rendered answer per run. Preference changes never reformat history.
- Saved history → original answer plus web and CLI executions, newest first. Reruns leave the interactive conversation unchanged.
- Continue → copy earlier completed turns, selected answer, confirmed meanings and formatting. Keep the same dataset. Exclude later turns and the source summary.
- Check → save at two decimals, switch to zero, rerun via CLI. Earlier answer stays at two decimals.

## Hybrid context compaction

- Configurable token threshold → summarize older completed turns. Keep recent turns and the active tool sequence intact.
- Model context → instructions + preferences + confirmed meanings + summary + recent turns + active run.
- Preserve full history and traces in storage. Never use summarized results as fresh data.
- Compact before agent execution when needed. Show progress over SSE. Summary calls share the semaphore.

## Independent execution limits

| Configurable limit | Initial value |
|---|---:|
| Model calls per run, including compaction | 10 |
| Tool calls per run | 15 |
| Consecutive tool failures | 3 |
| Individual model request | 60 s |
| Individual SQL query | 5 s |
| Cumulative active time per run | 180 s |

- Exclude initial queue time, every semaphore wait and user clarification waits. Track these separately.
- Count active compaction, model requests, tools and orchestration. Resume with the remaining budget.
- Start the model timeout at dispatch after permit acquisition. Cap each operation at the remaining active budget.

## Run observability

- Show live status or final answer first. Keep execution details collapsed by default for live and historical runs, including CLI runs viewed in chat.
- Expand the timeline, then individual calls for sanitized conversation messages, tool arguments and results. Label truncated payloads.
- Plot elapsed time with separate intervals for queue and permit waits, model requests, tools, user wait and orchestration. Show concurrent operations on separate lanes. Count overlapping active intervals once.
- Trace every model and tool attempt, including compaction and failures. Record start, duration, status, sanitized inputs and short result or error. Show model ID and token counts when available.
- Exclude credentials, private model reasoning, raw prompts, full data dumps and exception stacks from chat. Redact before persistence and streaming.
- Proposed → correlate ADK activity, model adapter and application events by run ID. Persist one sanitized timeline locally. No external tracing service required.

## MCP deployment

- Two Compose services → Java ADK McpToolset → internal Streamable HTTP → Python MCP SDK + sqlite3.
- Proposed mounts → shared datasets volume (backend read-write, MCP read-only). Private application volume (backend only).
- Upload → stage outside queryable paths → validate standalone SQLite file → atomically publish under generated ID → register in application DB.
- Backend binds the authorized dataset ID to the run. MCP resolves the ID under its dataset root. No model-supplied paths.
- Demo updates use a separate writer. MCP stays read-only.
- Proposed → backend sets dataset scope in immutable per-run MCP connection headers. Keep the endpoint internal and authenticate backend requests.
- Integration check → initialize, list tools, run concurrent reads against distinct datasets, verify isolation and reject writes.

## Backend stack

- Java 21 + Spring Boot MVC. Spring JDBC with SQLite for application state.
- REST submission → commit run → dispatch to a virtual-thread executor → return run ID.
- ADK adapter consumes RxJava events. Keep blocking JDBC work and permit waits off reactive event threads.
- Persist events before publishing. SseEmitter serves each subscriber independently. Slow or disconnected clients must not stall execution.
- Virtual threads handle waiting. The shared fair semaphore limits model requests.

## Frontend and packaging

- React + TypeScript + Vite. Plain CSS and Lucide icons for chat and controls.
- React Markdown + GFM for answers and tables. Inline timing bars and token counts in execution details.
- TanStack Query for snapshots. Native EventSource for live updates.
- Build assets into Spring Boot. Browser uses one origin for UI, REST and SSE.
- Compose runs two services. Only the backend is published to the host. Python MCP stays internal.
