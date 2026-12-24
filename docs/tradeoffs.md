# Trade-offs for the design write-up

| Decision | Benefit | Cost |
|---|---|---|
| Restore chats from backend history alone | No browser storage or local state reconciliation | A crash before acknowledgement can lose the request UUID. See below. |
| One active interactive turn per chat | Concurrent tabs cannot overlap conversation turns | A second turn must wait or use another chat. |
| Independent saved runs | Concurrent requests can share a saved question without changing chat memory | Each run needs isolated context and clarification routing. |
| Reopen active saved runs in the web UI | Avoid accidental duplicate model calls across tabs | The server retains joined request UUIDs for retries. |
| Branch only on explicit follow-up | Preserve the original conversation and let each result evolve independently | Copying earlier turns costs storage proportional to the prefix. Traces stay shared. |
| Interrupt all unfinished runs on restart | Predictable recovery without automatic replay | Even queued runs need manual retry. A previous model call may already have been billed. |
| Global startup update | One transaction, no ownership tracking | Unsafe with overlapping instances. A starting instance could mark another instance’s live runs interrupted. |
| In-process executor | Simple local deployment | A backend crash also stops execution. |
| Shared model semaphore | Tools can run while other chats call the model | Limit applies to one service instance only. |
| Active-time budget | Queued runs retain their execution budget | Total elapsed time can exceed 180 s under contention. |
| Immediate permit release and FIFO scheduling | Waiting chats can use capacity during clarification | Even a quick reply may wait behind other calls. Revisit priority only if latency warrants it. |
| SSE for browser updates, REST for commands | Live updates without periodic polling | Reconnecting clients need a way to recover missed events. |
| Collapsed detailed traces | Inspect each call without cluttering the answer | Extra storage and redaction work. Cap payload sizes and mark truncation. |
| Full state recovery | No replay log or client cursor | Each reconnect transfers the entire run trace. |
| CLI streams the same SSE feed as the browser | Live progress through one backend contract | CLI must handle disconnects and restore run state. |
| Native SQLite uploads only | Preserve existing tables and declared types without inference | Users with other formats must convert them before upload. |
| Replace uploaded data under the same ID | Preserve chats and historical results without retaining large database copies | Old rows cannot be restored. Replacement waits for the user to finish active runs and needs temporary disk space. |
| Separate MCP container | Isolate query tools from application storage | Additional service, network and volume configuration. |
| Python MCP service | Direct SQLite authorization and query interruption hooks | Two runtimes. Pin SDK versions and test Java–Python interoperability. |
| MVC + virtual threads | Fits blocking JDBC and supports SSE | SSE writes can block. Isolate subscriber delivery from agent work. |
| Serve built React assets from Spring Boot | Single browser origin and two Compose services | UI changes require rebuilding the backend image for distribution. |
| Structural metadata only at upload | No model cost or stored guesses about meaning | Repeated interpretation may increase token usage. Revisit if quality or cost suffers. |
| Read schema per run | A clarification reuses recent structural hints without another discovery call | The model may need to inspect omitted fields or refresh a schema that changed during the pause. |
| Model-generated SQL | Flexible joins and aggregations across unfamiliar schemas | Requires enforced read-only permissions and resource limits. Valid SQL can still answer the wrong question. |
| One configurable SQL timeout per workspace | A 20-second default lets longer scans finish. Fast queries return immediately. No extra planning or index builds. | A costly query can occupy a worker longer, even on a small dataset. Each run keeps the timeout it started with. |
| Markdown-only answers | One renderer for prose and tables | Model may miscopy values. Revisit tool-backed tables if mismatches occur. |
| Evaluation-only LLM judge | Handles varied Markdown with one judge call per answer | Costs credits and can misgrade. Check known examples and retain evidence. |
| Single agent with self-review and user clarification | No separate verifier call | The agent can miss ambiguity or repeat a SQL logic mistake. |
| Check proposed aggregates against described columns | A pair of competing fields can trigger clarification before SQL even if the model claims a unique match | Covers simple single-table averages and totals with related column names. More complex expressions and other languages still rely on the agent. |
| Conservative answer checks | A clear result can move ahead of setup text locally. Unsupported claims can use the existing correction turn. | Specific wording patterns catch some errors. Offline replays verify handling of known drafts. Live evaluations measure model behavior. |
| Require a basis on SQL and previews | Check prerequisites before reading rows without a separate planning call. An explicit comparison can proceed directly. | The model still judges whether a request is explicit, a prior decision applies or a field is unique. A skipped attempt uses part of the model budget. |
| Dataset-independent instructions and structured clarification | Valid choices and requested caveats survive across schemas | The model may ask an unnecessary question or add unwanted prose. Live evaluations check both behaviors. |
| Require current evidence for factual answers | A saved preference or past answer cannot authorize a new claim. No separate classifier call. | Exact reformats can reuse one previous result. Value checks can reject paraphrases and cannot prove a complex join, filter or every claim in prose. |
| Reserve a query and a final answer | A short budget cannot be consumed by optional compaction | Older turns may be omitted. After a clarification, insufficient budget requires a retry. |
| Recover saved runs by request UUID | A dropped acknowledgement can be confirmed from history without a new charge | A second tab that joined another request may need to retry its alias once to resolve the canonical run. |
| Google ADK with direct Provider adapter | Familiar orchestration and one framework | We own tool-call translation, error handling and compatibility tests. |
| Chat-level memory | Independent preferences and meanings per chat | Users repeat preferences in new chats. |
| Hybrid compaction | Bounds repeated history while retaining older context | Summaries cost a model call and may omit details. Keep preferences and confirmed meanings separately. |
| Resolve presentation preferences from the originating chat at run start | UI and CLI follow current preferences | Identical data may display differently across runs. Prior answers retain their formatting. |
| Explicit save_preference tool | Preferences survive history compaction without a separate extraction model | Requires validation and may add a tool round trip. |
| Bounded user-request snapshot | Saved follow-ups can resolve recent references without replaying stale results | Older implicit references may still require clarification. |
| Count-ratio check | A draft can recheck counts against current SQL before display | Additional latency within the original call cap. Numeric presence cannot prove the correct grouping or catch every error. |
| Percentage comparisons | Check the direction and size of a stated gap against the SQL rows | Recognizes common English phrases with one explicit percentage column and distinct labels. Other phrasing can escape detection. |
| Focused evaluation | Live data checks without paying to grade the rest of the suite | One sample per prompt. Inspect the explanation and keep the full evaluation score separate. |
| Structured clarification options | Both clients render the same ordered choices and allow custom replies | The model can still supply poor options or put choices in prose with an empty array. Validation can request a correction within the call budget. |
| One local workspace key | Verify through the model catalog without generating an answer. Start without editing code. | Catalog access cannot guarantee remaining credits. The owner-only plaintext file requires a trusted host. Keep the history volume private. |

## Lost UUID edge case

1. Browser sends A, crashes, then reloads before A is visible in history.
2. A commits and finishes before the user's resubmission B reaches the backend.
3. B has a new UUID and the chat is idle → a second run can start.

Same-UUID retries still recover A. History restores committed runs. The active-run check prevents overlap only.
