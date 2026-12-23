import asyncio
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from demo.support import populate
from mcp_server.server import (
    FUNCTIONS, MAX_RESULT_BYTES, describe_table, execute_readonly_sql, list_tables, preview_table, query, server,
)


class DatasetToolsTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'support.db'
        populate(self.path)

    def test_discovery_and_analysis(self):
        columns = json.loads(query(self.path, 'describe', 'conversations'))['rows']
        self.assertIn(['first_human_reply_seconds', 'INTEGER', 0], columns)
        result = json.loads(query(self.path, 'sql', '''
            SELECT queue, sum(first_human_reply_seconds <= 300), count(*)
            FROM conversations GROUP BY queue
        '''))
        self.assertIn(['Returns', 240, 300], result['rows'])
        self.assertTrue(json.loads(query(self.path, 'sql', 'SELECT * FROM conversations'))['truncated'])

    def test_schema_is_not_limited_to_100_records(self):
        fields = [f'f{i}' for i in range(1, 102)]
        tables = [f't{i}' for i in range(101)]
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('CREATE TABLE sqlitemetrics(' + ','.join(f + ' TEXT' for f in fields) + ')')
            for name in tables:
                db.execute(f'CREATE TABLE {name}(k INTEGER PRIMARY KEY AUTOINCREMENT)')
        headers = {'x-service-token': 'local', 'x-dataset-id': 'support'}
        ctx = SimpleNamespace(request_context=SimpleNamespace(request=SimpleNamespace(headers=headers)))
        with patch.dict(os.environ, MCP_TOKEN='local', DATASET_ROOT=str(self.path.parent)):
            listing = json.loads(asyncio.run(list_tables(ctx)))
            description = json.loads(asyncio.run(describe_table('sqlitemetrics', ctx)))
        self.assertEqual([r[0] for r in listing['rows']], sorted(tables + ['conversations', 'sqlitemetrics']))
        self.assertEqual([r[0] for r in description['rows']], fields)
        self.assertFalse(listing['truncated'] or description['truncated'])
        self.assertEqual(json.loads(query(self.path, 'sql', 'SELECT count(*) FROM sqlitemetrics'))['rows'], [[0]])

    def test_schema_paging_preserves_counts_and_order_with_long_names(self):
        fields = [f'field_{i}_' + 'x' * 160 for i in range(500)]
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('CREATE TABLE wide(' + ','.join(f + ' TEXT' for f in fields) + ')')
        first = query(self.path, 'describe', 'wide')
        self.assertLessEqual(len(first.encode()), MAX_RESULT_BYTES)
        page = json.loads(first)
        self.assertTrue(page['truncated'])
        self.assertEqual(page['total'], len(fields))
        rest = json.loads(query(self.path, 'describe', 'wide', offset=page['nextOffset']))
        self.assertFalse(rest['truncated'])
        self.assertNotIn('nextOffset', rest)
        self.assertEqual(rest['total'], len(fields))
        self.assertEqual([r[0] for r in page['rows'] + rest['rows']], fields)
        self.assertEqual(json.loads(query(self.path, 'sql', 'SELECT count(*) FROM wide'))['rows'], [[0]])
        with self.assertRaisesRegex(sqlite3.DataError, 'too large'):
            query(self.path, 'sql', 'SELECT count(*) FROM wide' + ' ' * 10_000)
        with self.assertRaisesRegex(ValueError, 'offset'):
            query(self.path, 'tables', '', offset=-1)

    def test_requires_dataset_table_read(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('CREATE VIEW fixed AS SELECT 42 AS answer')
        headers = {'x-service-token': 'local', 'x-dataset-id': 'support'}
        ctx = SimpleNamespace(request_context=SimpleNamespace(request=SimpleNamespace(headers=headers)))
        error = 'Query must read a table from the selected dataset'
        with patch.dict(os.environ, MCP_TOKEN='local', DATASET_ROOT=str(self.path.parent)):
            for sql in ['SELECT 42 AS answer /* FROM conversations */', 'VALUES (42)',
                        'WITH conversations AS (SELECT 42) SELECT count(*) FROM conversations',
                        'SELECT name FROM sqlite_schema', 'SELECT count(*) FROM sqlite_master',
                        'SELECT * FROM fixed']:
                with self.subTest(sql=sql), self.assertRaisesRegex(ValueError, error):
                    asyncio.run(execute_readonly_sql('specified', sql, ctx))
            with self.assertRaisesRegex(ValueError, error):
                asyncio.run(preview_table('specified', 'sqlite_schema', ctx))
            preview = asyncio.run(preview_table('specified', 'conversations', ctx))
            self.assertEqual(len(json.loads(preview)['rows']), 5)
            self.assertEqual(json.loads(preview)['tables'], ['conversations'])

    def test_constant_projections_do_not_supply_evidence(self):
        for sql in [
            "SELECT 'Canberra' AS capital FROM conversations LIMIT 1",
            "SELECT 42, upper('text') FROM conversations ORDER BY queue",
            "SELECT 'from' AS queue FROM conversations WHERE queue='Orders'",
            "SELECT 'Can' || 'berra', 2.75 FROM conversations WHERE id IS NOT NULL LIMIT 1",
            "SELECT 1 /* count(*) FROM */ FROM conversations WHERE queue='Orders'",
            "WITH c AS (SELECT 'literal' AS label FROM conversations) SELECT label FROM c",
            "WITH c AS (SELECT id FROM conversations) SELECT 'literal' FROM c",
        ]:
            with self.subTest(sql=sql), self.assertRaisesRegex(ValueError, 'constants'):
                query(self.path, 'sql', sql)
        with self.assertRaisesRegex(sqlite3.OperationalError, 'no such column'):
            query(self.path, 'sql', 'SELECT "unknown" FROM conversations WHERE queue IS NOT NULL')

    def test_count_scope_tracks_only_direct_counts_and_reports_observed_reads(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("CREATE VIEW subset AS SELECT id FROM conversations WHERE queue='Returns'")
            db.execute("CREATE TABLE teams(name TEXT)")
        full = json.loads(query(self.path, 'sql', '''
            SELECT /* WHERE */ COUNT(1) AS "Filtered Total" FROM main."conversations" c;
        '''))
        self.assertEqual(full['countScope'], 'all')
        self.assertEqual(full['tables'], ['conversations'])
        self.assertEqual(full['sourceColumns'], [])
        filtered = json.loads(query(self.path, 'sql', '''
            SELECT count(*) AS total FROM conversations c WHERE c.queue='Orders'
        '''))
        self.assertEqual(filtered['countScope'], 'filtered')
        self.assertEqual(filtered['sourceColumns'], ['queue'])
        join = json.loads(query(self.path, 'sql', '''
            SELECT count(*) FROM conversations c JOIN teams t ON c.queue=t.name
        '''))
        self.assertEqual(join['tables'], ['conversations', 'teams'])
        self.assertEqual(join['sourceColumns'], ['name', 'queue'])
        self.assertNotIn('countScope', join)
        for sql in [
            'SELECT count(*) FROM subset',
            'SELECT count(*) FROM conversations WHERE queue IS NOT NULL GROUP BY queue',
            'SELECT count(DISTINCT queue) FROM conversations',
            'SELECT count(*) FROM conversations WHERE queue IN (SELECT name FROM teams)',
        ]:
            with self.subTest(sql=sql):
                self.assertNotIn('countScope', json.loads(query(self.path, 'sql', sql)))

    def test_dataset_read_forms(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('CREATE VIEW replies AS SELECT first_bot_reply_seconds AS delay FROM conversations')
        for sql, expected in [
            ('SELECT count(*) FROM CONVERSATIONS', [[1200]]),
            ('SELECT id FROM conversations WHERE 0', []),
            ('SELECT avg(delay) FROM replies', [[5.0]]),
            ('WITH c AS (SELECT queue FROM conversations) SELECT count(DISTINCT queue) FROM c', [[4]]),
            ('WITH c AS (SELECT count(*) AS n FROM conversations) SELECT n FROM c', [[1200]]),
            ('SELECT (SELECT first_bot_reply_seconds FROM conversations LIMIT 1)', [[5]]),
            ('SELECT EXISTS(SELECT 1 FROM conversations)', [[1]]),
            ('SELECT "queue" FROM conversations WHERE queue=\'Orders\' LIMIT 1', [['Orders']]),
            ("SELECT 'Total', sum(1) FROM conversations", [['Total', 1200]]),
        ]:
            with self.subTest(sql=sql):
                self.assertEqual(json.loads(query(self.path, 'sql', sql))['rows'], expected)

    def test_denied_queries_leave_dataset_unchanged(self):
        original = self.path.read_bytes()
        for sql in ['DELETE FROM conversations', 'PRAGMA query_only=OFF',
                    "UPDATE conversations SET queue='other' WHERE queue LIKE 'Ret%'",
                    "INSERT INTO conversations VALUES ('new','other',0,0)", 'DROP TABLE conversations',
                    "ATTACH DATABASE ':memory:' AS other", 'SELECT 1; SELECT 2',
                    "SELECT load_extension('unused')"]:
            with self.subTest(sql=sql), self.assertRaises(sqlite3.Error):
                query(self.path, 'sql', sql)
        with self.assertRaisesRegex(sqlite3.Error, 'not authorized'):
            query(self.path, 'sql', "SELECT replace(queue, 'R', '') FROM conversations")
        self.assertEqual(self.path.read_bytes(), original)

    def test_sql_tool_advertises_enforced_limits(self):
        tools = asyncio.run(server.list_tools())
        description = next(t.description for t in tools if t.name == 'execute_readonly_sql')
        for detail in ['20s timeout', '100 rows', '65536 JSON bytes', ' '.join(sorted(FUNCTIONS)),
                       'LIKE patterns up to 256 bytes', 'one scan']:
            self.assertIn(detail, description)
        for t in tools:
            if t.name in {'preview_table','execute_readonly_sql'}:
                self.assertIn('basis', t.inputSchema['required'])
                self.assertEqual(set(t.inputSchema['properties']['basis']['enum']),
                                 {'specified', 'confirmed', 'unique'})
                self.assertIn('ask_user', t.description)
            else:
                self.assertNotIn('basis', t.inputSchema['properties'])

    def test_text_filters_and_partitioned_lag(self):
        for predicate in ["queue LIKE 'Ret%'", "instr(queue, 'turn') = 3", "substr(queue,1,3)='Ret'"]:
            with self.subTest(predicate=predicate):
                rows = query(self.path, 'sql', 'SELECT count(*) FROM conversations WHERE ' + predicate)
                self.assertEqual([[300]], json.loads(rows)['rows'])
        result = query(self.path, 'sql', '''
            SELECT id, lag(first_human_reply_seconds) OVER (PARTITION BY queue ORDER BY id)
            FROM conversations WHERE id IN ('Orders-0','Orders-1','Returns-0','Returns-1')
            ORDER BY id
        ''')
        self.assertEqual(json.loads(result)['rows'], [
            ['Orders-0', None], ['Orders-1', 299], ['Returns-0', None], ['Returns-1', 299]])

    def test_like_pattern_limit_counts_bytes(self):
        pattern = 'é' * 128
        result = query(self.path, 'sql', f"SELECT queue LIKE '{pattern}' FROM conversations LIMIT 1")
        self.assertEqual([[0]], json.loads(result)['rows'])
        with self.assertRaisesRegex(sqlite3.OperationalError, 'pattern too complex'):
            query(self.path, 'sql', f"SELECT queue LIKE '{pattern}%' FROM conversations LIMIT 1")

    def test_sql_timeout_is_request_scoped(self):
        headers = {'x-service-token': 'local', 'x-dataset-id': 'support'}
        ctx = SimpleNamespace(request_context=SimpleNamespace(request=SimpleNamespace(headers=headers)))
        with patch.dict(os.environ, MCP_TOKEN='local', DATASET_ROOT=str(self.path.parent)), \
                patch.object(server, 'get_context', return_value=ctx):
            for raw in ['0', '-1', '1.5', '61', '', 'abc', '1,60']:
                headers['x-sql-timeout-seconds'] = raw
                with self.subTest(raw=raw), self.assertRaisesRegex(ValueError, 'SQL timeout'):
                    asyncio.run(execute_readonly_sql('specified', 'SELECT 1', ctx))
            for seconds in [1, 60, 20]:
                headers['x-sql-timeout-seconds'] = str(seconds)
                tools = asyncio.run(server.list_tools())
                sql = next(t for t in tools if t.name == 'execute_readonly_sql')
                self.assertTrue(sql.description.startswith(f'{seconds}s timeout'))
                self.assertEqual(set(sql.inputSchema['properties']), {'basis', 'sql'})

    def test_timeout_reports_how_to_reduce_work(self):
        headers = {'x-service-token': 'local', 'x-dataset-id': 'support'}
        request = SimpleNamespace(headers=headers)
        ctx = SimpleNamespace(request_context=SimpleNamespace(request=request))
        sql = 'SELECT sum(first_human_reply_seconds) FROM conversations'
        with patch.dict(os.environ, MCP_TOKEN='local', DATASET_ROOT=str(self.path.parent)), \
                patch('mcp_server.server.time') as clock:
            # Simulate elapsed query time without waiting for wall-clock deadlines.
            for seconds in [20, 1, 60]:
                if seconds != 20:
                    headers['x-sql-timeout-seconds'] = str(seconds)
                clock.monotonic.side_effect = [0, seconds + 0.1]
                with self.assertRaisesRegex(ValueError, f'exceeded {seconds}s.*narrower scope'):
                    asyncio.run(execute_readonly_sql('specified', sql, ctx))
                clock.monotonic.side_effect = [0] + [seconds - 0.1] * 100
                self.assertTrue(json.loads(asyncio.run(execute_readonly_sql('specified', sql, ctx)))['rows'])
