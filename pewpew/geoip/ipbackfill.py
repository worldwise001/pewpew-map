"""Backfill: location data from IPinfo for every public address the server has already seen.

New hosts and hops are looked up as they are met (ipinfo.IpinfoApi). Older addresses would only improve when
something happened to meet them again, so this sweeps what is already saved: the traffic history, the host list, the
hops and destinations of saved traceroutes, connection names and the lookup caches. Every public address without a
fresh answer (one covering cached prefix counts as an answer) is asked for, in this order: seen within the history
window with the most traffic; hops and destinations of routes with traffic now or lots of it; places that say little
(no city, country-sized, sources disagree); then the rest, most recently seen first. An address last seen before the
keep limit is dropped. It is one slow worker held to a share of the month's budget (--ipinfo-backfill-share) and of
each day's pace, so live lookups keep the rest, and it waits whenever the API is backing off or paused. Answers go
back into the saved routes' hop locations in small batches, so the map and the chooser pick up better positions
without a flood of changes.

Only counts are logged, never addresses.
"""
import collections
import json
import sys
import threading
import time

from ..trace.autotrace import BUSY_BYTES
from . import ipinfo
from .geo import AGREE_KM, vote_spread_km

SHARE = 0.30
TRIES = 3
SWEEP_EVERY = 3600
FIRST = 90                # seconds after start before the first sweep
GAP = 1.0                 # seconds between requests
FLUSH_EVERY = 60
FLUSH_MAX = 200           # saved traces rewritten per flush
AFFECTED_MAX = 20000
TRACE_KEEP = 30 * 86400   # an address last seen longer ago than this is not asked about
WINDOW = 7 * 86400        # the history window: traffic seen within it ranks first


def hop_gap(geo):
    """True when a location says little: no place, no city, a country-sized radius, or sources that disagree."""
    if not geo or geo.get("lat") is None or not geo.get("city"):
        return True
    r = geo.get("radius")
    if isinstance(r, (int, float)) and r >= 500:
        return True
    votes = [v for v in geo.get("geo_votes") or [] if v.get("lat") is not None]
    return vote_spread_km(votes) > AGREE_KM


