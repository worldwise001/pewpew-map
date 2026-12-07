"""SQLite persistence for pewpew (stdlib only).

- traces:    traceroute runs with their hops
- cache:     TTL'd lookup results (ASN/peering, RDAP, rDNS, Shodan, IP->ASN)
- hits:      traffic rolled up into 1-minute buckets, kept for a retention window
- own_hits:  the same for pewpew's own lookups and downloads, kept apart so they can be shown or hidden
- settings:  choices made in the page that the server keeps
- host_meta: last known names / ASN / location per IP, so the hits page survives restarts
- pair_names: names a connection between two IPs was made for (TLS SNI / HTTP Host, or the client's DNS lookup)
"""
import json
import os
import sqlite3
import threading
import time
import unicodedata

from .trace import tcptrace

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
CREATE TABLE IF NOT EXISTS own_hits (    -- same columns as hits: pewpew's own lookups and downloads
    bucket INTEGER NOT NULL, src TEXT NOT NULL, dst TEXT NOT NULL, cat TEXT NOT NULL, tr TEXT NOT NULL, enc TEXT NOT NULL,
    err INTEGER NOT NULL, dir TEXT NOT NULL, port INTEGER NOT NULL, pkts INTEGER NOT NULL, bytes INTEGER NOT NULL,
    PRIMARY KEY (bucket, src, dst, cat, tr, enc, err, dir, port)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS host_meta (
    ip        TEXT PRIMARY KEY,
    kind      TEXT,
    meta      TEXT NOT NULL,         -- JSON: names, mac, vendor, geo, asn
    updated   REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS hop_places (   -- where the current rules put each hop of each saved trace (replace_saved.py)
    trace_id  INTEGER NOT NULL,
    ttl       INTEGER NOT NULL,
    ip        TEXT NOT NULL,
    city      TEXT,
    cc        TEXT,
    lat       REAL,
    lon       REAL,
    via       TEXT,                  -- asn | name | ix | geoip | traceroute | unplaced ...
    conf      TEXT,
    probable  INTEGER NOT NULL DEFAULT 0,
    radius_km REAL,
    how       TEXT,                  -- the fact's reasons, joined
    stamp     TEXT NOT NULL,         -- the rules these were computed with
    PRIMARY KEY (trace_id, ttl)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS hop_places_ip ON hop_places (ip);
CREATE INDEX IF NOT EXISTS hop_places_city ON hop_places (city);
CREATE INDEX IF NOT EXISTS hop_places_via ON hop_places (via);
CREATE INDEX IF NOT EXISTS hop_places_probable ON hop_places (probable) WHERE probable = 1;
CREATE TABLE IF NOT EXISTS placement_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pair_names (
    a         TEXT NOT NULL,         -- the pair, sorted: a < b
    b         TEXT NOT NULL,
    name      TEXT NOT NULL,
    how       TEXT NOT NULL,         -- sni | dns
    last      REAL NOT NULL,
    PRIMARY KEY (a, b, name)
) WITHOUT ROWID;
"""


PLACE_VIAS = ("name", "asn", "geoip", "ix", "edge", "anycast", "unplaced", "traceroute")


def fold(text):
    """Lower case without accents: 'Montréal' and 'montreal' are the same place for a search."""
    return "".join(c for c in unicodedata.normalize("NFKD", str(text or "")) if not unicodedata.combining(c)).casefold().strip()


TRACE_KEEP = 30 * 86400   # traceroutes are kept at least this long, whatever --retention says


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
        if "note" not in {r[1] for r in self.db.execute("PRAGMA table_info(traces)")}:
            self.db.execute("ALTER TABLE traces ADD COLUMN note TEXT")   # the sanity check's verdict on a row
        self.lock = threading.Lock()

    def _batch(self, sql, rows):
        """executemany in one transaction; a failure rolls back, or the connection would stay inside the
        aborted transaction and every later write would die on BEGIN."""
        with self.lock:
            self.db.execute("BEGIN")
            try:
                self.db.executemany(sql, rows)
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
            self.db.execute("COMMIT")

    # ---- traces
    def save_trace(self, t):
        with self.lock:
            cur = self.db.execute(
                "INSERT INTO traces (ip, started, finished, status, hops) VALUES (?, ?, ?, ?, ?)",
                (t["ip"], t["started"], t.get("finished"), t["status"], json.dumps(tcptrace.upto(t["hops"], t["ip"]))))
            return cur.lastrowid

    def last_trace(self, ip):
        with self.lock:
            row = self.db.execute(
                "SELECT id, ip, started, finished, status, hops, note FROM traces WHERE ip = ? "
                "ORDER BY started DESC LIMIT 1", (ip,)).fetchone()
        if not row:
            return None
        return {"id": row[0], "ip": row[1], "started": row[2], "finished": row[3], "status": row[4],
                "hops": tcptrace.upto(json.loads(row[5]), row[1]), "cached": True, "note": row[6]}

    def trace_rows(self):
        """Every saved trace, newest first: [(id, ip, started, status, hops as saved)]. For the sanity check."""
        with self.lock:
            return self.db.execute("SELECT id, ip, started, status, hops FROM traces ORDER BY started DESC").fetchall()

    def state_get(self, key, default=None):
        with self.lock:
            r = self.db.execute("SELECT value FROM placement_state WHERE key = ?", (key,)).fetchone()
        return r[0] if r else default

    def state_set(self, key, value):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO placement_state (key, value) VALUES (?, ?)", (key, value))

    def rdns_names(self):
        """{ip: name} for every answer in the reverse-DNS cache."""
        with self.lock:
            rows = self.db.execute("SELECT key, value FROM cache WHERE kind = 'rdns'").fetchall()
        out = {}
        for k, v in rows:
            try:
                name = json.loads(v).get("name")
            except (ValueError, AttributeError):
                continue
            if name:
                out[k] = name
        return out

    def hop_place_cities(self):
        """{(trace_id, ttl): city} as stored, to count what a re-placement changes."""
        with self.lock:
            return {(t, n): c for t, n, c in self.db.execute("SELECT trace_id, ttl, city FROM hop_places")}

    def apply_replaced(self, batch):
        """One transaction for a batch of saved traces: [(trace_id, hops JSON to store or None to leave, [place rows])].
        A place row is (ttl, ip, city, cc, lat, lon, via, conf, probable, radius_km, how, stamp). All or nothing."""
        with self.lock:
            self.db.execute("BEGIN")
            try:
                for tid, hops, rows in batch:
                    if hops is not None:
                        self.db.execute("UPDATE traces SET hops = ? WHERE id = ?", (hops, tid))
                    self.db.execute("DELETE FROM hop_places WHERE trace_id = ?", (tid,))
                    self.db.executemany("INSERT OR REPLACE INTO hop_places VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                                        [(tid, *r) for r in rows])
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
            self.db.execute("COMMIT")

    def search_places(self, text="", vias=(), probable=False, cities=8, dests=50):
        """Hops by the place the rules gave them, for the search box: [{city, cc, hops, routes, probable, dests: [...]}].
        `text` matches a city (accent- and case-insensitive; exact, then prefix, then inside) or a two-letter country code;
        `vias` keeps hops placed that way (name, asn = a site rule, geoip, ix, edge, anycast, unplaced, traceroute);
        `probable` keeps the approximate ones. At most `cities` cities, each with at most `dests` destinations (the
        routes the hops sit on, as the trace's destination address). Read-only; uses the hop_places indexes."""
        want = fold(text)
        vias = [v for v in vias if v in PLACE_VIAS]
        where, args = ["h.city IS NOT NULL"], []
        if vias:
            where.append("h.via IN (%s)" % ",".join("?" * len(vias)))
            args += vias
        if probable:
            where.append("h.probable = 1")
        with self.lock:   # which cities are candidates (an index scan), so the counting below only touches those
            cands = self.db.execute("SELECT DISTINCT h.city, h.cc FROM hop_places h WHERE " + " AND ".join(where), args).fetchall()
        keep = []
        for city, cc in cands:
            key = fold(city)
            if not want or key.startswith(want) or (len(want) >= 3 and want in key) or (len(want) == 2 and (cc or "").casefold() == want):
                keep.append(city)
        rows = []
        for i in range(0, len(keep), 200):
            chunk = keep[i:i + 200]
            with self.lock:
                rows += self.db.execute(
                    "SELECT h.city, h.cc, COUNT(*), COUNT(DISTINCT t.ip), SUM(h.probable) FROM hop_places h JOIN traces t ON t.id = h.trace_id "
                    "WHERE h.city IN (%s) AND %s GROUP BY h.city, h.cc" % (",".join("?" * len(chunk)), " AND ".join(where)),
                    [*chunk, *args]).fetchall()
        found = []
        for city, cc, hops, routes, prob in rows:
            key = fold(city)
            if not want:
                rank = 3
            elif key == want:
                rank = 0
            elif key.startswith(want):
                rank = 1
            else:
                rank = 2
            found.append((rank, -hops, city, cc, hops, routes, int(prob or 0)))
        found.sort()
        out = []
        for _r, _h, city, cc, hops, routes, prob in found[:cities]:
            with self.lock:
                ds = [r[0] for r in self.db.execute(
                    "SELECT t.ip FROM hop_places h JOIN traces t ON t.id = h.trace_id WHERE h.city = ? AND h.cc IS ? "
                    + (" AND h.via IN (%s)" % ",".join("?" * len(vias)) if vias else "") + (" AND h.probable = 1" if probable else "")
                    + " GROUP BY t.ip ORDER BY MAX(t.started) DESC LIMIT ?", [city, cc, *vias, dests])]
            out.append({"city": city, "cc": cc, "hops": hops, "routes": routes, "probable": prob, "dests": ds})
        return out

    def prune_hop_places(self):
        """Forget places of traces that are gone (retention, the sanity check)."""
        with self.lock:
            self.db.execute("DELETE FROM hop_places WHERE trace_id NOT IN (SELECT id FROM traces)")

    def backup_to(self, dest):
        """A consistent copy of the database (WAL included) at `dest`, through SQLite's backup API."""
        import sqlite3
        out = sqlite3.connect(dest)
        try:
            with self.lock:
                self.db.backup(out)
        finally:
            out.close()

    def apply_sanity(self, delete, notes):
        """Delete the trace ids in `delete`, then set each id in `notes` to its note (the rest are cleared)."""
        with self.lock:
            self.db.execute("BEGIN")
            try:
                self.db.execute("UPDATE traces SET note = NULL WHERE note IS NOT NULL")
                self.db.executemany("DELETE FROM traces WHERE id = ?", [(i,) for i in delete])
                self.db.executemany("UPDATE traces SET note = ? WHERE id = ?", [(n, i) for i, n in notes.items()])
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
            self.db.execute("COMMIT")

    def latest_traces(self, since):
        """Most recent finished trace per IP started after `since`: [(ip, started, hops)]."""
        with self.lock:
            rows = self.db.execute(
                "SELECT t.ip, t.started, t.hops FROM traces t JOIN ("
                "  SELECT ip, MAX(started) AS m FROM traces WHERE status = 'done' AND started >= ? GROUP BY ip"
                ") x ON x.ip = t.ip AND x.m = t.started", (since,)).fetchall()
        return [(r[0], r[1], tcptrace.upto(json.loads(r[2]), r[0])) for r in rows]

    def min_rtts(self):
        """{ip: least reply time in ms} over every stored run, where a hop's time is the least of its own and every later
        hop's in that run (a router cannot be farther than a later hop that answers sooner). A bound on distance from
        wherever the traces ran, tighter than any single run's slow replies."""
        with self.lock:
            rows = self.db.execute("SELECT ip, hops FROM traces WHERE status = 'done'").fetchall()
        best = {}
        for dest, raw in rows:
            try:
                hops = tcptrace.upto(json.loads(raw), dest)
            except ValueError:
                continue
            soonest = None
            for h in reversed(hops):
                r = h.get("rtt")
                if isinstance(r, (int, float)) and not isinstance(r, bool) and r > 0:
                    soonest = r if soonest is None else min(soonest, r)
                ip = h.get("ip")
                if ip and soonest is not None and not h.get("private"):
                    if soonest < best.get(ip, float("inf")):
                        best[ip] = soonest
        return best

    def update_trace_hops(self, rows):
        """Rewrite the hops of saved traces: rows are [(id, hops list)]. Used to refresh the location data a hop carries."""
        self._batch("UPDATE traces SET hops = ? WHERE id = ?", [(json.dumps(h), i) for i, h in rows])

    def hit_addresses(self):
        """{ip: (last bucket, bytes)} for every address in the traffic history, either end of a flow."""
        with self.lock:
            rows = self.db.execute(
                "SELECT ip, MAX(b), SUM(n) FROM (SELECT src AS ip, bucket AS b, bytes AS n FROM hits "
                "UNION ALL SELECT dst, bucket, bytes FROM hits) GROUP BY ip").fetchall()
        return {ip: (b, n) for ip, b, n in rows}

    def pair_addresses(self):
        """[(ip, last)] for both ends of every connection that has a name (SNI / DNS)."""
        with self.lock:
            rows = self.db.execute("SELECT a, last FROM pair_names UNION SELECT b, last FROM pair_names").fetchall()
        return rows

    def cache_addresses(self):
        """[(key, fetched)] for lookup-cache keys (rDNS, ASN, RDAP ...): the caller keeps the ones that are addresses."""
        with self.lock:
            return self.db.execute("SELECT key, fetched FROM cache WHERE kind IN ('rdns', 'ipasn', 'rdap', 'rdap2', 'ping', 'shodan')").fetchall()

    def all_meta(self):
        """[(ip, meta dict, updated)] for every host_meta row."""
        with self.lock:
            rows = self.db.execute("SELECT ip, meta, updated FROM host_meta").fetchall()
        return [(ip, json.loads(m), u) for ip, m, u in rows]

    def trace_history(self, ip, limit=10):
        with self.lock:
            rows = self.db.execute(
                "SELECT id, started, status, hops FROM traces WHERE ip = ? ORDER BY started DESC LIMIT ?",
                (ip, limit)).fetchall()
        return [{"id": r[0], "started": r[1], "status": r[2], "hop_count": len(tcptrace.upto(json.loads(r[3]), ip))} for r in rows]

    def trace_runs(self, ip, limit=10):
        """The stored runs of one address, newest first, each with the few fields a comparison needs per hop (ttl, ip, rtt, method,
        asn): [{id, started, status, hops}]. At most `limit` runs; never the geo or name records."""
        with self.lock:
            rows = self.db.execute(
                "SELECT id, started, status, hops FROM traces WHERE ip = ? ORDER BY started DESC LIMIT ?",
                (ip, max(1, min(int(limit), 10)))).fetchall()
        out = []
        for rid, started, status, hops in rows:
            try:
                hs = tcptrace.upto(json.loads(hops), ip)
            except ValueError:
                hs = []
            out.append({"id": rid, "started": started, "status": status,
                        "hops": [{k: h[k] for k in ("ttl", "ip", "rtt", "method", "asn", "as_name") if h.get(k) not in (None, "")}
                                 for h in hs if isinstance(h, dict)]})
        return out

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
    def add_hits(self, rows, own=False):
        """rows: iterable of (bucket, src, dst, cat, tr, enc, err, dir, port, pkts, bytes). own: pewpew's own traffic."""
        self._batch(
            f"INSERT INTO {'own_hits' if own else 'hits'} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT (bucket, src, dst, cat, tr, enc, err, dir, port) DO UPDATE SET "
            "pkts = pkts + excluded.pkts, bytes = bytes + excluded.bytes", rows)

    def query_hits(self, since, own=False):
        """own: also count pewpew's own lookups and downloads."""
        table = "(SELECT * FROM hits UNION ALL SELECT * FROM own_hits)" if own else "hits"
        with self.lock:
            return self.db.execute(
                "SELECT src, dst, cat, tr, enc, err, dir, port, SUM(pkts), SUM(bytes), MIN(bucket), MAX(bucket) "
                f"FROM {table} WHERE bucket >= ? GROUP BY src, dst, cat, tr, enc, err, dir, port", (since,)).fetchall()

    def setting(self, key):
        with self.lock:
            row = self.db.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return json.loads(row[0]) if row else None

    def set_setting(self, key, value):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (key, json.dumps(value)))

    def hits_range(self):
        with self.lock:
            return self.db.execute("SELECT MIN(bucket), MAX(bucket), COUNT(*) FROM hits").fetchone()

    def prune(self, retention_s):
        cutoff = time.time() - retention_s
        with self.lock:
            self.db.execute("DELETE FROM hits WHERE bucket < ?", (cutoff,))
            self.db.execute("DELETE FROM own_hits WHERE bucket < ?", (cutoff,))
            self.db.execute("DELETE FROM host_meta WHERE updated < ?", (cutoff,))
            self.db.execute("DELETE FROM pair_names WHERE last < ?", (cutoff,))
            self.db.execute("DELETE FROM cache WHERE fetched < ?", (time.time() - 30 * 86400,))
            # auto-tracing adds a few hundred traces a day, each with its hops as JSON: age them out too
            self.db.execute("DELETE FROM traces WHERE started < ?", (time.time() - max(retention_s, TRACE_KEEP),))

    # ---- host metadata
    def upsert_meta(self, metas):
        now = time.time()
        self._batch("INSERT OR REPLACE INTO host_meta (ip, kind, meta, updated) VALUES (?, ?, ?, ?)",
                    [(m["ip"], m.get("kind"), json.dumps(m), now) for m in metas])

    # ---- which names each IP pair was used for
    def upsert_pair_names(self, rows):
        """rows: (a, b, name, how, last). An SNI sighting is never downgraded to a DNS one."""
        self._batch(
            "INSERT INTO pair_names (a, b, name, how, last) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT (a, b, name) DO UPDATE SET last = MAX(last, excluded.last), "
            "how = CASE WHEN how = 'sni' THEN 'sni' ELSE excluded.how END", rows)

    def get_pair_names(self, pairs, per_pair=6):
        """{(a, b): [[name, how], ...]}, SNI first, then most recent."""
        out = {}
        pairs = list(pairs)
        with self.lock:
            for i in range(0, len(pairs), 400):
                chunk = pairs[i:i + 400]
                q = ("SELECT a, b, name, how FROM pair_names WHERE " + " OR ".join(["(a = ? AND b = ?)"] * len(chunk)) +
                     " ORDER BY how = 'sni' DESC, last DESC")
                for a, b, name, how in self.db.execute(q, [x for p in chunk for x in p]):
                    lst = out.setdefault((a, b), [])
                    if len(lst) < per_pair:
                        lst.append([name, how])
        return out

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
