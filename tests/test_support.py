import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from demo.support import populate


# Independent reference query for the demo only. Never supplied to the agent.
REFERENCE = """
SELECT queue, SUM(CASE WHEN first_human_reply_seconds <= 300 THEN 1 ELSE 0 END),
       COUNT(*) FROM conversations GROUP BY queue
"""


class SupportTest(unittest.TestCase):
    def test_boundary_and_unanswered(self):
        with closing(sqlite3.connect(':memory:')) as db:
            db.execute('CREATE TABLE conversations(queue, first_bot_reply_seconds, first_human_reply_seconds)')
            db.executemany("INSERT INTO conversations VALUES ('Test', 5, ?)",
                           [(299,), (300,), (301,), (None,), (600,)])
            self.assertEqual(db.execute(REFERENCE).fetchall(), [('Test', 2, 5)])

    def test_baseline_and_batch(self):
        with TemporaryDirectory() as root:
            path = Path(root) / 'support.db'
            self.assertEqual(populate(path), 1200)
            expected = {'Returns': (240, 300), 'Payments': (270, 300),
                        'Orders': (285, 300), 'Delivery': (255, 300)}
            def counts():
                with closing(sqlite3.connect(path)) as db:
                    return {q: (hits, total) for q, hits, total in db.execute(REFERENCE)}
            self.assertEqual(counts(), expected)
            self.assertEqual(populate(path, batch=True), 20)
            self.assertEqual(populate(path, batch=True), 0)
            self.assertEqual(populate(path), 0)
            expected['Returns'] = (240, 320)
            self.assertEqual(counts(), expected)
