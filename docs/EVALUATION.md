# Basic evaluation

## Required offline tests · no credits

| Case | Pass condition |
|---|---|
| SLA rule | First human reply at 299 or 300 seconds qualifies. 301 and unanswered miss. Ignore bots. Returns moves from 240/300 (80%) to 240/320 (75%). Other queues stay unchanged. |
| Duplicate requests | Race identical UUIDs and retry after a lost response. One run, one execution, same result. Fresh UUID → new history entry. |
| Concurrency | Submit five distinct runs through both clients. Hold two fake calls open and see five runs. Release one, observe a third start before releasing the other. All finish, peak two. |

## One opt-in live smoke test

- Ask the [demo question](HLD.md#demo-and-independent-check) against the baseline with DeepSeek V4.1 Flash through Sarvam.
- Inspect the actual tool result. Check the final Markdown with one separate judge call against the four expected rows and labeled units.
- Report pass, fail or review with a short reason. A judge error is never a pass. No judge in regular chat or offline tests.

Defer efficiency scoring, broader prompts and judge calibration until the chatbot works.
