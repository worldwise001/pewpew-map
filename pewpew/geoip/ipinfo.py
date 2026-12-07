"""IPinfo API: location (and whatever else the plan returns) for the public addresses pewpew places or describes.

On whenever a token is in the environment (see server.py), unless --no-ipinfo. The token is read from the environment
only, sent in an Authorization header, and never logged, cached, put in a URL or an error message, or shown by any
endpoint. Only the IP address of a host or hop router is sent: no hostnames, MACs, LAN addresses or traffic.

Answers live in their own SQLite file (`ipinfo-cache.sqlite` beside the main database): one row per address, or per
covering prefix when an answer states its network, the whole response, when it was fetched, and "no location"
answers too. A lookup finds the longest covering prefix first. The file is not touched by the sanity check or the
history pruning and can be copied or deleted on its own. The same file counts requests per calendar month and per day.

The plan allows a number of requests a month. pewpew stops at 95% of it and spreads what is left over the remaining
days of the month, so a busy first day cannot spend the month. A 429 pauses requests until the next month starts.
Geo asks `fill(ip)` while placing an address: a cached answer comes back at once and is only ever one more vote
beside the local databases; an unknown address is queued (newest first) and `on_result(ip)` fires when it lands.
"""
import calendar
import collections
import ipaddress
import json
import math
import os
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request

from .mmdb import ipinfo_city

URL = "https://ipinfo.io/{ip}/json"
TTL = 30 * 86400
MONTHLY_LIMIT = 150_000
SOFT = 0.95                    # stop at this share of the monthly limit
BACKOFF_MIN, BACKOFF_MAX = 60, 3600
QUEUE_MAX = 5000
TRIES = 3
RAW_MAX = 16384               # most of a response kept: the whole of a normal one is under 2 KB
MIN_PLEN = {4: 16, 6: 32}     # a stated network wider than this is not trusted to cover its neighbours

SCHEMA = """
CREATE TABLE IF NOT EXISTS answers (
    ver     INTEGER NOT NULL,      -- 4 | 6
    first   BLOB NOT NULL,         -- first address of the network, packed
    last    BLOB NOT NULL,         -- last address, packed
    plen    INTEGER NOT NULL,
    fetched REAL NOT NULL,
    neg     INTEGER NOT NULL,      -- 1: the answer had no location
    rec     TEXT NOT NULL,         -- the location as a MaxMind-shaped record (Geo's vote)
    raw     TEXT NOT NULL,         -- the response as received
    PRIMARY KEY (ver, first, plen)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS used (period TEXT PRIMARY KEY, n INTEGER NOT NULL);   -- 'YYYY-MM' and 'YYYY-MM-DD'
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
"""


def default_cache_path(db_path):
    """ipinfo-cache.sqlite beside the main database (in memory when that is)."""
    if not db_path or db_path == ":memory:":
        return ":memory:"
    return os.path.join(os.path.dirname(os.path.abspath(db_path)), "ipinfo-cache.sqlite")


def eligible(ip):
    """Public unicast addresses only: not private, loopback, link-local, multicast, reserved or CGNAT."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return a.is_global and not a.is_multicast


def parse(js):
    """An IPinfo answer's location as a MaxMind-shaped record ({} when it has none). Handles the flat shape (`loc`
    "lat,lng", `country`, `city`) and the nested `geo` object of the Core/Plus tiers (latitude, longitude,
    country_code, radius). Bogon answers have no location."""
    if not isinstance(js, dict) or js.get("bogon"):
        return {}
    flat = {"city": js.get("city"), "country": js.get("country"), "region": js.get("region"), "region_code": js.get("region_code")}
    if isinstance(js.get("geo"), dict):
        flat.update(js["geo"])
    if "latitude" not in flat and "lat" not in flat:
        try:
            lat, lon = str(js.get("loc", "")).split(",")
            flat.update(latitude=lat, longitude=lon)
        except ValueError:
            pass
    return ipinfo_city(flat) if "latitude" in flat or "lat" in flat else {}


def stated_network(js, ip):
    """The network an answer says it covers, when it says one (a `network`, `range` or `route` CIDR) that holds `ip` and
    is not absurdly wide; else the address alone."""
    a = ipaddress.ip_address(ip)
    for key in ("network", "range", "route"):
        v = js.get(key) if isinstance(js, dict) else None
        if isinstance(v, str):
            try:
                n = ipaddress.ip_network(v, strict=False)
            except ValueError:
                continue
            if n.version == a.version and a in n and n.prefixlen >= MIN_PLEN[a.version]:
                return n
    return ipaddress.ip_network(f"{ip}/{a.max_prefixlen}")


def scrub(text, token):
    """`text` with the token removed (every message that may leave this module goes through here)."""
    return str(text).replace(token, "[token]") if token else str(text)


class Rejected(Exception):
    """The token was refused (401/403)."""


class RateLimited(Exception):
    """429: the plan's quota or rate limit."""


