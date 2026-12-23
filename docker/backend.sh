#!/bin/sh
set -eu
: "${SARVAM_API_KEY:?Export SARVAM_API_KEY before starting Fieldnote}"
export MCP_TOKEN="$(cat /run/fieldnote/mcp-token)"
: "${MCP_TOKEN:?Missing MCP service token}"

# Publish the complete fixture atomically. Preserve later batches and local edits.
db="$DATASET_ROOT/support.db"
if [ ! -e "$db" ]; then
    python3 demo/support.py seed "$db.new"
    mv "$db.new" "$db"
fi
exec java app.Application --server.address=0.0.0.0
