"""Read-only tools. The backend selects a dataset through authenticated headers."""
import asyncio
import hmac
import json
import os
from pathlib import Path
import re
import sqlite3
import time
from contextlib import closing

from mcp.server.fastmcp import Context, FastMCP

server = FastMCP("datasets", host="127.0.0.1", port=int(os.getenv("MCP_PORT", "8787")),
                 stateless_http=True, json_response=True)
FUNCTIONS = set("count sum avg total min max round coalesce ifnull nullif abs lower upper "
                "date time datetime strftime julianday unixepoch length substr trim".split())


def authorize(action, first, second, database, source):
    if action == sqlite3.SQLITE_SELECT:
        return sqlite3.SQLITE_OK
    # COUNT(*) can emit an empty-column read without a database name.
    if action == sqlite3.SQLITE_READ and (database == "main" or (database is None and second == "")):
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_FUNCTION and (second or "").lower() in FUNCTIONS:
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


def query(path, operation, arg):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1_000_000)
        db.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH, 10_000)
        db.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
        deadline = time.monotonic() + 5
        db.set_progress_handler(lambda: time.monotonic() > deadline, 1000)
        if operation == "tables":
            cursor = db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        elif operation == "describe":
            cursor = db.execute("SELECT name,type,pk FROM pragma_table_info(?)", (arg,))
        else:
            db.set_authorizer(authorize)
            cursor = db.execute(arg)
            if cursor.description is None:
                raise ValueError("Expected a read query")
        rows = cursor.fetchmany(101)
        result = dict(columns=[c[0] for c in cursor.description], rows=rows[:100],
                      truncated=len(rows) > 100)
        encoded = json.dumps(result, default=lambda _: "[binary]")
        if len(encoded) > 65536:
            raise ValueError("Result too large. Select fewer columns or aggregate.")
        return encoded


async def read(ctx, operation, arg=""):
    headers = ctx.request_context.request.headers
    secret = os.environ["MCP_TOKEN"]
    if not secret or not hmac.compare_digest(headers.get("x-service-token", ""), secret):
        raise ValueError("Unauthorized")
    dataset = headers.get("x-dataset-id", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", dataset):
        raise ValueError("Invalid dataset")
    path = Path(os.environ["DATASET_ROOT"]).resolve() / (dataset + ".db")
    if path.is_symlink() or not path.is_file():
        raise ValueError("Unknown dataset")
    return await asyncio.to_thread(query, path, operation, arg)


@server.tool()
async def list_tables(ctx: Context) -> str:
    """List the current dataset's tables."""
    return await read(ctx, "tables")


@server.tool()
async def describe_table(table: str, ctx: Context) -> str:
    """Show column names, types and primary keys for one table."""
    return await read(ctx, "describe", table)


@server.tool()
async def preview_table(table: str, ctx: Context) -> str:
    """Preview up to five rows from one table."""
    return await read(ctx, "sql", 'SELECT * FROM "' + table.replace('"', '""') + '" LIMIT 5')


@server.tool()
async def execute_readonly_sql(sql: str, ctx: Context) -> str:
    """Run one read-only SQLite SELECT. Aggregate in SQL. Only 100 rows are returned."""
    return await read(ctx, "sql", sql)


if __name__ == "__main__":
    server.run(transport="streamable-http")
