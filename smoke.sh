#!/bin/sh
set -eu
: "${STRAND_API_KEY:?Set STRAND_API_KEY first}"
PYTHON=${PYTHON:-python3}
mvn -q compile dependency:build-classpath -Dmdep.outputFile=target/cp
export DATASET_ROOT="$PWD/target/fixtures"
mkdir -p "$DATASET_ROOT"
"$PYTHON" demo/support.py seed "$DATASET_ROOT/support.db"
export MCP_TOKEN=$("$PYTHON" -c 'import secrets;print(secrets.token_hex(32))')
env -u SARVAM_API_KEY -u STRAND_API_KEY "$PYTHON" mcp_server/server.py >target/mcp.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in $(seq 1 60); do
  kill -0 "$pid" || exit 1
  if curl -qs -o /dev/null "http://127.0.0.1:${MCP_PORT:-8787}/mcp"; then break; fi
  sleep .2
done
java -cp "target/classes:$(cat target/cp)" app.Smoke
