# Requirements · Assignment brief

## Functional

- Bundle ≥1,000 shareable records. Load on first startup.
- Attach another dataset using the same database technology via command or UI.
- Discover tables or collections, fields and available types without manual schemas or code edits.
- Ask about ambiguous fields.
- Support chat, save and rerun in a frontend.
- Run saved questions from CLI through the same backend with frontend closed.
- Expose read-only dataset tools through MCP.
- Use DeepSeek V4.1 Flash via Sarvam Token Factory for tool selection and answers grounded in results.
- Lead with the answer. Show comparison labels, values and units in a table or chart. Explain recommendation choices.
- Show live and historical tool calls for both clients with relevant inputs, status and short results or errors.
- Record run time, status and answer or useful failure. Rerun on current data.

## Non-functional

- Preserve earlier results across restarts. Redact credentials.
- Same request retried or submitted concurrently → one run and recoverable result.
- Intentional rerun → new history entry.
- Single instance → configurable cap of two simultaneous model calls by default across both clients.
- Five distinct requests → accept all, expose status, finish as capacity frees.
- Fresh clone → one command starts Docker Compose backend and readies client after prerequisites and API key.

## Submission checks

- Deadline within 48 hours of agreed start.
- Cloneable repo and README with startup, CLI and test commands.
- Credit-free tests for demo rule, duplicates and concurrency.
- Fake model test → hold two calls, see five runs, release one, observe next start, finish all, peak ≤2.
- Demo in 2–3 minutes → save and run in UI, append reproducible batch, rerun via CLI, explain expected difference using both entries.
- Design ≤1 page → shared components, limit, retries, restart behavior, possible repeat billing, one trade-off and one omission.
- Share readable agent sessions with credentials and unrelated personal information removed.
