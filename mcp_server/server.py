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
# Tokenize only to find the outer projection and recognize a narrow COUNT
# shape. SQLite still parses and authorizes the original, unmodified query.
IDENTIFIER = r'(?:"(?:[^"]|"")*"|\x60(?:[^\x60]|\x60\x60)*\x60|\[[^\]]*\]|[\w$]+)'
TOKEN = re.compile(r"--[^\n]*|/\*.*?(?:\*/|$)|'(?:[^']|'')*'|" + IDENTIFIER + r"|\S", re.S)
ROW_AGGREGATES = {"count", "sum", "total"}  # Also meaningful without a column argument.
SIMPLE_COUNT = re.compile(
    rf"select count \( (?:\*|1) \)(?: (?:as )?{IDENTIFIER})? from (?:main \. )?{IDENTIFIER}"
    rf"(?: (?:as )?{IDENTIFIER})?(?P<filter> where .+)?(?: limit 1)?", re.S)
Basis = Literal["specified", "confirmed", "unique"]
INTENT = (
    "Choose a basis before reading rows: specified by the request, confirmed by an earlier user decision, "
    "or unique after schema inspection. If alternatives remain, call ask_user alone first."
)
SQL_DESCRIPTION = (
    "One read-only SQLite SELECT returning dataset columns or measures. Quote text literals with single quotes. "
    f"{INTENT} At most {MAX_ROWS} rows and "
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


def query_evidence(db, sql, tables, columns, sources):
    parts = [m for m in TOKEN.finditer(sql) if not m[0].startswith(("--", "/*", ";"))]
    tokens = [m[0].lower() for m in parts]
    result = dict(tables=sorted(tables), sourceColumns=sorted(columns))
    complex_query = {"select", "group", "having", "union", "intersect", "except"} & set(tokens[1:])
    if len(tables) == 1 and not sources and not complex_query:
        count = SIMPLE_COUNT.fullmatch(" ".join(tokens))
        if count:
            result["countScope"] = "filtered" if count["filter"] else "all"
            return result

    # A WHERE or ORDER BY can read a column while every returned value is
    # invented. Check the SELECT list on its own, excluding CTE definitions.
    start = None
    end = len(tokens)
    depth = 0
    for index, token in enumerate(tokens):
        if not depth and token == "select" and start is None:
            start = index
        if not depth and token == "from":
            end = index
            break
        depth += (token == "(") - (token == ")")
    projected = tokens[start:end]
    if "exists" in projected or any(t in ROW_AGGREGATES and after == "("
                                   for t, after in zip(projected, projected[1:])):
        return result
    if start is not None and (columns or ROW_AGGREGATES.intersection(tokens)):
        if "from" in projected:
            return result  # Scalar subquery
        # EXPLAIN only prepares, with no dataset scan.
        try:
            db.execute("EXPLAIN " + sql[parts[start].start():parts[end-1].end()])
        except sqlite3.OperationalError as error:
            if getattr(error, "sqlite_errorcode", None) != sqlite3.SQLITE_ERROR:
                raise
            return result  # Needs its FROM clause, e.g. a column, CTE alias or *.
    raise ValueError("Query must read a table and return at least one dataset column or measure. "
                     "Literal constants alone are insufficient.")


def execute_sql(db, sql):
    # Load the trusted query's catalog first. A wide table's stored CREATE
    # statement can exceed the SQL text limit imposed on model queries.
    tables = {name.lower(): name for name, in db.execute(TABLES_SQL)}
    reads = set()
    columns = set()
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
                if second:
                    columns.add(second)
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION and (second or "").lower() in FUNCTIONS:
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY

    db.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH, 10_000)
    db.setlimit(sqlite3.SQLITE_LIMIT_LIKE_PATTERN_LENGTH, MAX_LIKE_BYTES)
    # Never let SQLite substitute a string literal for a missing quoted column,
    # either in the real query or in the detached projection check.
    db.setconfig(sqlite3.SQLITE_DBCONFIG_DQS_DML, False)
    db.set_authorizer(authorize)
    cursor = db.execute(sql)
    if cursor.description is None:
        raise ValueError("Expected a read query")
    # COUNT(*) on a CTE shadowing a table also emits an unqualified read.
    observed = {tables[name] for name, database in reads if database == "main" or name not in sources}
    if not observed:
        raise ValueError("Query must read a table from the selected dataset.")
    return cursor, query_evidence(db, sql, observed, columns, sources)