class Backfill:
    def __init__(self, store, api, geo, usage=None, share=SHARE, clock=time.time, log=None, sweep_every=SWEEP_EVERY,
                 first=FIRST, gap=GAP, flush_every=FLUSH_EVERY, flush_max=FLUSH_MAX, window=WINDOW, keep=TRACE_KEEP):
        """usage: callable -> {ip: (active now, bytes)} for the hosts seen on the wire (None: no traffic information)."""
        self.store, self.api, self.geo, self.usage = store, api, geo, usage or (lambda: {})
        self.window, self.keep = window, keep
        self.share, self.clock = max(0.0, min(float(share), 1.0)), clock
        self._log = log or (lambda m: print(m, file=sys.stderr, flush=True))
        self.sweep_every, self.first, self.gap, self.flush_every, self.flush_max = sweep_every, first, gap, flush_every, flush_max
        self.todo = collections.deque()
        self.fails = {}
        self.affected = set()
        self.lock = threading.Lock()
        self.total = self.covered = self.done = self.skipped = 0
        self.state = "idle"
        self.next_sweep = self.next_flush = 0.0
        api.backfill = self

    def log(self, msg):
        self._log(ipinfo.scrub(msg, getattr(self.api, "_token", "")))

    # ---- what needs asking
    def plan(self):
        """(counts, addresses to ask for in priority order): every public address the server has seen, from the traffic
        history, the host list, saved traceroutes (hops and destinations), connection names and the lookup caches.
        Order: (0) seen within the history window, most traffic first; (1) hops and destinations of routes with traffic
        now or lots of it; (2) places that say little (no city, country-sized, sources disagree); (3) the rest, the
        most recently seen first. An address last seen before the keep limit is dropped."""
        now = self.clock()
        usage, info, total = self.usage(), {}, set()
        horizon = now - self.keep

        def see(ip, last=None, nbytes=0, dest=None, geo=None, hop=False):
            if not ipinfo.eligible(ip) or self.api.skip(ip) or (last is not None and last < horizon):
                return
            total.add(ip)
            e = info.setdefault(ip, {"last": 0, "bytes": 0, "gap": True, "route": 0, "hist": False})
            e["last"] = max(e["last"], last or 0)
            if nbytes:
                e["hist"] = True
                e["bytes"] = max(e["bytes"], nbytes)
            if geo is not None or hop:
                e["gap"] = e["gap"] and hop_gap(geo)
            active, db = usage.get(dest or ip, (False, 0))
            if dest is not None and (active or db >= BUSY_BYTES):
                e["route"] = max(e["route"], db)
            if ip in usage and (usage[ip][0] or usage[ip][1] >= BUSY_BYTES):
                e["bytes"] = max(e["bytes"], usage[ip][1])
                e["hist"] = True
                e["last"] = max(e["last"], now)

        for ip, (bucket, nbytes) in self.store.hit_addresses().items():
            see(ip, bucket, nbytes)
        for ip, meta, updated in self.store.all_meta():
            see(ip, updated, geo=(meta or {}).get("geo") or {})
        for ip, last in self.store.pair_addresses():
            see(ip, last)
        for key, fetched in self.store.cache_addresses():
            see(key, fetched)
        seen = set()
        for _id, dest, started, status, raw in self.store.trace_rows():   # newest first: one route per destination
            if dest in seen or status != "done" or started < horizon:
                continue
            seen.add(dest)
            try:
                hops = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(hops, list):
                continue
            see(dest, started, dest=dest)
            for h in hops:
                if isinstance(h, dict) and h.get("ip"):
                    see(h["ip"], started, dest=dest, geo=h.get("geo"), hop=True)
        recent = now - self.window
        keys = {}
        for ip in total:
            e = info[ip]
            if e["hist"] and e["last"] >= recent:
                tier, score = 0, e["bytes"]
            elif e["route"]:
                tier, score = 1, e["route"]
            elif e["gap"]:
                tier, score = 2, 0
            else:
                tier, score = 3, 0
            keys[ip] = (tier, -score, -e["last"], ip)
        covered = sum(1 for ip in total if self.api.cached(ip) is not None)
        ask = sorted((ip for ip in total if self.api.cached(ip) is None), key=keys.get)
        return {"total": len(total), "covered": covered, "ask": len(ask)}, ask

    def sweep(self):
        counts, ask = self.plan()
        with self.lock:
            self.todo = collections.deque(ask)
            self.fails.clear()
            self.total, self.covered = counts["total"], counts["covered"]
        self.log(f"backfill: {counts['total']} addresses in saved traces, {counts['covered']} covered by cache, {counts['ask']} to ask for")
        return counts

    # ---- asking
    def step(self):
        """Deal with the next address: "asked", "skipped", "failed", "idle" (nothing to do), "wait" (the API is backing off
        or paused), "bf-day" or "bf-month" (the backfill's own share is used up)."""
        with self.lock:
            ip = self.todo[0] if self.todo else None
        if ip is None:
            return "idle"
        if self.api.cached(ip) is not None:      # answered meanwhile, by a live lookup or a covering prefix
            return self._finish(ip, "skipped")
        r = self.api.ask_backfill(ip, self.share)
        if r is True:
            return self._finish(ip, "asked" if self.api.cached(ip) is not None else "skipped")
        if r is False:
            return "wait"
        if isinstance(r, str):
            return r
        self.fails[ip] = self.fails.get(ip, 0) + 1
        return self._finish(ip, "skipped") if self.fails[ip] >= TRIES else "failed"

    def _finish(self, ip, how):
        with self.lock:
            if self.todo and self.todo[0] == ip:
                self.todo.popleft()
            if how == "asked":
                self.done += 1
            else:
                self.skipped += 1
            left = len(self.todo)
        if left == 0:
            self.log(f"backfill: finished, {self.done} asked, {self.skipped} skipped so far")
        return how

    # ---- putting answers into the saved routes
    def note(self, ip):
        """An answer for `ip` landed (live or backfill): its saved routes get the new location at the next flush."""
        with self.lock:
            if len(self.affected) < AFFECTED_MAX:
                self.affected.add(ip)

    def flush(self):
        """Give saved traces the location now known for the addresses whose answers landed: only hops with such an
        address are touched, at most `flush_max` traces a time, the rest at the next flush. Returns traces rewritten."""
        with self.lock:
            ips = set(self.affected)
        if not ips:
            return 0
        updates, complete, fresh = [], True, {}
        for tid, _dest, _started, _status, raw in self.store.trace_rows():
            if len(updates) >= self.flush_max:
                complete = False
                break
            try:
                hops = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(hops, list):
                continue
            changed = False
            for h in hops:
                if isinstance(h, dict) and h.get("ip") in ips:
                    new = fresh.get(h["ip"])
                    if new is None:
                        self.geo.forget(h["ip"])
                        new = fresh[h["ip"]] = json.loads(json.dumps(self.geo.lookup(h["ip"])))
                    if h.get("geo") != new:      # a trace already carrying it is passed over, so each flush moves on
                        h["geo"] = new
                        changed = True
            if changed:
                updates.append((tid, hops))
        handled = ips if complete else set()     # only a pass over every saved trace settles an address
        if updates:
            self.store.update_trace_hops(updates)
        with self.lock:
            self.affected -= handled
        return len(updates)

    # ---- the thread
    def run(self):
        self.next_sweep = self.clock() + self.first
        self.next_flush = self.clock() + self.flush_every
        while True:
            try:
                now = self.clock()
                if now >= self.next_sweep:
                    self.next_sweep = now + self.sweep_every
                    self.sweep()
                if now >= self.next_flush:
                    self.next_flush = now + self.flush_every
                    self.flush()
                how = self.step()
            except Exception as e:   # one bad row must not end the backfill
                self.log(f"backfill: {type(e).__name__}")
                time.sleep(5)
                continue
            self.state = {"asked": "running", "failed": "running", "skipped": "running", "idle": "idle", "wait": "waiting",
                          "bf-day": "waiting for tomorrow", "bf-month": "waiting for next month"}.get(how, "idle")
            if how in ("asked", "failed", "skipped"):
                time.sleep(self.gap)
            elif how == "bf-day":
                time.sleep(min(max(self.api.cache.next_day() - self.clock(), 1), 600))
            elif how == "bf-month":
                time.sleep(min(max(self.api.cache.next_month() - self.clock(), 1), 3600))
            elif how == "wait":
                wait = max(self.api.blocked_until, self.api.cache.paused_until()) - self.clock()
                time.sleep(min(max(wait, 1), 300))
            else:
                time.sleep(min(max(min(self.next_sweep, self.next_flush) - self.clock(), 1), 60))

    def start(self):
        threading.Thread(target=self.run, daemon=True, name="ipinfo-backfill").start()

    def status(self):
        month = self.api.cache.month()
        with self.lock:
            return {"state": self.state, "todo": len(self.todo), "done": self.done, "skipped": self.skipped,
                    "total": self.total, "covered": self.covered, "share": self.share,
                    "used_month": self.api.cache.used("bf-month:" + month), "to_refresh": len(self.affected)}
