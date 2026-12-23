"""Create the standalone second upload fixture."""
import sqlite3
from contextlib import closing
from pathlib import Path

path = Path("target/ecommerce.db")
path.parent.mkdir(exist_ok=True)
with closing(sqlite3.connect(path)) as db, db:
    db.execute("CREATE TABLE IF NOT EXISTS products(sku TEXT PRIMARY KEY, category TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS purchases(receipt INTEGER PRIMARY KEY, sku TEXT REFERENCES products, units INTEGER, unit_price_inr INTEGER, state TEXT)")
    db.executemany("INSERT OR IGNORE INTO products VALUES(?,?)", [('A','Books'),('B','Audio'),('C','Books')])
    db.executemany("INSERT OR IGNORE INTO purchases VALUES(?,?,?,?,?)", [
        (1,'A',2,300,'paid'),(2,'B',1,1500,'paid'),(3,'C',3,200,'paid'),
        (4,'B',5,1500,'cancelled'),(5,'B',2,500,'paid')])