def discover(cursor, offset):
    # The data-row limit doesn't apply to schema. Keep each page byte-bounded
    # even for long identifiers, with a stable offset into the ordered schema.
    if offset < 0:
        raise ValueError("Schema offset must be nonnegative.")
    rows = []
    total = 0
    remaining = MAX_RESULT_BYTES - 128  # Header, total and continuation fields
    for total, row in enumerate(cursor, 1):
        if total <= offset or remaining < 0:
            continue
        remaining -= len(json.dumps(row)) + 2
        if remaining >= 0:
            rows.append(row)
    end = offset + len(rows)
    if not rows and total > offset:
        raise ValueError("One schema entry exceeds the tool result size limit.")
    result = dict(columns=[c[0] for c in cursor.description], rows=rows, truncated=end < total)
    if offset or end < total:
        result["total"] = total
    if end < total:
        result["nextOffset"] = end
    return json.dumps(result)


def query(path, operation, arg, seconds=None, offset=0):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1_000_000)
        db.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
        deadline = time.monotonic() + (QUERY_SECONDS if seconds is None else seconds)
        db.set_progress_handler(lambda: time.monotonic() > deadline, 1000)
        if operation == "tables":
            return discover(db.execute(TABLES_SQL + " ORDER BY name"), offset)
        if operation == "describe":
            return discover(db.execute("SELECT name,type,pk FROM pragma_table_info(?) ORDER BY cid", (arg,)), offset)
        cursor, evidence = execute_sql(db, arg)
        rows = cursor.fetchmany(MAX_ROWS + 1)
        result = dict(columns=[c[0] for c in cursor.description], rows=rows[:MAX_ROWS],
                      truncated=len(rows) > MAX_ROWS, **evidence)
        encoded = json.dumps(result, default=lambda _: "[binary]")
        if len(encoded) > MAX_RESULT_BYTES:
            raise ValueError("Result too large. Select fewer columns or aggregate.")
        return encoded


async def read(ctx, operation, arg="", offset=0):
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
        return await asyncio.to_thread(query, path, operation, arg, seconds, offset)
    except sqlite3.OperationalError as error:
        if getattr(error, "sqlite_errorcode", None) != sqlite3.SQLITE_INTERRUPT:
            raise
        raise ValueError(
            f"Query exceeded {seconds}s. Simplify the query or ask for a narrower scope. "
            "Do not repeat the same scan or report a sample as the full result."
        ) from error


@server.tool()
async def list_tables(ctx: Context, offset: int = 0) -> str:
    """List dataset tables. If truncated, continue with offset=nextOffset. Use total for the full count."""
    return await read(ctx, "tables", offset=offset)


@server.tool()
async def describe_table(table: str, ctx: Context, offset: int = 0) -> str:
    """Show column names, types and primary keys. If truncated, continue with offset=nextOffset. Use total for the full count."""
    return await read(ctx, "describe", table, offset)


@server.tool(description=f"Preview up to five rows from one table. {INTENT}")
async def preview_table(basis: Basis, table: str, ctx: Context) -> str:
    return await read(ctx, "sql", 'SELECT * FROM "' + table.replace('"', '""') + '" LIMIT 5')


@server.tool(description=SQL_DESCRIPTION)
async def execute_readonly_sql(basis: Basis, sql: str, ctx: Context) -> str:
    return await read(ctx, "sql", sql)


if __name__ == "__main__":
    server.run(transport="streamable-http")
