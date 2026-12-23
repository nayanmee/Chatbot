import asyncio
import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from demo.support import populate
from mcp_server.server import FUNCTIONS, execute_readonly_sql, query, server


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

    def test_denied_queries_leave_dataset_unchanged(self):
        for sql in ['DELETE FROM conversations', 'PRAGMA query_only=OFF',
                    "ATTACH DATABASE ':memory:' AS other", 'SELECT 1; SELECT 2',
                    "SELECT load_extension('unused')"]:
            with self.subTest(sql=sql), self.assertRaises(sqlite3.Error):
                query(self.path, 'sql', sql)
        result = json.loads(query(self.path, 'sql', 'SELECT count(*) FROM conversations'))
        self.assertEqual([[1200]], result['rows'])

    def test_sql_tool_advertises_enforced_limits(self):
        tools = asyncio.run(server.list_tools())
        description = next(t.description for t in tools if t.name == 'execute_readonly_sql')
        for detail in ['5s', '100 rows', '65536 JSON bytes', ' '.join(sorted(FUNCTIONS)),
                       'LIKE and instr are blocked', 'substr']:
            self.assertIn(detail, description)
        for predicate in ["queue LIKE 'Ret%'", "instr(queue, 'Ret') = 1"]:
            with self.subTest(predicate=predicate), self.assertRaises(sqlite3.Error):
                query(self.path, 'sql', 'SELECT count(*) FROM conversations WHERE ' + predicate)
        rows = query(self.path, 'sql', "SELECT count(*) FROM conversations WHERE substr(queue,1,3)='Ret'")
        self.assertEqual([[300]], json.loads(rows)['rows'])

    def test_timeout_reports_how_to_reduce_work(self):
        request = SimpleNamespace(headers={'x-service-token': 'local', 'x-dataset-id': 'support'})
        ctx = SimpleNamespace(request_context=SimpleNamespace(request=request))
        with patch.dict(os.environ, MCP_TOKEN='local', DATASET_ROOT=str(self.path.parent)), \
                patch('mcp_server.server.time') as clock:
            # Cross the deadline at the first progress callback without sleeping.
            clock.monotonic.side_effect = [0, 6]
            with self.assertRaisesRegex(ValueError, 'exceeded 5s.*narrower scope'):
                asyncio.run(execute_readonly_sql('SELECT sum(first_human_reply_seconds) FROM conversations', ctx))
