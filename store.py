"""SQLite persistence for pewpew (stdlib only).

- traces:    traceroute runs with their hops
- cache:     TTL'd lookup results (ASN/peering, RDAP, rDNS, Shodan, IP->ASN)
- hits:      traffic rolled up into 1-minute buckets, kept for a retention window
- host_meta: last known names / ASN / location per IP, so the hits page survives restarts
"""
import json
import os
import sqlite3
import threading
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS traces (
    id        INTEGER PRIMARY KEY,
    ip        TEXT NOT NULL,
    started   REAL NOT NULL,
    finished  REAL,
    status    TEXT NOT NULL,
    hops      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS traces_ip ON traces (ip, started DESC);
CREATE TABLE IF NOT EXISTS cache (
    kind      TEXT NOT NULL,
    key       TEXT NOT NULL,
    fetched   REAL NOT NULL,
    value     TEXT NOT NULL,
    PRIMARY KEY (kind, key)
);
CREATE TABLE IF NOT EXISTS hits (
    bucket    INTEGER NOT NULL,      -- unix minute (epoch // 60 * 60)
    src       TEXT NOT NULL,
    dst       TEXT NOT NULL,
    cat       TEXT NOT NULL,
    tr        TEXT NOT NULL,
    enc       TEXT NOT NULL,
    err       INTEGER NOT NULL,
    dir       TEXT NOT NULL,         -- out | in | scan | lan | transit
    port      INTEGER NOT NULL,      -- service (server-side) port, 0 if none
    pkts      INTEGER NOT NULL,
    bytes     INTEGER NOT NULL,
    PRIMARY KEY (bucket, src, dst, cat, tr, enc, err, dir, port)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS hits_bucket ON hits (bucket);
CREATE TABLE IF NOT EXISTS host_meta (
    ip        TEXT PRIMARY KEY,
    kind      TEXT,
    meta      TEXT NOT NULL,         -- JSON: names, mac, vendor, geo, asn
    updated   REAL NOT NULL
);
"""


def default_path():
    base = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    return os.path.join(base, "pewpew", "pewpew.sqlite")


class Store:
    def __init__(self, path):
        self.path = path
        if path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.executescript(SCHEMA)
        self.lock = threading.Lock()

    # ---- traces
    def save_trace(self, t):
        with self.lock:
            cur = self.db.execute(
                "INSERT INTO traces (ip, started, finished, status, hops) VALUES (?, ?, ?, ?, ?)",
                (t["ip"], t["started"], t.get("finished"), t["status"], json.dumps(t["hops"])))
            return cur.lastrowid

    def last_trace(self, ip):
        with self.lock:
            row = self.db.execute(
                "SELECT id, ip, started, finished, status, hops FROM traces WHERE ip = ? "
                "ORDER BY started DESC LIMIT 1", (ip,)).fetchone()
        if not row:
            return None
        return {"id": row[0], "ip": row[1], "started": row[2], "finished": row[3], "status": row[4],
                "hops": json.loads(row[5]), "cached": True}

    def latest_traces(self, since):
        """Most recent finished trace per IP started after `since`: [(ip, started, hops)]."""
        with self.lock:
            rows = self.db.execute(
                "SELECT t.ip, t.started, t.hops FROM traces t JOIN ("
                "  SELECT ip, MAX(started) AS m FROM traces WHERE status = 'done' AND started >= ? GROUP BY ip"
                ") x ON x.ip = t.ip AND x.m = t.started", (since,)).fetchall()
        return [(r[0], r[1], json.loads(r[2])) for r in rows]

    def trace_history(self, ip, limit=10):
        with self.lock:
            rows = self.db.execute(
                "SELECT id, started, status, hops FROM traces WHERE ip = ? ORDER BY started DESC LIMIT ?",
                (ip, limit)).fetchall()
        return [{"id": r[0], "started": r[1], "status": r[2], "hop_count": len(json.loads(r[3]))} for r in rows]

    # ---- lookup cache
    def get(self, kind, key, max_age):
        with self.lock:
            row = self.db.execute("SELECT fetched, value FROM cache WHERE kind = ? AND key = ?",
                                  (kind, str(key))).fetchone()
        if not row or time.time() - row[0] > max_age:
            return None
        v = json.loads(row[1])
        if isinstance(v, dict):
            v["_fetched"] = row[0]
        return v

    def put(self, kind, key, value):
        if isinstance(value, dict):
            value = {k: v for k, v in value.items() if k != "_fetched"}
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO cache (kind, key, fetched, value) VALUES (?, ?, ?, ?)",
                            (kind, str(key), time.time(), json.dumps(value)))

    # ---- hits (windowed traffic history)
    def add_hits(self, rows):
        """rows: iterable of (bucket, src, dst, cat, tr, enc, err, dir, port, pkts, bytes)."""
        with self.lock:
            self.db.execute("BEGIN")
            self.db.executemany(
                "INSERT INTO hits VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT (bucket, src, dst, cat, tr, enc, err, dir, port) DO UPDATE SET "
                "pkts = pkts + excluded.pkts, bytes = bytes + excluded.bytes", rows)
            self.db.execute("COMMIT")

    def query_hits(self, since):
        with self.lock:
            return self.db.execute(
                "SELECT src, dst, cat, tr, enc, err, dir, port, SUM(pkts), SUM(bytes), MIN(bucket), MAX(bucket) "
                "FROM hits WHERE bucket >= ? GROUP BY src, dst, cat, tr, enc, err, dir, port", (since,)).fetchall()

    def hits_range(self):
        with self.lock:
            return self.db.execute("SELECT MIN(bucket), MAX(bucket), COUNT(*) FROM hits").fetchone()

    def prune(self, retention_s):
        cutoff = time.time() - retention_s
        with self.lock:
            self.db.execute("DELETE FROM hits WHERE bucket < ?", (cutoff,))
            self.db.execute("DELETE FROM host_meta WHERE updated < ?", (cutoff,))
            self.db.execute("DELETE FROM cache WHERE fetched < ?", (time.time() - 30 * 86400,))

    # ---- host metadata
    def upsert_meta(self, metas):
        now = time.time()
        with self.lock:
            self.db.execute("BEGIN")
            self.db.executemany("INSERT OR REPLACE INTO host_meta (ip, kind, meta, updated) VALUES (?, ?, ?, ?)",
                                [(m["ip"], m.get("kind"), json.dumps(m), now) for m in metas])
            self.db.execute("COMMIT")

    def get_meta(self, ips):
        out = {}
        ips = list(ips)
        with self.lock:
            for i in range(0, len(ips), 500):
                chunk = ips[i:i + 500]
                q = "SELECT ip, meta FROM host_meta WHERE ip IN (%s)" % ",".join("?" * len(chunk))
                for ip, meta in self.db.execute(q, chunk):
                    out[ip] = json.loads(meta)
        return out
