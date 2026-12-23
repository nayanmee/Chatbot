# Data chat · integration slice

Real Google ADK Java runner → Sarvam Token Factory → Python MCP over Streamable HTTP → read-only SQLite. This command-line smoke test uses a local synthetic fixture. It does not start the planned web app.

## Setup

Use JDK 21 or newer, Maven 3.9+, Python 3.13 and curl. From the repository root:

```sh
python3.13 -m venv .venv
. .venv/bin/activate
python -m pip install -r mcp_server/requirements.txt
python -m unittest discover -s tests -v
```

The tests use no credits. The following commands use paid model calls. Export SARVAM_API_KEY privately in the shell first. Never commit credentials.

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

## Persistent run API

Run `mvn test` for credit-free HTTP integration tests. The tests use real ADK, an ephemeral Spring server, file-backed SQLite and a fake model transport. Run only the five-request check with:

```sh
mvn -Dtest=RunsTest#fiveDistinctRequestsAcrossBothClients test
```

To try the live run service locally, activate the Python environment above. Set SARVAM_API_KEY privately. Run these commands in the same shell:

```sh
mvn -q compile dependency:build-classpath -Dmdep.outputFile=target/cp
export DATASET_ROOT="$PWD/target/fixtures"
mkdir -p "$DATASET_ROOT"
python demo/support.py seed "$DATASET_ROOT/support.db"
export MCP_TOKEN=$(python -c 'import secrets; print(secrets.token_hex(32))')
env -u SARVAM_API_KEY python mcp_server/server.py &
MCP_PID=$!
java -cp "target/classes:$(cat target/cp)" app.Application
# After stopping Java with Ctrl-C
kill "$MCP_PID"
```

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
- GET /api/runs/{id} retrieves current status. The interim CLI polls this endpoint.
- RUN_DB defaults to runs.db. Use one backend instance per DB. Startup interrupts unfinished work without replaying paid calls.
- MODEL_LIMIT defaults to 2 shared permits. Each agent currently runs against support.db with a fresh ADK session. Only questions and runs persist in this slice.
