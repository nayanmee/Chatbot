"""Container entrypoint. Local development keeps the default loopback binding."""
import os
from pathlib import Path
import secrets

from mcp_server.server import server

# Both services use UID 10001. Reuse the token across independent restarts.
token = Path("/run/fieldnote/mcp-token")
if not token.exists():
    os.umask(0o077)
    temp = token.with_suffix(".new")
    temp.write_text(secrets.token_hex(32))
    temp.replace(token)
os.environ["MCP_TOKEN"] = token.read_text()

# Restrict requests to the internal Compose service hostname and local health checks.
server.settings.transport_security.allowed_hosts.append("mcp:8787")
server.settings.host = "0.0.0.0"
server.run(transport="streamable-http")
