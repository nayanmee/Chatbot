import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from demo.support import populate
from mcp_server.server import query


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
