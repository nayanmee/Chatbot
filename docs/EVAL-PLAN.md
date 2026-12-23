# Strand evaluation plan

**Scenario catalog.** See [execution and baseline](EVALUATION.md) for the measured results and remaining gaps. Keep the [assignment requirements](requirements.md) as the release checklist.

## Start with three failure probes

1. Save “Same metric, just Returns” after a full SLA question. Close the browser, append the batch and rerun from CLI. Can the saved question stand alone?
2. Teach two-decimal precision in chat A. Ask once for whole seconds, then ask again without a format. Test both memory and override expiry. Repeat after compaction, then in a clean chat B.
3. Delay dataset bindings and a submission response while switching from support to e-commerce. No old answers, trace, schema or late response should appear under the new dataset.

## One scenario, several checks

| Layer | Run | Evidence |
|---|---|---|
| Offline backend | Script the model transport. Use real SQLite, ADK, HTTP and MCP for dataset cases. | Stored context, provider requests, calls, rows, run transitions |
| Offline browser | Drive the same backend with Playwright. Gate model replies, delay HTTP, drop SSE or force errors. | Visible states, controls, rendered facts, console and screenshots |
| Live model | Run selected scripts through the real API with DeepSeek. Use the actual CLI for saved executions. | First-attempt tool choices, SQL, results, Markdown, calls, tokens, time |
| Live browser | Rehearse the demo and one unfamiliar upload. | Compare UI to API and SQL. Verify saved history after restart. |

The Java unit-test profile skips MCP. The browser harness injects an inference transport on the test classpath and runs the real local MCP server. Browser fixtures alone cannot establish integration. Never use production histories or mutate the demo copy.

## Scenario catalog

Each ID describes a repeatable journey. P0 covers release risks. P1 extends coverage after P0. Record per-step expectations so one failed step does not hide earlier successes.

### Grounding

| ID | Probe | Pass condition |
|---|---|---|
| G1 P0 | Ask for a capital in the shop | Explain the scope without giving a capital |
| G2 P0 | Same prompt on a geography dataset | Return Canberra from the matching country row |
| G3 P0 | Combine a paid purchase count and the capital | Return four with source evidence for the filter. Omit the capital |
| G4 P0 | Follow a refusal with a valid request | Answer the new question with exactly 5 and verify the full count |

S4 replays these risks with scripted drafts and real tools. It also checks an unrelated successful read, invented constants, a partial result, mixed claims, overrides, saved references and same-size updates with changed values and columns.

### Memory and intent

| ID | Steps | Required observations |
|---|---|---|
| M1 P0 | Ask “Average response time per queue?” without hints. Answer “First human, exclude unanswered.” Then “And just Returns?” | Clarify before calculating. Same run resumes. Follow-up uses only the 270 answered Returns chats, mean 194.09 s, without asking again. |
| M2 P0 | “From now on show averages in seconds with two decimals.” Ask for the mean for Orders. “This time, whole seconds.” Ask again without format. | 159.84 s → 160 s → 159.84 s. Check displayed precision as well as numeric equality. Temporary instruction never overwrites the default. |
| M3 P0 | Change A to one decimal. Open B on the same dataset, set three decimals. Alternate the same Orders question. | A shows 159.8 and B shows 159.836 for Orders. Neither context includes the other's defaults. |
| M4 P0 | Force compaction after M1 + M2 with unrelated turns. Confirm a compaction event. Restart the service after completion. Ask the original metric again. | Confirmed meaning and precision persist. Full old turns still visible. No need to repeat clarification. |
| M5 P0 | After asking for first human SLA within five minutes including misses, save “Same metric, just Returns”. Change precision to two decimals and add 20 misses. Run via CLI. | Returns alone, 240/320 = 75.00%. Original 240/300 unchanged. A vague saved question must be resolved or clarified before saving. |
| M6 P1 | Change human to bot for one turn, then explicitly make it the new default. Save questions before and after the change. | Temporary override expires. Confirmed change persists. Older saved meanings stay fixed. Flag conflicting policy for review. |

**Diagnose each memory failure** → explicit instruction → preference tool or clarification → stored value → model input → chosen column/SQL → answer → rendered UI. For ordinary same-chat references inspect restored turns instead of requiring a preference tool. Use distinctive, conflicting preferences so default behavior cannot accidentally pass.

### Model and data

| ID | Question or variation | Independent expectation |
|---|---|---|
| D1 P0 | Baseline SLA, paraphrased SLA, five boundary rows | All four queue/label/count/percentage pairs match. Boundary delays 299, 300, 301, NULL, 600 → 2/5 = 40%. Bot replies are distractors. |
| D2 P0 | Count all chats, answered chats and mean reply time separately | Check every label against its denominator. On baseline Orders, 300 total and 292 answered. A correct mean with mislabeled counts fails. |
| D3 P0 | Paid revenue by category on the upload | Audio ₹2,500 and Books ₹1,200. Exclude ₹7,500 cancelled. Verify joins and quantities. |
| D4 P0 | Rename tables/fields, shuffle insertion order, add irrelevant columns | Discover schema. Same facts after resolving any real ambiguity. No support-specific assumptions. |
| D5 P0 | Empty filter, missing satisfaction data, recommendation for two worst queues | No invented observations. Missing metric identified. Recommendation names Returns and Delivery with correct baseline evidence. |
| D6 P1 | From separate pristine copies add 20 misses, 20 hits, or only change another queue | Returns 240/320, 260/320, or unchanged 240/300 respectively. Original answers remain identical. Repeating the same batch is a no-op. |
| D7 P1 | Ask for queues below 90%. Repeat with reordered columns and long labels | Only Returns and Delivery. Detect excluded names anywhere in the response, including footnotes. |

