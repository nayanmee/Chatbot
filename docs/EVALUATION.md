# Evaluation

[Scenario catalog](EVAL-PLAN.md) · [Setup](../README.md#setup)

Use a running Docker engine and Compose for P1. The probe copies tracked files into an empty directory, builds a uniquely named project with a dummy key and checks the UI, MCP isolation and startup data. It mutates only its own test data and removes its volumes after verifying recreation.

| Command | Coverage |
|---|---|
| `./evaluate.sh` | 39 scenarios, 52 attempts at default settings. Requires Chrome and a Sarvam key for live coverage. |
| `./evaluate.sh --offline` | 24 scenarios with no provider calls. Includes the three required credit-free tests. |
| `./evaluate.sh --resume=RUN_ID` | Resume an incomplete run with the same configuration. Include `--offline` for an offline run. Completed attempts stay unchanged. |
| `./evaluate.sh --resume=RUN_ID --report` | Rebuild the HTML from recorded evidence without running tests. |
| `node --test frontend/eval/score.test.mjs` | Check scoring, missing trials, review history and numeric comparisons. |

## Read the result

- Open `evaluations/<run-id>/report.html`. Filter, expand a scenario, inspect traces and enlarge screenshots.
- `results.json` holds original attempts. Optional `reviews.json` records evidence rechecks. `metrics.json` holds the score and any original totals.
- **Scenario pass rate** = scenarios passing every required attempt ÷ all scheduled scenarios. A blocked or inconclusive check never counts as a pass.
- **Judge acceptance** = accepted answers ÷ answers submitted for grading. Excludes calibration and earlier failures that produced no answer. A high rate can coexist with broken workflows.
- **Release** requires a complete full run and every P0 passing. The process exits 1 on missing coverage or an unresolved P0. Offline success alone cannot clear release.
- Compare with the latest completed run matching mode, version, seed, repeat count and judge. Compare screenshots manually. This suite checks functionality and layout constraints, not pixel equality.

## After fixes · December 23

| Check | Result |
|---|---|
| Full run | 34/39 automatic, 36/39 after SQLite evidence review. All 9 UI/CLI and 8 reliability scenarios passed. |
| Judge | 53/63 accepted. Six rejections lacked reference counts and two malformed grades needed review. Independent checks leave the raw judge acceptance rate unchanged. |
| Follow-up on 008c57d | 3/3 affected prompts passed individually. No full rescore after these changes. |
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
