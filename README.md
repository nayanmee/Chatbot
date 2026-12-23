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
