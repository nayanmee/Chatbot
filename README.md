# Strand · data chat

Strand lets support leads ask questions about SQLite data, inspect tool calls and rerun saved questions as new records arrive. The web client and CLI share one Spring Boot backend and run history.

[Saved question demo](#reproduce-the-saved-question-demo) · [Credit-free checks](#credit-free-checks) · [Design Decision One Pager](docs/Design%20Decision%20One%20Pager.pdf) · [Architecture](docs/architecture.md)

## Start with Docker Compose

Prerequisites · a running Docker engine with Linux containers, Docker Compose v2.20+ and internet access for the first build. Clone the repository and start both services.

```sh
git clone https://github.com/nayanmee/Chatbot.git
cd Chatbot
```

```sh
docker compose up --build --wait
```

Open [Strand](http://127.0.0.1:8080). The first build downloads dependencies. The UI opens with 1,200 synthetic support conversations. Startup uses no model credits.

Choose **Add API key** or **Settings → API key**. Paste your key and select **Verify and save**. Strand checks the provider’s model catalog before enabling new web and CLI questions. You can also export `STRAND_API_KEY` privately before startup.

Use the dataset tabs or the dropdown to return to each dataset’s last chat and unsent draft in the current tab. Press **⌘ K** or **Ctrl K** for a new chat. The upload animation respects reduced motion.

- **Port** · If 8080 is busy, put `FIELDNOTE_PORT=18085` in a local `.env` file before starting and open [port 18085](http://127.0.0.1:18085). Keep the same project name and directory for all commands. Set `MODEL_LIMIT` to change the shared model concurrency limit (default 2).
- **Persistence** · `docker compose down` preserves data. Start again with the same command. Named volumes keep history, uploads and the generated MCP credential. Only the backend gets the API key. MCP has an internal network and read-only dataset access.
- **IPL cricket** · Choose **Upload SQLite** and select [datasets/ipl.db](datasets/ipl.db) from the clone. Ask “Which season had the most matches?” Expect 2013 with 76 matches. [Source, license and more questions](datasets/README.md).
- **E-commerce** · Run `docker compose cp backend:/app/target/ecommerce.db ./ecommerce.db`. Choose **Upload SQLite**, select that file and ask “For each category, show revenue in INR from paid purchases only, using units times unit price.” Expect Audio ₹2,500 and Books ₹1,200.

### Update an uploaded database

1. Choose **Upload SQLite** with the same filename, or open **Schema → Update data** to select a renamed file.
2. Choose **Update existing database**. If several copies share the filename, select the one to update. **Add as separate database** creates an independent workspace.
3. Open a saved question and choose **Run again**, or use `./run-question SAVED_ID`. Compare the new answer and trace with the original.

Updates replace the entire SQLite file. Keep a backup if you need the previous rows. Chats, saved questions, earlier answers and traces stay available. Finish any active runs for that dataset first, including pending clarifications. The bundled Customer support demo uses the batch command below.

### Workspace settings

**Model access** · One key per local installation. A verified key takes priority over the environment. A failed check keeps the old key. **Remove saved key** restores the environment key if present. Active runs keep their original key through clarification.

The masked field clears after saving. The backend keeps the key in an owner-only plaintext file next to the history database. Keep Strand on loopback. Anyone with access to this workspace can use or replace its key. Share the source code and keep your data volumes private.

Open **Settings** in the sidebar, edit limits and choose **Save changes**. On mobile, open the menu first. **Restore defaults** previews the server defaults until you save.

- **Context** next to Send shows the latest model prompt as a percentage of the context window. Click for exact input tokens and model details. Older traces without an input count show a dash.
- **Settings → Chat history → Summary threshold** controls when older messages are summarized. Drag the slider or type a precise token count. This changes the history budget for new runs and leaves the model window fixed.

| Limit | Default | Range | Takes effect |
|---|---:|---:|---|
| Concurrent model calls | 2 | 1–16 | Immediately across web and CLI. Active calls finish. |
| Model calls per run | 10 | 2–50 | New runs, including their summaries and clarification replies |
| SQL query timeout | 20 seconds | 1–60 seconds | Each query in a new web or CLI run. A clarification keeps the original timeout. |
| File size | 32 MB | Positive whole MB or available disk space | New uploads |
| Total columns across tables | 500 | 1–2,000 | New uploads |
| Summary threshold | 8,000 estimated tokens | 1–64,000 | New runs |
| Recent turns retained in full | 2 | 1–20 | New summaries |

Select **Use available disk space** to remove the fixed file size limit (`UPLOAD_MB=-1` at startup). Uploads need room for a temporary file and the saved database. The browser sends the file length automatically.

Limits persist in the local history database. Compose defaults come from `MODEL_LIMIT`, `MAX_MODEL_CALLS`, `SQL_TIMEOUT_SECONDS`, `UPLOAD_MB`, `MAX_COLUMNS`, `COMPACT_TOKENS` and `RECENT_TURNS`. The interactive limit stays at one active question per chat.

### Reproduce the saved-question demo

1. In **Customer support**, ask “For each queue, what percentage of chats received a first human response within 300 seconds inclusive? Include met and total counts. Count unanswered chats as misses.”
2. Select **Save question**. Click the saved title to see its original answer, then click **Run again** to capture a fresh baseline. Copy its ID from the sidebar and close the browser.
3. Append 20 Returns misses and run the saved question from the repository root. Replace `SAVED_ID` with the copied UUID.

```sh
docker compose exec -T backend python3 demo/support.py batch /data/datasets/support.db
./run-question SAVED_ID
```

4. Reopen **Saved questions** and select the title. Compare the web and CLI results and their execution details. Returns should move from 240/300 (80%) to 240/320 (75%). Other queues stay unchanged. Repeating the batch adds zero rows.

The terminal shows progress and one answer. Use `./run-question --verbose SAVED_ID` for model status, prompt token counts and tool inputs and outputs. These details can include dataset values. To inspect an existing run without starting another one, include its printed request UUID as the last argument. Redirect stdout to save the original Markdown. Progress and trace messages go to stderr.

In PowerShell, replace `./run-question SAVED_ID` with the direct Compose command below. Append the same request UUID to retry.

```powershell
docker compose exec -T backend java app.RunQuestion SAVED_ID
```

### Follow up on a result

- Click a saved title to browse its history for free. The play button starts a run or opens one already in progress.
- Choose **Continue in new chat** on any completed rerun. This copies the earlier conversation and selected answer without calling the model.
- If you saved Q5 of ten questions, the new chat contains Q1–Q4 and the selected Q5 answer. The original chat keeps all ten. Each chat can take its own follow-ups.

Each new run can consume credits. Answer clarification prompts in the terminal. If input closes while a reply is pending, the CLI exits with code 2 and prints a resume command. To recover a request after a disconnect, use `./run-question SAVED_ID REQUEST_UUID` with the printed request UUID. Omit it for a new execution.

## Credit-free checks

Run from the repository root with Python 3, JDK 21+ and Maven 3.9+. No API key is required.

```sh
python3 -m unittest discover -s tests -p test_support.py -v
mvn "-Dtest=RunsTest#duplicateRaceLostResponseAndRestart+fiveDistinctRequestsAcrossBothClients" test
```

- **Dataset rule** · A human reply at exactly 300 seconds counts. A missing reply is a miss. Check the baseline and the repeatable batch.
- **Retries** · Concurrent duplicates share a run. Retry after a lost response and restart.
- **Capacity** · Hold two fake calls open, inspect all five runs, release one slot and check that a third starts. All five must finish with peak concurrency of two.

## Setup

For development, standalone smoke checks and the evaluation suite, use the local tools below. The Compose demo above needs no local Java, Node or Python installation.

Use Node 22+, JDK 21 or newer, Maven 3.9+, Python 3.13 and curl. From the repository root:

```sh
python3.13 -m venv .venv
. .venv/bin/activate
python -m pip install -r mcp_server/requirements.txt
python -m unittest discover -s tests -v
```

The tests use no credits. The following commands use paid model calls. Export STRAND_API_KEY privately in the shell first. Never commit credentials.

```sh
./smoke.sh
python demo/support.py batch target/fixtures/support.db
./smoke.sh
```

Each invocation compiles Java, seeds missing demo rows, starts a loopback-only MCP server on port 8787 (override MCP_PORT), runs the question and stops the server. Raw tool results are printed for this synthetic fixture only. The smoke runner checks tool response IDs and a final response. Compare the Markdown against the expected results below.

| Queue | First run | After 20 new misses |
|---|---|---|
| Returns | 240/300 (80%) | 240/320 (75%) |
| Payments | 270/300 (90%) | unchanged |
| Orders | 285/300 (95%) | unchanged |
| Delivery | 255/300 (85%) | unchanged |

The batch is idempotent. Use Maven clean to reset generated fixtures and build outputs.

## Evaluate the app

After setup, install Chrome and start Docker for the packaging check. Export `STRAND_API_KEY` for live tests. The runner builds the current checkout, uses isolated temporary services and writes a self-contained report under `evaluations/<run-id>/report.html`.

```sh
./evaluate.sh --offline          # Credit-free backend, CLI and browser tests
./evaluate.sh --focused          # Two live data prompts, no paid judge, 12 calls maximum
./evaluate.sh --focused=D5       # One recommendation check, six calls maximum
./evaluate.sh --focused=G1       # One grounding case, G1–G3 up to six calls, G4 up to 12
./evaluate.sh                    # Full suite, including paid model and judge calls
```

- [Results and interpretation](docs/EVALUATION.md) · [Scenario catalog](docs/EVAL-PLAN.md)
- Exit 1 means a required check failed, needs review or is blocked. Open the report even on failure.
- The Compose check uses a disposable project without a key and an ephemeral loopback port. It removes only that project's test volumes.
- Live defaults allow 360 requests total and stop new calls after 450,000 reported tokens. Keep your key out of the repo.

## Persistent run API

Run `mvn test` for credit-free HTTP integration tests. The tests use real ADK, an ephemeral Spring server, file-backed SQLite and a fake model transport. Run only the five-request check with:

```sh
mvn -Dtest=RunsTest#fiveDistinctRequestsAcrossBothClients test
```

To try the live run service locally, activate the Python environment above. Use Settings after startup or export `STRAND_API_KEY` privately. Run these commands in the same shell.

```sh
(cd frontend && npm ci && npm run build)
python demo/ecommerce.py
mvn -q compile dependency:build-classpath -Dmdep.outputFile=target/cp
export DATASET_ROOT="$PWD/data/datasets"
mkdir -p "$DATASET_ROOT"
python demo/support.py seed "$DATASET_ROOT/support.db"
export MCP_TOKEN=$(python -c 'import secrets; print(secrets.token_hex(32))')
env -i PATH="$PATH" MCP_TOKEN="$MCP_TOKEN" DATASET_ROOT="$DATASET_ROOT" python mcp_server/server.py &
MCP_PID=$!
java -cp "target/classes:$(cat target/cp)" app.Application
# After stopping Java with Ctrl-C
kill "$MCP_PID"
```

Open http://127.0.0.1:8080. Start with Customer support, then choose Upload SQLite and select `target/ecommerce.db`. Upload one standalone SQLite file with ordinary tables. Adjust upload limits in **Settings** under **Dataset uploads**. Each new chat stays bound to its selected dataset. Saved questions have a play button and a copy-ID action. Keep the dataset directory and runs.db together across restarts.

Try “For each product category show total revenue in INR from paid purchases only, using units times unit price.” Expect Audio ₹2,500 and Books ₹1,200. To append support misses in the web app run `python demo/support.py batch data/datasets/support.db`.

With Chrome installed and the app running, `(cd frontend && node verify.mjs)` runs a paid browser check. It creates real local chat history, a saved question and a second dataset. Use a fresh demo setup.

From a second terminal, save a question and run it. Each new request UUID can consume credits.

```sh
curl -sS http://127.0.0.1:8080/api/questions -H 'Content-Type: application/json' \
  -d '{"chatId":"ca072db8-dd46-42fa-b9b4-29c9f8598614","question":"How many conversations are there?"}'
# Replace SAVED_ID with the returned id. Supply the printed UUID as a second argument to retry.
java -cp "target/classes:$(cat target/cp)" app.RunQuestion SAVED_ID
curl -sS http://127.0.0.1:8080/api/runs
```

- POST /api/runs accepts requestId, source (WEB or CLI) and either savedQuestionId or chatId + question. All IDs are UUIDs.
- New submission → 202. Retry → 200 with original run. Conflicting payload or busy interactive chat → 409.
- The web client sends `coalesce: true` for saved runs. A second tab can join an active execution (200). The CLI and API accept independent requests by default.
- POST /api/runs/{id}/branch accepts a `requestId` UUID and returns a new chat binding for a completed saved execution. Retry the same UUID to recover the same chat.
- GET /api/runs/{id} retrieves current status. The CLI subscribes to the SSE snapshot stream and accepts clarification replies from stdin.
- Save a specific historical turn by including its `runId` with `chatId` and `question` in POST /api/questions. Text-only saves use the latest chat context.
- RUN_DB defaults to runs.db. Use one backend instance per DB. Startup interrupts unfinished work without replaying paid calls.
- MODEL_LIMIT defaults to 2 shared permits. The default dataset is support.db. Interactive sessions restore chat-scoped history and preferences from SQLite.

## Chat memory and live traces

Use the service above. Submit a turn with a fresh request UUID and keep the same chat ID for follow-ups.

```sh
curl -sS http://127.0.0.1:8080/api/runs -H 'Content-Type: application/json' \
  -d '{"chatId":"ca072db8-dd46-42fa-b9b4-29c9f8598614","source":"WEB","requestId":"5cb866d7-e7ff-48b8-bcc4-6ab2ce4c2b17","question":"What is the average response time by queue? Clarify which field to use first."}'
# Replace RUN_ID with the returned id
curl -N http://127.0.0.1:8080/api/runs/RUN_ID/events
```

- Each SSE event named snapshot replaces the prior view. It includes run, trace and pending. A reconnect receives the current full snapshot. Closing the stream leaves execution running.
- GET /api/runs/{id}/snapshot also returns the persisted timeline after completion or restart. Times on trace entries are Unix milliseconds.
- For WAITING_FOR_USER, use pending.callId and a nonempty reply. The backend rejects a stale or duplicate reply with 409. The original run ID stays unchanged.
- GET /api/chats/{id} returns interactive history, summary and preferences. GET /api/runs includes saved executions. Saved runs use the meanings captured at save time and formatting preferences captured at run start.
- COMPACT_TOKENS defaults to 8000 estimated tokens (four characters per token). Older turns are summarized before the next request, keeping the latest two intact and full history on disk.

```sh
curl -sS http://127.0.0.1:8080/api/runs/RUN_ID/reply -H 'Content-Type: application/json' \
  -d '{"callId":"CALL_ID","answer":"First human reply. Exclude unanswered conversations."}'
```

The service is for trusted local use. History includes question text and sampled tool outputs. Keep the SQLite files private.
