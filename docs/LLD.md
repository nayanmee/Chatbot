# Low-level design

## 1 · Domain model — proposed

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

## Implemented chat lifecycle

- SQLite runs hold full turn history. Rehydrate ADK with the same chat ID and completed interactive turns. Saved executions use an isolated session ID.
- Long-running ask_user → atomic pending question and WAITING_FOR_USER. Reply transaction matches run + call ID and requeues once. A fresh ADK invocation sees the clarification and may repeat discovery. Model-call budget spans invocations.
- Durable trace rows record waits, model requests, compaction and tool calls. SSE reads a consistent snapshot every 150 ms per connected viewer and sends only changes, plus heartbeat comments.
- One application database per instance. Restart interrupts unfinished runs and open trace rows. No automatic provider replay.
