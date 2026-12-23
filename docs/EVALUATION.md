# Evaluation

[Scenario catalog](EVAL-PLAN.md) · [Setup](../README.md#setup)

Use a running Docker engine and Compose for P1. The probe copies tracked files into an empty directory, builds a uniquely named project without a key and checks the UI, MCP isolation and startup data. It mutates only its own test data and removes its volumes after verifying recreation.

- S2 exercises key verification with a simulated catalog, restart, stale edits and environment fallback.
- U5 uses synthetic keys on desktop and mobile to check masking, rejected replacement, reload and removal.

| Command | Coverage |
|---|---|
| `./evaluate.sh` | 43 scenarios, 56 attempts at default settings. Requires Chrome and a Sarvam key for live coverage. |
| `./evaluate.sh --offline` | 24 scenarios with no provider calls. Includes the three required credit-free tests, a scripted D1 clarification and a D5 comparison error replay under U6. |
| `./evaluate.sh --focused` | Only D1's five-row upload and D5's recommendation. One live attempt each. Local checks, no paid judge, browser or Docker. |
| `./evaluate.sh --focused=D5` | Rerun only the recommendation. Use `--focused=D1` for only the boundary. |
| `./evaluate.sh --focused=G1` | Choose G1–G4 to test refusal, supported answer, mixed scope or recovery after refusal. One scenario per command, no judge. |
| `./evaluate.sh --resume=RUN_ID` | Resume with the original mode flag. Completed attempts stay unchanged. |
| `./evaluate.sh --resume=RUN_ID --report` | Rebuild the HTML from the same report schema without running tests. Open archived HTML directly for older versions. |
| `node --test frontend/eval/score.test.mjs frontend/eval/scope.test.mjs` | Check scoring, missing trials, temporary preferences, comparisons and request limits. |

## Keeping costs down

- Start offline. Run focused checks only when model behavior needs testing. Inspect the responses and their SQL in the report.
- Focused limits · six calls per selected case including synthesis and follow-ups, 2,048 output tokens per call, 16,000 bytes per request. Stop dispatching at 18,000 reported tokens for the D1/D5 pair, 12,000 for the two-turn G4 case, 9,000 for other single cases or when usage is missing. The last response can cross the token threshold.
- Lower the limits with `EVAL_CALLS` and `EVAL_TOKENS`. Reaching a limit leaves visible gaps. A fresh run starts a new allowance.
- Each mode writes a separate report. A focused pass covers only its selected cases. A full run still requires all scheduled trials.

## Read the result

- Open `evaluations/<run-id>/report.html`. Filter, expand a scenario, inspect traces and enlarge screenshots.
- `results.json` holds original attempts. Optional `reviews.json` records evidence rechecks. `metrics.json` holds the score and any original totals.
- **Scenario pass rate** = scenarios passing every required attempt ÷ all scheduled scenarios. A blocked or inconclusive check never counts as a pass.
- **Judge acceptance** = accepted answers ÷ answers submitted for grading. Excludes calibration and earlier failures that produced no answer. A high rate can coexist with broken workflows.
- **Release** requires a complete full run and every P0 passing. The process exits 1 on missing coverage or an unresolved P0. Offline success alone cannot clear release.
- Compare with the latest completed run matching mode, version, seed, repeat count and judge. Compare screenshots manually. This suite checks functionality and layout constraints, not pixel equality.

## Current checks · Version 4

- **Functional** · Offline scenarios passing across required clients and viewports.
- **Completion and correctness** · Score each against all planned live turns. Missing replies stay in the denominator.
- **Grounding** · Five live turns across G1–G4. Inspect refusals on G2 and the second G4 turn for false positives. Offline runs leave live dimensions untested.
- **Scoring** · Missing trials and explicit NOT RUN results prevent a complete run. Judge acceptance counts original submissions. Calibration uses nine controls.
- **Answer checks** · Bind percentages, counts, recommendations and revenue to their labels. Verify clarification choices, source run IDs, rerun results and SQL evidence.
- **Browser and CLI** · Check the fresh branch answer on screen, a saved retry after a lost acknowledgement, an explicit pending-input exit and a reply from a second client.

- **Same-chat facts** · Keep current evidence separate. Supply up to three earlier interactive turns of successful SQL on the same unchanged test fixture. Omit failed, truncated and oversized calls. Each evidence block has a 4,096-character call budget.
- **Isolation** · Use the dataset ID and file contents to identify the fixture. Saved runs, CLI runs and unknown versions get no earlier results. Never use previous answer prose as evidence.
- **Restricted lists** · Check excluded labels in the entire response. Replay the same e-commerce draft with and without a requested note. Check persisted text and tool counts.
- Compare scores within the same evaluation version. Offline checks cover judge inputs and response handling. A new live run is needed to measure model or judge behavior.

## Version 2 snapshot · December 23

- Build `78a24a2` · One attempt per scenario. 38/39 automated, 13/14 live, 3/3 clarifications before SQL.
- M4 rejected two facts verified in earlier turns. D7 accepted two tables whose notes named excluded groups. Both cases motivated the version 3 checks.

## Offline dataset scope checks

- **S1** · Reject standalone constants, catalog queries and constant-only views or CTEs. Keep ordinary counts, joins and aggregates working.
- **S4** · Replay the same question against the shop and a geography dataset. Confirm the unsupported draft stays out of the answer and trace, then verify the answer against a real SQLite result.
- **S4** · Exercise saved CLI reruns, preference changes, follow-ups and skipped, empty or failed reads. Only the model is scripted. A live run is needed to assess how often the model selects the right tools.

## Offline evidence review · December 23

| Build `3049b7f` · one live attempt per scenario | Automated | Reviewed |
|---|---:|---:|
| Live application | 4/14 | 10/14 |
| Required scenarios | 27/34 | 32/34 |
| All scenarios | 29/39 (74.4%) | 35/39 (89.7%) |

- Checked 34 answers, one pending clarification and 81 successful SQL traces against the original test database. Recomputed the baseline and changed datasets from the rows. No new provider requests.
- **M2, M3, M5 pass.** The stored defaults reached the right model inputs. The CLI refreshed 240/300 to 240/320 and displayed 75.00%. M2 called the two-decimal display unrounded. M3's secondary conversion used whole seconds. The requested primary values and precision were correct.
- **D2, D5, D6 pass.** SQL verifies the extra counts, ranking and boundary cases. Returns and Delivery accounted for 105 of 150 misses. D5 called reply durations timestamps.
- **Release remains blocked.** M1 and M4 skipped clarification. M1 also assumed missing times would increase the mean. M6 calculated before asking. D7 paused on the inclusive boundary and never reached the long labels.
- Raw judge acceptance stays at 19/41. The review includes a separate assessment of prose and four unreadable verdicts. Rebuild with `./evaluate.sh --resume=2026-12-23T16-41-16-968Z --report` when the local archive is present. The review file is bound to the original results by a digest.

### Evaluator changes for future runs

- The independent reference defines correctness. The judge gets bounded, redacted results from successful tools on the matching turn. A formatting restatement can cite its earlier same-chat result. Missing or ambiguous evidence goes to review.
- Check the full stored defaults and the model input across turns. A unit alone cannot prove precision. Check history, summary and preference restoration separately.
- D7 now specifies 300 seconds or less so the test isolates the strict 90% cutoff. The original incomplete attempt still counts against the reviewed score.
- Suite version 2 starts a fresh comparison baseline. All 15 evaluator tests and 24 offline scenarios passed. The new judge prompt has only been tested offline.

## Generic instructions · original scores · December 23

| Build `3049b7f` · one live attempt per scenario | Passed | Failed | Review |
|---|---:|---:|---:|
| Offline | 24/24 | 0 | 0 |
| Live application | 4/14 | 9 | 1 |
| Judge calibration | 1/1 | 0 | 0 |
| Combined | 29/39 (74.4%) | 9 | 1 |

- Release check failed. M1 and M4 skipped clarification. M6 calculated before asking. D7 paused for a boundary decision and did not reach the second fixture.
- M2 and M3 displayed the requested precision. Some instructions were stored under `units`, which the evaluator did not check. D2 and D6 included SQL-backed facts missing from the judge's reference. Original results remain in `results.json`.
- Both regression checks passed. Valid clarification choices reached the user and a requested caveat survived alongside a table.
- 222 model and 46 judge requests used 475,924 reported tokens. Resumed with `EVAL_REPEATS=1`, `EVAL_TOKENS=500000` and `EVAL_CALLS=282`. No live case repeated.

## Earlier results · December 23

| Coverage | Evidence |
|---|---|
| Full run on `32901a0` | 37/39 scenarios (94.9%), 50/52 attempts, 32/34 required. Judge accepted 61/62 answers. D1 and D5 blocked release. |
| Review | M2 kept the default correctly. D5 reversed a comparison despite a correct table. Swapping these two grades left the total unchanged. |
| Offline on `97e8dab` | 24/24 scenarios, 29/29 attempts. Includes both failure replays against ADK and MCP. 15 Java and 10 evaluator tests passed. |
| D1 live | First full-run trial paused to ask about adding bot time. After the fix, 299 and 300 seconds qualified, 2/5 = 40%. |
| D5 live | Returns 80%, Delivery 85%. Checked the ranking, reasoning and all four rows against SQLite. |

- The two live retests used the same app build. D1 used eight requests, leaving four before the shared cap blocked D5. The runner now reserves a final synthesis call within six calls per prompt. Only D5 was retried and used five calls.
- 17 requests including the blocked attempt · 23,887 input and 3,171 output tokens · zero paid judge calls. No new full score.
- M2 now supplies the earlier preference to the judge and checks for a changed setting locally. The paid judge has yet to rerun on the revised reference.

## Previous results · December 23

| Check | Result |
|---|---|
| Full run | 34/39 automatic, 36/39 after SQLite evidence review. All 9 UI/CLI and 8 reliability scenarios passed. |
| Judge | 53/63 accepted. Six rejections lacked reference counts and two malformed grades needed review. Independent checks leave the raw judge acceptance rate unchanged. |
| Follow-up on 008c57d | 3/3 affected prompts passed individually before the next full run. |
| Credit-free repeat on 008c57d | 24/24 including clean Compose startup. 13 Java tests passed. |

- **M6** · Both saved meanings were correct. An aggregate ran before clarification. On retest the agent asked first, then computed 159.84 seconds.
- **D5** · The first recommendation gave the right queues but an incorrect combined share. Retest produced 105 of 150 misses (70%). An offline replay injects the original wrong counts and checks SQL verification.
- **D7** · A long-label answer named excluded rows in a note. The retest listed only Returns and Delivery.
- Full run used 359 requests and 441,034 reported tokens. Three targeted checks used another 18 model calls and 27,255 tokens. The full score excludes those retests.

## Baseline · app revision 59169b2

| Area | Reviewed | Findings |
|---|---:|---|
| Memory | 3/6 | M2 failed to persist a formatting preference once. M5 lost the metric in a saved follow-up. M6 reused human time after changing the default to bot. |
| Data | 3/7 | D1 and D6 stopped for clarification. D4 failed after tool calls on renamed fields. D7 also named queues outside the requested subset. |
| Browser and CLI | 8/9 | U4 displayed a title from the other dataset while bindings loaded, switched back after a late response and discarded drafts on both viewports. |
| Reliability | 8/8 | Five requests, duplicate recovery, controlled concurrency, restart and memory checks passed. |
| Security | 4/4 | Read-only operations, marker redaction and dataset routing passed the tested cases. |
| Fixtures and judge | 4/4 | Three fixture checks and all five judge controls passed. |
| Packaging | 0/1 | Blocked at baseline. Compose and the seed-once probe were added later. |

- **Reviewed** · 30/39 scenarios (76.9%), 42/52 attempts, 55/58 answers accepted. Original automated result was 25/39 with 47/58 accepted.
- Rechecked preference fields against original storage and follow-up inputs. Repeated the e-commerce reload assertion on the persisted database. Allowed rounding when precision was unspecified.
- Regraded seven malformed responses and two incomplete references on the unchanged answers. One M5 grading rejection concerned extra facts absent from the reference. The saved run independently stalled for clarification.
- Same model for app and judge. 287 app and 72 judge calls, 413,108 reported tokens including rechecks. Live results can vary. Future runs do not reuse these reviews.
- The three complete demo questions produced Returns 240/300 → 240/320. Both historical answers, timestamps and traces survived a restart. E-commerce returned Audio ₹2,500 and Books ₹1,200.
- Credit-free repeat · 22/24, same U4 failure and packaging blocker. No application fixes included.

## Configuration

| Setting | Default |
|---|---|
| `SARVAM_API_KEY` or `SARVAM_ENV_FILE` | Export a key or provide a private file with one unquoted `SARVAM_API_KEY=...` line. |
| `EVAL_MODEL` | App model. An override applies to the evaluation transport only. |
| `EVAL_JUDGE_MODEL` | `deepseekv4.1-flash-1214` |
| `EVAL_SEED` / `EVAL_REPEATS` | 431 / 3. Repeat M1, M2, D1 and U7. |
| `EVAL_CALLS` / `EVAL_TOKENS` | 360 requests / 450,000 reported tokens. Check before dispatch. The final response can cross the token threshold. |
| `EVAL_BROWSER` / `EVAL_OPEN` | Chrome / 0. Set `EVAL_OPEN=1` on macOS to open the finished report. |

## Isolation and limits

- Fresh temporary SQLite files and loopback ports. Real Java, ADK, MCP and CLI. The test-only transport controls inference. Browser cases use scripted replies except live D3 and U7.
- R8 kills the real process with active, permit-waiting and paused work. It inserts a pre-dispatch row to cover the short queued state.
- First failed prerequisite ends that journey. Other journeys continue. Repeated trials start from new chats or isolated datasets.
- Missing credentials, browser or services leave visible gaps. Do not interpret three trials as a population accuracy estimate.
