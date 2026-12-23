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
from typing import Literal

from mcp.server.fastmcp import Context, FastMCP

FUNCTIONS = set("count sum avg total min max round coalesce ifnull nullif abs lower upper "
                "date time datetime strftime julianday unixepoch length substr trim like instr lag".split())
QUERY_SECONDS = 20
MAX_LIKE_BYTES = 256
MAX_ROWS = 100
MAX_RESULT_BYTES = 65_536
TABLES_SQL = "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
Basis = Literal["specified", "confirmed", "unique"]
INTENT = (
    "Choose a basis before reading rows: specified by the request, confirmed by an earlier user decision, "
    "or unique after schema inspection. If alternatives remain, call ask_user alone first."
)
SQL_DESCRIPTION = (
    f"One read-only SQLite SELECT that reads a table from the selected dataset. {INTENT} At most {MAX_ROWS} rows and "
    f"{MAX_RESULT_BYTES} JSON bytes. Functions are limited to {' '.join(sorted(FUNCTIONS))}. "
    f"LIKE patterns up to {MAX_LIKE_BYTES} bytes. Use one scan for related requested measures. "
    "Avoid unnecessary joins and sorts."
)


def query_seconds(headers):
    raw = headers.get("x-sql-timeout-seconds")
    if raw is None:
        return QUERY_SECONDS
    if not re.fullmatch(r"[1-9][0-9]?", raw) or int(raw) > 60:
        raise ValueError("SQL timeout must be 1–60 whole seconds.")
    return int(raw)


class DatasetServer(FastMCP):
    async def list_tools(self):
        # FastMCP creates fresh tool descriptions for each request. Never change shared metadata.
        tools = await super().list_tools()
        try:
            request = self.get_context().request_context.request
        except ValueError:  # Direct SDK calls outside an HTTP request
            request = None
        seconds = query_seconds(request.headers if request is not None else {})
        for tool in tools:
            if tool.name == "execute_readonly_sql":
                tool.description = f"{seconds}s timeout per query. {SQL_DESCRIPTION}"
        return tools


server = DatasetServer("datasets", host="127.0.0.1", port=int(os.getenv("MCP_PORT", "8787")),
                       stateless_http=True, json_response=True)


def execute_sql(db, sql):
    tables = {name.lower() for name, in db.execute(TABLES_SQL)}
    reads = set()
    sources = set()

    def authorize(action, first, second, database, source):
        if action == sqlite3.SQLITE_SELECT:
            if source:
                sources.add(source.lower())
            return sqlite3.SQLITE_OK
        # COUNT(*) can emit an empty-column read without a database name.
        if action == sqlite3.SQLITE_READ and (database == "main" or (database is None and second == "")):
            if first.lower() in tables:
                reads.add((first.lower(), database))
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION and (second or "").lower() in FUNCTIONS:
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY

    db.setlimit(sqlite3.SQLITE_LIMIT_LIKE_PATTERN_LENGTH, MAX_LIKE_BYTES)
    db.set_authorizer(authorize)
    cursor = db.execute(sql)
    if cursor.description is None:
        raise ValueError("Expected a read query")
    # COUNT(*) on a CTE shadowing a table also emits an unqualified read.
    if not any(database == "main" or name not in sources for name, database in reads):
        raise ValueError("Query must read a table from the selected dataset.")
    return cursor


def query(path, operation, arg, seconds=None):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1_000_000)
        db.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH, 10_000)
        db.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
        deadline = time.monotonic() + (QUERY_SECONDS if seconds is None else seconds)
        db.set_progress_handler(lambda: time.monotonic() > deadline, 1000)
        if operation == "tables":
            cursor = db.execute(TABLES_SQL)
        elif operation == "describe":
            cursor = db.execute("SELECT name,type,pk FROM pragma_table_info(?)", (arg,))
        else:
            cursor = execute_sql(db, arg)
        rows = cursor.fetchmany(MAX_ROWS + 1)
        result = dict(columns=[c[0] for c in cursor.description], rows=rows[:MAX_ROWS],
                      truncated=len(rows) > MAX_ROWS)
        encoded = json.dumps(result, default=lambda _: "[binary]")
        if len(encoded) > MAX_RESULT_BYTES:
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
    seconds = query_seconds(headers)
    try:
        return await asyncio.to_thread(query, path, operation, arg, seconds)
    except sqlite3.OperationalError as error:
        if getattr(error, "sqlite_errorcode", None) != sqlite3.SQLITE_INTERRUPT:
            raise
        raise ValueError(
            f"Query exceeded {seconds}s. Simplify the query or ask for a narrower scope. "
            "Do not repeat the same scan or report a sample as the full result."
        ) from error


@server.tool()
async def list_tables(ctx: Context) -> str:
    """List the current dataset's tables."""
    return await read(ctx, "tables")


@server.tool()
async def describe_table(table: str, ctx: Context) -> str:
    """Show column names, types and primary keys for one table."""
    return await read(ctx, "describe", table)


@server.tool(description=f"Preview up to five rows from one table. {INTENT}")
async def preview_table(basis: Basis, table: str, ctx: Context) -> str:
    return await read(ctx, "sql", 'SELECT * FROM "' + table.replace('"', '""') + '" LIMIT 5')


@server.tool(description=SQL_DESCRIPTION)
async def execute_readonly_sql(basis: Basis, sql: str, ctx: Context) -> str:
    return await read(ctx, "sql", sql)


if __name__ == "__main__":
    server.run(transport="streamable-http")
