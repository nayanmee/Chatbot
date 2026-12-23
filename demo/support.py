"""Build the support demo or append its reproducible batch."""
import argparse
import sqlite3
from contextlib import closing
from pathlib import Path


def rows():
    for queue, hits in [('Returns', 240), ('Payments', 270), ('Orders', 285), ('Delivery', 255)]:
        for i in range(300):
            if i < hits:
                delay = (299, 300)[i] if i < 2 else 10 + (i * 37) % 289
            else:
                delay = None if i % 2 else 301 + (i - hits) * 7
            yield (f'{queue}-{i}', queue, 5, delay)


def populate(path, batch=False):
    if batch and not path.is_file():
        raise FileNotFoundError('Seed the support database first')
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        if not batch:
            db.execute('''CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY, queue TEXT NOT NULL,
                first_bot_reply_seconds INTEGER NOT NULL,
                first_human_reply_seconds INTEGER
            )''')
            data = rows()
        else:
            data = ((f'batch-{i}', 'Returns', 5, None if i % 2 else 600)
                    for i in range(20))
        db.executemany('''INSERT INTO conversations
            (id, queue, first_bot_reply_seconds, first_human_reply_seconds)
            VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING''', data)
        return db.total_changes


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['seed', 'batch'])
    parser.add_argument('path', type=Path)
    args = parser.parse_args()
    print(f'Inserted {populate(args.path, args.action == "batch")} conversations')
