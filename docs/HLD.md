# Strand · HLD review

[Requirements](requirements.md) · [Detailed decisions](architecture.md) · [Trade-offs](tradeoffs.md) · [Plan](PLAN.md)

## Deployment

```text
 React browser       Interactive CLI
        └────── REST + SSE ───────┘
                    │
      ┌─────────────▼──────────────┐
      │ Java 21 · Spring Boot MVC  │── RW ── Private SQLite
      │ Chat, runs, trace, history │         chats, runs, events
      │ Virtual threads · ADK      │
      │ Direct model adapter         │── 2 permits ── Model API
      └──────┬───────────────┬─────┘               DeepSeek V4.1 Flash
             │               │
       MCP over HTTP         │ RW upload + demo batch
             ▼               ▼
      Python MCP ── RO ── Shared SQLite files
```

- Two Compose services. Spring serves the built UI. Only Spring publishes a host port.
- Fresh clone + Docker Compose → one startup command. Seed support once. Configure one local key in Settings or through `STRAND_API_KEY`.
- Startup → mount volumes → migrate state → recover interrupted runs → check MCP readiness → accept requests.
- Upload a standalone e-commerce SQLite file in the UI. Validate, publish under generated ID and register. Discover unfamiliar tables, fields and types without schema edits.
- MCP binds the selected dataset server-side. Read-only mount and connection, operation allowlist, single statement, query and output limits.

## One execution

1. UI or CLI submits a request UUID. Atomically recover a duplicate or persist a new run before dispatch.
2. Return run ID. Backend continues if the client disconnects. Reconnect with full state and live updates.
3. Load chat context or saved intent. Compact older turns if needed. Show progress.
4. ADK calls the model through a shared fair semaphore. Release immediately on completion. Include compaction and follow-ups.
5. For data requests, the model selects MCP discovery, preview or SQL tools. Persist sanitized events before SSE. Feed results back to the model.
6. Ambiguous field → ask_user → persist pending call → release resources → resume same run on UI or CLI reply.
7. Store the final Markdown or useful failure and timestamps. Answer first, collapsed trace with timings, tokens when available and redacted details.

## Intent routing

The first model call chooses a tool. No separate classifier or extra model call is needed for social replies.

```text
Standalone greeting, thanks or help → respond_conversationally → backend reply → end
Data request, even with a greeting  → normal agent flow → evidence checks
```

Only the backend writes the conversational reply. Help can suggest questions using the selected schema. Data claims still require evidence.

## What survives

| Event | Result |
|---|---|
| New chat | Independent ADK session. Explicit preferences survive history compaction. |
| Update uploaded data | Validate and replace the idle dataset's file. Keep its ID, chats and saved history. New runs discover the current schema. |
| Saved rerun | Query fresh rows with saved meanings and presentation preferences at run start. Group results in saved history. |
| Continue in new chat | Copy earlier completed turns, the chosen answer and its preferences once. Future turns belong to the new chat. |
| Same UUID and payload | Same run, including after completion. Changed input returns 409. |
| Deliberate rerun | New UUID, new history entry. |
| Browser or CLI closes | Execution continues. Reload from persisted history. |
| Backend restart | Interrupt unfinished runs before accepting traffic. No automatic paid replay. Manual retry can incur another charge. |

## Demo and independent check

**Support operations manager** · 1,200 synthetic chats · 300 per queue

> For each queue, what percentage of chats received their first human reply within five minutes? Show met and total counts. Count unanswered chats as misses.

| Queue | Web baseline | CLI after batch |
|---|---:|---:|
| Returns | 240/300 · 80% | 240/320 · 75% |
| Payments | 270/300 · 90% | 270/300 · 90% |
| Orders | 285/300 · 95% | 285/300 · 95% |
| Delivery | 255/300 · 85% | 255/300 · 85% |

- First human reply ≤300 seconds qualifies. Ignore bot replies. Include all chats in denominator.
- Save and run in UI → close browser → append 20 Returns misses with stable IDs → run via CLI → reopen both traces. A second batch invocation must not duplicate rows.
- Expected drop of five percentage points. Check 299, 300, 301 seconds and unanswered cases offline.
- Second upload → e-commerce orders and items. Verify a question using unrelated field names without support-specific logic.

## Execution policy

- Allow one active interactive turn per chat. Give each deliberate saved execution isolated run context, even for the same saved question. Route clarification by run and tool-call ID.
- Saved runs never occupy the interactive slot. All runs share the model limiter.
- Repeated web clicks open the active saved run. Independent CLI/API requests can still run concurrently.

## Recovery details for LLD
- Include WAITING_FOR_USER in startup interruption to match the all-unfinished policy.
- CLI prints its request UUID before submission and accepts it on retry. Browser restores persisted runs. A lost pre-acknowledgement UUID remains a documented limitation.

## Verification gates

- Fake model → five distinct requests across clients, hold two calls, observe all five runs, release one, observe third start, drain all, peak ≤2.
- Race duplicate UUIDs, lose a response, rerun deliberately. Verify histories and traces survive restart.
- Real integration → ADK ↔ Provider tool-call IDs, Python MCP isolation, pause and resume. Compare displayed counts against independent expectations.
- Fresh-clone startup, offline tests, 2–3 minute demo, one-page design decisions and sanitized chronological sessions remain delivery work.