def http_fetch(ip, token, timeout=10):
    """GET the answer for one address. The token goes in an Authorization header, never in the URL, and no exception
    leaves here carrying the request."""
    req = urllib.request.Request(URL.format(ip=ip), headers={"Authorization": f"Bearer {token}", "Accept": "application/json",
                                                              "User-Agent": "pewpew-map"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read(65536))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise Rejected from None
        if e.code == 429:
            raise RateLimited from None
        if e.code == 404:
            return {"bogon": True}
        raise OSError(f"HTTP {e.code}") from None
    except (urllib.error.URLError, ValueError, TimeoutError, OSError) as e:
        raise OSError(type(e).__name__) from None


class IpinfoCache:
    """The cache file: answers by prefix, the request counters, and when requests may resume."""

    def __init__(self, path, clock=time.time):
        self.path, self.clock = path, clock
        if path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        self.lock = threading.Lock()

    def _tm(self):
        return time.gmtime(self.clock())

    def month(self):
        return time.strftime("%Y-%m", self._tm())

    def today(self):
        return time.strftime("%Y-%m-%d", self._tm())

    # ---- answers
    def get(self, ip, ttl=TTL):
        """The freshest covering answer {"neg", "rec", "raw", "fetched", "plen"}, longest prefix first, or None."""
        a = ipaddress.ip_address(ip)
        with self.lock:
            row = self.db.execute(
                "SELECT plen, fetched, neg, rec, raw FROM answers WHERE ver = ? AND first <= ? AND last >= ? AND fetched >= ? "
                "ORDER BY plen DESC LIMIT 1", (a.version, a.packed, a.packed, self.clock() - ttl)).fetchone()
        if not row:
            return None
        return {"plen": row[0], "fetched": row[1], "neg": bool(row[2]), "rec": json.loads(row[3]), "raw": json.loads(row[4])}

    def put(self, ip, js):
        rec = parse(js)
        net = stated_network(js, ip)
        raw = json.dumps(js, separators=(",", ":"))[:RAW_MAX] if isinstance(js, dict) else "{}"
        try:
            json.loads(raw)
        except ValueError:
            raw = "{}"   # a response past the cap would be cut mid-way: keep none rather than half
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO answers (ver, first, last, plen, fetched, neg, rec, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                            (net.version, net.network_address.packed, net.broadcast_address.packed, net.prefixlen, self.clock(),
                             0 if rec else 1, json.dumps(rec), raw))

    def count(self):
        with self.lock:
            return self.db.execute("SELECT COUNT(*) FROM answers").fetchone()[0]

    # ---- the budget
    def used(self, period):
        with self.lock:
            r = self.db.execute("SELECT n FROM used WHERE period = ?", (period,)).fetchone()
        return r[0] if r else 0

    def spend(self, limit, share=None):
        """Count one request if the month's budget allows it: "ok", "day" (today's share is spent: wait for tomorrow) or
        "month" (95% of the limit is spent). The share for today is what is left under the ceiling divided by the days
        left in the month, today included, rounded up. `share` (0..1) marks a background backfill request: it is held
        to that part of the month's ceiling and of today's pace, counted apart, and answers "bf-day" / "bf-month"
        when only its own part is used up, so live lookups keep the rest."""
        t = self._tm()
        ceiling = int(limit * SOFT)
        days_left = calendar.monthrange(t.tm_year, t.tm_mon)[1] - t.tm_mday + 1
        month, day = self.month(), self.today()
        with self.lock:
            used = (self.db.execute("SELECT n FROM used WHERE period = ?", (month,)).fetchone() or (0,))[0]
            today = (self.db.execute("SELECT n FROM used WHERE period = ?", (day,)).fetchone() or (0,))[0]
            if used >= ceiling:
                return "month"
            pace = math.ceil((ceiling - (used - today)) / days_left)
            if today >= pace:
                return "day"
            periods = [month, day]
            if share is not None:
                bf_month, bf_day = "bf-month:" + month, "bf-day:" + day
                m = (self.db.execute("SELECT n FROM used WHERE period = ?", (bf_month,)).fetchone() or (0,))[0]
                d = (self.db.execute("SELECT n FROM used WHERE period = ?", (bf_day,)).fetchone() or (0,))[0]
                if m >= int(ceiling * share):
                    return "bf-month"
                if d >= math.ceil(pace * share):
                    return "bf-day"
                periods += [bf_month, bf_day]
            for p in periods:
                self.db.execute("INSERT INTO used (period, n) VALUES (?, 1) ON CONFLICT(period) DO UPDATE SET n = n + 1", (p,))
            old = time.strftime("%Y-%m-%d", time.gmtime(self.clock() - 40 * 86400))   # day rows are only needed for pacing
            self.db.execute("DELETE FROM used WHERE length(period) = 10 AND period < ?", (old,))
            self.db.execute("DELETE FROM used WHERE period LIKE 'bf-day:%' AND substr(period, 8) < ?", (old,))
        return "ok"

    def next_month(self):
        t = self._tm()
        y, m = (t.tm_year + 1, 1) if t.tm_mon == 12 else (t.tm_year, t.tm_mon + 1)
        return calendar.timegm((y, m, 1, 0, 0, 0))

    def next_day(self):
        return (int(self.clock()) // 86400 + 1) * 86400

    # ---- when requests may resume (a 429 pauses until the next month)
    def paused_until(self):
        with self.lock:
            r = self.db.execute("SELECT v FROM meta WHERE k = 'paused_until'").fetchone()
        return float(r[0]) if r else 0.0

    def pause_until(self, ts):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO meta (k, v) VALUES ('paused_until', ?)", (str(ts),))


class IpinfoApi:
    def __init__(self, cache, token, fetch=http_fetch, monthly_limit=MONTHLY_LIMIT, ttl=TTL, workers=2, skip=None,
                 on_result=None, clock=time.time, log=None):
        self.cache, self._token, self.fetch, self.ttl = cache, token, fetch, ttl
        self.monthly_limit, self.workers, self.skip, self.on_result = max(1, monthly_limit), workers, skip or (lambda ip: False), on_result
        self.clock = clock
        self._log = log or (lambda m: print(m, file=sys.stderr, flush=True))
        self.q = collections.deque(maxlen=QUEUE_MAX)   # newest first; a full queue forgets its oldest
        self.pending = set()
        self.lock = threading.Lock()
        self.blocked_until, self.backoff = 0.0, BACKOFF_MIN
        self.disabled = ""            # why it stopped for good, e.g. the token was refused
        self.sent = self.hits = self.misses = 0
        self.step = None
        self.backfill = None          # ipbackfill.Backfill, for its counters in status()

    def __repr__(self):
        return "IpinfoApi(...)"      # nothing here may show the token

    def log(self, msg):
        self._log(scrub(msg, self._token))

    # ---- what Geo asks
    def cached(self, ip):
        """None when no fresh answer covers the address; else the covering answer {"neg", "rec", ...}."""
        return self.cache.get(ip, self.ttl)

    def answer(self, ip):
        """The fresh covering answer {"rec", "fetched", ...} (its rec is {} when the answer had no location), or None
        when there is none: the address is then queued."""
        ans = self.cached(ip)
        if ans is None:
            self.misses += 1
            self.request(ip)
            return None
        self.hits += 1
        return ans

    def fill(self, ip):
        """The location record for `ip` from the cache, or None."""
        ans = self.answer(ip)
        return (ans["rec"] or None) if ans else None

    def request(self, ip):
        if self.disabled or not eligible(ip) or self.skip(ip):
            return False
        with self.lock:
            if ip in self.pending:
                return False
            if len(self.q) == self.q.maxlen:
                self.pending.discard(self.q.pop()[0])
            self.q.appendleft((ip, 0))
            self.pending.add(ip)
        return True

    # ---- the workers
    def _paused(self):
        return max(self.blocked_until, self.cache.paused_until()) > self.clock()

    def work_one(self):
        """Ask for the newest queued address. True when it was dealt with (answered, given up on, or already cached);
        False when the queue was empty or it had to wait (backoff, pause, budget) and went back."""
        with self.lock:
            if not self.q:
                return False
            ip, tries = self.q.popleft()
        done = self._ask(ip, tries)
        with self.lock:
            if done is True:
                self.pending.discard(ip)
            else:
                self.q.append((ip, tries if done is False else done))   # the back: newer addresses go first
        return done is True

    def ask_backfill(self, ip, share):
        """One request for the backfill, held to `share` of the budget: True (done), False (wait: backoff or a pause),
        "bf-day" / "bf-month" (the backfill's own part of today / the month is used up) or a try count after a failure."""
        return self._ask(ip, 0, share)

    def _ask(self, ip, tries, share=None):
        """True: finished with this address. Otherwise it goes back in the queue: a number is its new try count."""
        if self.disabled:
            return True
        if self._paused():
            return False
        if self.cached(ip) is not None:
            return True
        verdict = self.cache.spend(self.monthly_limit, share)
        if verdict.startswith("bf-"):
            return verdict            # only the backfill's own part is used up: live lookups are not held
        if verdict != "ok":
            self.blocked_until = self.cache.next_month() if verdict == "month" else self.cache.next_day()
            self.log(f"ipinfo api: {'monthly budget (95% of ' + str(self.monthly_limit) + ')' if verdict == 'month' else 'budget for today'} "
                     f"spent, waiting until {'next month' if verdict == 'month' else 'tomorrow'}")
            return False
        self.sent += 1
        try:
            js = self.fetch(ip, self._token)
        except Rejected:
            self.disabled = "token refused"
            self.log("ipinfo api: the token was refused, turned off for this run")
            return True
        except RateLimited:
            self.cache.pause_until(self.cache.next_month())
            self.log("ipinfo api: 429 from IPinfo, no more requests until next month; working from the cache and the local databases")
            return False
        except Exception:   # a network error, or anything odd: never let its text (which may hold the request) out
            self.blocked_until = self.clock() + self.backoff
            self.backoff = min(self.backoff * 2, BACKOFF_MAX)
            return tries + 1 if tries + 1 < TRIES else True   # the third failure gives the address up
        self.backoff = BACKOFF_MIN
        self.cache.put(ip, js)   # "no location" too: that is an answer worth keeping
        self._progress()
        if self.on_result:
            self.on_result(ip)
        return True

    def _progress(self):
        """Log the counter each time another 5% of the monthly limit has gone."""
        step = self.cache.used(self.cache.month()) * 20 // self.monthly_limit
        if step != self.step:
            self.step = step
            self.log(self.summary())

    def run(self):
        while True:
            try:
                progressed = self.work_one()
            except Exception as e:   # a failure on one address must not stop the others
                self.log(f"ipinfo api: {type(e).__name__}")
                time.sleep(1)
                continue
            wait = max(self.blocked_until, self.cache.paused_until()) - self.clock()
            time.sleep(min(wait, 60) if wait > 0 else 0.2 if progressed else 2)   # spacing keeps burst limits happy

    def start(self):
        for i in range(self.workers):
            threading.Thread(target=self.run, daemon=True, name=f"ipinfo-{i}").start()

    # ---- what is shown
    def status(self):
        used, limit = self.cache.used(self.cache.month()), self.monthly_limit
        asked = self.hits + self.misses
        until = max(self.blocked_until, self.cache.paused_until())
        return {"month": self.cache.month(), "used": used, "limit": limit, "ceiling": int(limit * SOFT),
                "today": self.cache.used(self.cache.today()), "cached": self.cache.count(), "queued": len(self.q),
                "hit_rate": round(self.hits / asked, 3) if asked else None, "sent": self.sent,
                "paused_until": until if until > self.clock() else None, "off": self.disabled or None,
                "backfill": self.backfill.status() if self.backfill else None}

    def summary(self):
        s = self.status()
        rate = f", {s['hit_rate'] * 100:.0f}% of lookups from the cache" if s["hit_rate"] is not None else ""
        return f"ipinfo api: {s['used']:,} of {s['limit']:,} requests this month, {s['cached']:,} cached{rate}"

    def describe(self):
        return f"ipinfo api ({self.cache.count()} cached)"
