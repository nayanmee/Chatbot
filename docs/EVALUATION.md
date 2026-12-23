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

## Local fixture check

From the repository root with Python 3.9+ and SQLite 3.24+ (fixture generator only. For the full suite install the MCP dependencies in the README)

```sh
python3 -m unittest discover -s tests -v
python3 demo/support.py seed support.db
python3 demo/support.py batch support.db
```

These tests check fixture values and reference SQL. Model-generated SQL still needs the live smoke test.

## Run checks · verified offline

- Five simultaneous saved executions (three CLI submissions and two web API submissions) → five visible, two held, third enters after one release, all complete, peak two.
- Ten simultaneous duplicate submissions → same ID and one provider invocation. Recover by key after restart. Changed payload rejected. Fresh key produces independent result.
- Limit one → provider error frees capacity. Busy interactive turn returns active ID.
- Simulated abandoned queued and running rows → startup marks interrupted, zero automatic provider calls.

## Memory and streaming checks

- Live HTTP → pause on bot vs human, disconnect, reply with human and a precision preference. First answer had correct averages but mislabeled total rows as answered rows. Tightened counting instructions.
- Restart → repeat with saved precision. Counts and averages matched SQLite. Prior answer preserved. The instruction change cannot guarantee future SQL correctness.
- Live CLI → receive SSE prompt, reply on stdin, finish same run. Orders fastest at 159.8 seconds after demo batch.
- Offline → restart and compare trace, reject duplicate reply, run another chat with cap one during pause, force compaction, check saved meanings and updated formatting.

## Browser checks

- Chrome → support SLA, inspect execution details, save, upload e-commerce fixture, inspect schema, calculate paid revenue, reload and return to the saved support history.
- Fresh Returns 240/300 (80%). Separate post-batch fixture 240/320 (75%). Paid category totals matched SQLite (Audio 2500 INR, Books 1200 INR).
- Mobile viewport 390 × 844 → invalid upload rejected and a saved rerun created a second entry.
