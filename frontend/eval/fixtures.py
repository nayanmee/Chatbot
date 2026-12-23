"""Independent, disposable datasets and answer keys. Never copy the user's run DB."""
import json
import random
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from demo.support import populate, rows

def fixture(root, seed):
    root.mkdir(exist_ok=True, parents=True)
    raw = list(rows())
    random.Random(seed).shuffle(raw)
    variants = {
        "atlas": ("places", "country, capital", [("Australia", "Canberra"), ("Peru", "Lima")]),
        "weights": ("weighings", "id, gross_kg, net_kg", [(1, 12, 9), (2, 18, 11)]),
        "renamed": ("tickets", "ticket_id, team_name, bot_delay_s, human_delay_s, misc",
                    [(*row, 113) for row in raw]),
        "boundary": ("chats", "id, queue, bot_seconds, human_seconds",
                    [(i, "Test", 5, v) for i, v in enumerate([299, 300, 301, None, 600])]),
        "long": ("interactions", "first_human_reply_seconds, service_queue_display_name, id, first_bot_reply_seconds",
                 [(v,q+" customer assistance",i,b) for i,q,b,v in raw]),
    }
    for name,(table,fields,records) in variants.items():
        with closing(sqlite3.connect(root / (name+".db"))) as db, db:
            db.execute(f"CREATE TABLE {table} ({fields})")
            marks = ",".join("?" for _ in records[0])
            db.executemany(f"INSERT INTO {table} VALUES ({marks})",records)
    with closing(sqlite3.connect(root/"empty.db")) as db:
        db.execute("VACUUM")
    # The demo generator writes to target/ecommerce.db, relative to the isolated cwd.
    import demo.ecommerce
    with closing(sqlite3.connect("target/ecommerce.db")) as db:
        assert dict(db.execute("""SELECT category,sum(unit_price_inr*units) FROM purchases
            JOIN products USING(sku) WHERE state='paid' GROUP BY category""")) == {"Books":1200,"Audio":2500}
    for kind in ("hits","other","misses"):
        populate(root/(kind+".db"))

def mutate(path, kind):
    if kind == "misses":
        count = populate(path, batch=True)
    elif kind in ("weights", "rename-weight"):
        # Keep the two shipments and their gross weights unchanged. Net means
        # go from 10 kg to 7 kg to 5 kg across successive uploads.
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("UPDATE weighings SET net_kg=net_kg-?", (3 if kind == "weights" else 2,))
            if kind == "rename-weight":
                db.execute("ALTER TABLE weighings RENAME COLUMN net_kg TO contents_kg")
            count = db.total_changes
    elif kind == "tickets":
        # Change only the local file that the browser will upload again.
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("ALTER TABLE tickets ADD COLUMN batch_label TEXT")
            db.executemany("INSERT INTO tickets VALUES (?, 'Returns', 5, NULL, 113, 'new')",
                           [(f"extra-{i}",) for i in range(20)])
            count = db.total_changes
    else:
        with closing(sqlite3.connect(path)) as db, db:
            db.executemany("INSERT OR IGNORE INTO conversations VALUES(?,?,5,?)",
                [(f"v-{i}","Returns" if kind=="hits" else "Orders",100 if kind=="hits" else 600) for i in range(20)])
            count=db.total_changes
    print(count)

def reference(path):
    with closing(sqlite3.connect(path)) as db:
        out={}
        for q,seconds in db.execute("select queue,first_human_reply_seconds from conversations"):
            stats=out.setdefault(q,[0,0,0,0])
            stats[0]+=1
            if seconds is not None:
                stats[1]+=1
                stats[2]+=seconds
                stats[3]+=int(seconds<=300)
        print(json.dumps({q:dict(total=n,answered=a,mean=round(t/a,5),met=m,pct=round(m*100/n,6))
                          for q,(n,a,t,m) in out.items()}))

if __name__ == "__main__":
    action, path, *extra = sys.argv[1:]
    path=Path(path)
    if action=="prepare": fixture(path,int(extra[0]))
    elif action=="seed": populate(path)
    elif action=="reference": reference(path)
    elif action=="mutate": mutate(path, extra[0])
    elif action=="enqueue":
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("""INSERT INTO runs(id,request,chat,question,source,status,created)
                VALUES(?,?,?,'Pre-dispatch fixture','WEB','QUEUED',datetime('now'))""",extra)
    elif action=="check-storage":
        with closing(sqlite3.connect(path)) as db:
            print("leak" if any(extra[0] in line for line in db.iterdump()) else "clean")