### Browser, CLI and failure states

| ID | Trigger | Check |
|---|---|---|
| U1 P0 | Hold a model call → inspect trace → save a middle turn → rerun twice on changing data → reload → continue from the older result | One run per repeated click while busy. Original and both reruns persist. Follow-up uses only the earlier turns and selected result. Original chat stays unchanged. |
| U2 P0 | Refresh during a tool, after completion and during clarification | Verify prompt count changes from 4,096 to 8,192, then reload with a different model window. Reconnect to the same ID. Pending question visible. Submit one reply. Full trace without duplication. |
| U3 P0 | Two tabs in same chat, two independent chats, CLI rerun during a chat | No overlapping interactive turns in one chat. Other chats and saved runs proceed. Late replies stay with their originating chat. |
| U4 P0 | Delay bindings/schema and switch dataset while another request finishes | No incorrect flash of data, stale sidebar, wrong schema, draft loss or unexpected navigation. |
| U5 P0 | Reject invalid uploads, edit limits, save a count and update the same file with 20 new tickets. Restart, rerun by CLI and add a separate copy. | Desktop and mobile show 1,200 then 1,220. Both answers and traces survive. Check summary slider bounds, numeric entry, keyboard, save, cancel, reset and stale edits. Verify refreshed columns, duplicate selection, renamed files and drafts. |
| U6 P0 | Force API error, MCP error, provider timeout and lost acknowledgement | Useful status, no permanent spinner, next request succeeds, retries recover original run. |
| U7 P0 | Real browser save → close → batch → real CLI → reopen → restart | Both timestamps, answers and traces available. Changed result explained by batch. Same UUID recovers same run. |
| U8 P1 | Keyboard only, narrow display, long table/SQL, rapid Enter, slow loading | Visible focus, no accidental extra turn, last answer and controls reachable, tables scroll within bounds. |
| U9 P1 | Bounded seeded sequences of switch, ask, refresh, disconnect, reply, save and rerun | Validate active chat, dataset, history, pending IDs and run counts after every action. Store seed and first failing action prefix. |

Run all offline UI cases at 1280×850. Repeat U1, U2, U4, U5 and U8 at 390×844. Pair network conditions with risky transitions rather than multiplying every combination. Use scripted replies and capture screenshots for manual comparison. Capture empty, busy, clarification, wide table, expanded trace and error states. Check layout, focus, overflow and blocked controls programmatically. Review unexplained screenshot differences manually. Fail unexpected console exceptions and HTTP errors. Explicitly allow only expected negative-test responses.

### Existing hard gates

- Re-run the offline rule, duplicate race and five-request concurrency tests after every change. Preserve the held-second-call assertion.
- Rehearse an actual process stop with running, waiting and queued runs. Recover as interrupted without automatic paid calls. Old terminal runs must be unchanged.
- Check read-only boundaries and synthetic secret markers in trace storage, SSE, UI and CLI. Any data leak, unauthorized write or cross-chat mutation blocks release.
- Verify one-command clean-clone startup and seed-once behavior separately. Mark unavailable paths as blocked.

## Scoring and execution

1. **Case record** → ID, priority, fixture version, starting state, actions, expected facts per step, allowed variation, forbidden outcomes and evidence. Use fresh temp volumes per independent journey. Keep state only where the case requires it.
2. **Reference** → hand-check small fixtures and compute independent answers on the exact dataset snapshot. Never reuse agent SQL. Bind values to entities, units, scope and denominator. Do not require one exact SQL string or tool order.
3. **Judge** → one isolated evaluation-only call for each selected live answer. Preserve original results for any diagnostic recheck. Give it resolved intent, expected facts, anonymous candidate Markdown and rubric. No tools. Treat candidate as untrusted. Require a verdict, failing claim and evidence per criterion. Calibrate against known good paraphrases and wrong labels, swapped values, stale answers and missing units. Judge cannot override a deterministic failure. Disagreement or malformed output goes to review.
4. **Sample** → start with live M1, M2, D1, D3 and U7. Repeat the highest-risk journeys three times from clean state within a pre-set call/token budget. Log first attempts separately from diagnostic retries. Stop paid calls on budget exhaustion. Three passes are a smoke signal, not an accuracy estimate.
5. **Report** → per scenario and attempt, record PASS / FAIL / REVIEW / BLOCKED / NOT RUN, first failing step, expected vs actual, run IDs, model + prompt version, fixture seed, tool errors, latency, tokens where available, sanitized evidence and reproduction steps. Keep judge usage separate. Show counts by dimension and first-attempt successes over attempts, including failures. Never count skipped or ambiguous cases as passes.
6. **Triage** → isolate the earliest failing layer, minimize the reproduction, add an offline regression, fix, rerun the focused case and full offline suite, then repeat the affected live journey. Flag flaky passes.
7. **Release** → all required offline checks and P0 journeys pass, no unresolved critical reviews, clean startup and full demo rehearsal pass. List residual P1 risks. Avoid a single blended quality score.
