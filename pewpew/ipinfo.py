"""IPinfo API as a last resort for addresses no local database places at city level.

Off unless a token is in the environment AND --ipinfo is given (see server.py). The token is only ever read from the
environment, sent in a request header, and never logged, cached or written down. Only the public IP address of a host
is sent: no hostnames, no MACs, no LAN addresses, nothing about the traffic. Answers (and "no answer") are cached per
address in SQLite for 30 days, a hard daily cap bounds the spend, a couple of worker threads do the asking, and a
429 or a network error backs everything off. Geo asks `fill(ip)` while placing a host: a cached answer comes back at
once, an unknown one is queued and `on_result(ip)` fires when it lands so the host can be placed again.
"""
import ipaddress
import json
import queue
import sys
import threading
import time
import urllib.error
import urllib.request

from .geo import ipinfo_city

URL = "https://ipinfo.io/{ip}/json"
KIND = "ipinfo"          # cache table kind
BUDGET = "ipinfo_budget"  # cache table kind for the per-day request counter (a date and a number: nothing else)
TTL = 30 * 86400
DAILY_CAP = 2000
BACKOFF_MIN, BACKOFF_MAX = 60, 3600
QUEUE_MAX = 2000
TRIES = 3


def eligible(ip):
    """Public unicast addresses only: not private, loopback, link-local, multicast, reserved or CGNAT."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return a.is_global and not a.is_multicast


def parse(js):
    """An IPinfo answer as a MaxMind-shaped record ({} when it has no location). Handles the flat shape
    (`loc` "lat,lng", `country`, `city`) and the nested `geo` object of the Core/Plus tiers (latitude, longitude,
    country_code, radius). Bogon answers have no location."""
    if not isinstance(js, dict) or js.get("bogon"):
        return {}
    flat = {"city": js.get("city"), "country": js.get("country")}
    if isinstance(js.get("geo"), dict):
        flat.update(js["geo"])
    if "latitude" not in flat and "lat" not in flat:
        try:
            lat, lon = str(js.get("loc", "")).split(",")
            flat.update(latitude=lat, longitude=lon)
        except ValueError:
            pass
    return ipinfo_city(flat) if "latitude" in flat or "lat" in flat else {}


class Rejected(Exception):
    """The token was refused (401/403)."""


class RateLimited(Exception):
    pass


def http_fetch(ip, token, timeout=10):
    """GET the answer for one address. The token goes in an Authorization header, never in the URL."""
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
    except (urllib.error.URLError, ValueError, TimeoutError) as e:
        raise OSError(type(e).__name__) from None   # never carry the request (and with it the header) in a message


class IpinfoApi:
    def __init__(self, store, token, fetch=http_fetch, daily_cap=DAILY_CAP, workers=2, skip=None, on_result=None,
                 clock=time.time, log=None):
        self.store, self._token, self.fetch = store, token, fetch
        self.daily_cap, self.workers, self.skip, self.on_result = daily_cap, workers, skip or (lambda ip: False), on_result
        self.clock = clock
        self.log = log or (lambda m: print(m, file=sys.stderr, flush=True))
        self.q = queue.Queue(QUEUE_MAX)
        self.pending = set()
        self.lock = threading.Lock()
        self.blocked_until, self.backoff = 0.0, BACKOFF_MIN
        self.disabled = ""            # why it stopped for good, e.g. the token was refused
        self.sent = self.hits = 0     # requests this run, answers served from the cache
        self.cap_logged = None

    def __repr__(self):
        return "IpinfoApi(...)"      # nothing here may show the token

    # ---- the cache
    def cached(self, ip):
        """None when the address was never asked about (or the answer is stale), {} for a cached "no location",
        else the MaxMind-shaped record."""
        rec = self.store.get(KIND, ip, TTL)
        if rec is None:
            return None
        rec.pop("_fetched", None)
        return rec

    def cached_count(self):
        return self.store.count(KIND)

    def fill(self, ip):
        """What Geo calls for a host no local database places: the cached record, or None while it is asked for."""
        rec = self.cached(ip)
        if rec is not None:
            self.hits += 1
            return rec or None
        self.request(ip)
        return None

    def request(self, ip):
        if self.disabled or not eligible(ip) or self.skip(ip):
            return False
        with self.lock:
            if ip in self.pending:
                return False
            try:
                self.q.put_nowait((ip, 0))
            except queue.Full:
                return False
            self.pending.add(ip)
        return True

    # ---- the daily cap
    def _day(self):
        return time.strftime("%Y-%m-%d", time.gmtime(self.clock()))

    def used_today(self):
        rec = self.store.get(BUDGET, self._day(), 2 * 86400)
        return int(rec["n"]) if rec else 0

    def _spend(self):
        """Count one request against today's cap; False when the cap is reached."""
        with self.lock:
            n = self.used_today()
            if n >= self.daily_cap:
                if self.cap_logged != self._day():
                    self.cap_logged = self._day()
                    self.log(f"ipinfo api: daily cap of {self.daily_cap} requests reached, waiting for tomorrow")
                return False
            self.store.put(BUDGET, self._day(), {"n": n + 1})
            return True

    # ---- the workers
    def work_one(self, timeout=None):
        """Take one queued address and ask. True when it was dealt with (answered, failed for good, or dropped); False
        when the queue was empty or the address had to wait (blocked, rate limited, over the cap) and went back."""
        try:
            ip, tries = self.q.get(timeout=timeout) if timeout else self.q.get_nowait()
        except queue.Empty:
            return False
        done = self._ask(ip, tries)
        if done is not True:
            tries = done or tries     # a retry count when the request failed, else False: just wait
        with self.lock:
            if done is True:
                self.pending.discard(ip)
            else:
                try:
                    self.q.put_nowait((ip, tries))
                except queue.Full:
                    self.pending.discard(ip)
        return done is True

    def _ask(self, ip, tries):
        """True: finished with this address. Otherwise it goes back in the queue: a number is its new try count."""
        if self.disabled:
            return True
        if self.blocked_until > self.clock():
            return False
        if self.cached(ip) is not None:
            return True
        if not self._spend():
            self.blocked_until = self.clock() + 600
            return False
        self.sent += 1
        try:
            js = self.fetch(ip, self._token)
        except Rejected:
            self.disabled = "token refused"
            self.log("ipinfo api: the token was refused, turned off for this run")
            return True
        except RateLimited:
            self.blocked_until = self.clock() + self.backoff
            self.log(f"ipinfo api: rate limited, backing off {self.backoff} s")
            self.backoff = min(self.backoff * 2, BACKOFF_MAX)
            return False
        except OSError:
            self.blocked_until = self.clock() + self.backoff
            self.backoff = min(self.backoff * 2, BACKOFF_MAX)
            return tries + 1 if tries + 1 < TRIES else True   # the third failure gives the address up
        self.backoff = BACKOFF_MIN
        self.store.put(KIND, ip, parse(js))   # {} too: "no location" is an answer worth keeping
        if self.on_result:
            self.on_result(ip)
        return True

    def run(self):
        while True:
            try:
                progressed = self.work_one(timeout=5)
            except Exception as e:   # a failure on one address must not stop the others
                self.log(f"ipinfo api: {type(e).__name__}")
                time.sleep(1)
                continue
            wait = self.blocked_until - self.clock()
            time.sleep(min(wait, 60) if wait > 0 else 0.2 if progressed else 0)   # spacing keeps burst limits happy

    def start(self):
        for i in range(self.workers):
            threading.Thread(target=self.run, daemon=True, name=f"ipinfo-{i}").start()

    def describe(self):
        return f"ipinfo api ({self.cached_count()} cached)"
