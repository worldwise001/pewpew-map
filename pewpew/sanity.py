"""Sanity check over the saved traceroutes.

Older runs leave rows that are useless or odd: hosts that drop every probe, paths placed by an older pewpath,
traces of private or malformed addresses. `Sanity.run_once` goes over the `traces` table and

- marks every host whose newest trace got no answer at all with the note `no response`, and deletes that
  host's older no-response rows (they say nothing the newest one doesn't);
- places each other trace again with today's pewpath and marks the ones that come out impossible: `unplaced`
  (nothing on the path has a place), `at 0,0`, `at placeholder`, `backtrack` (the path flies far out and
  back); the stored hops are never rewritten, because /api/routes already places them afresh when it reads them;
- deletes traces whose destination is not a global address, rows with unreadable hops, and rows past the keep
  limit.

Only derived rows and rows that can never be drawn are deleted; a dry run counts and changes nothing. The log gets
counts only. It runs once shortly after start, in its own thread, then every day.
"""
import ipaddress
import json
import sys
import threading
import time

import pewpath
from pewpath import geohint

from . import tcptrace

DAY = 86400
KEEP = 30 * DAY                     # traces older than this go (store.TRACE_KEEP is the same floor)
PLACEHOLDER = (-128.0, -52.0)       # where the map parks a host it cannot place (js/modes.js UNLOCATED)
DETOUR_KM = 2500                    # a path that goes this far out and nearly back is a placement mistake
NOTES = ("no response", "unplaced", "at 0,0", "at placeholder", "backtrack")


def responded(hops):
    """True when some hop answered with an address."""
    return any(isinstance(h, dict) and h.get("ip") for h in hops)


def global_ip(ip):
    try:
        return ipaddress.ip_address(ip).is_global
    except ValueError:
        return False


def _near(p, q, deg=0.5):
    return abs(p[0] - q[0]) < deg and abs(p[1] - q[1]) < deg


def judge(hops, hints=None):
    """The problem with a saved path once placed again, or "" when it looks fine. `hops` is not changed."""
    try:
        path = (pewpath.place_path(hops, hints=hints) or {}).get("path")
    except Exception:
        return "unplaced"
    pts = (path or {}).get("path") or []
    if not pts:
        return "unplaced"
    if any(_near(p, (0, 0), 0.01) for p in pts):
        return "at 0,0"
    if any(_near(p, PLACEHOLDER, 0.01) for p in pts):
        return "at placeholder"
    for a, b, c in zip(pts, pts[1:], pts[2:], strict=False):
        out = geohint.distance_km(a[1], a[0], b[1], b[0])
        if out > DETOUR_KM and geohint.distance_km(a[1], a[0], c[1], c[0]) < out / 4:
            return "backtrack"
    return ""


class Sanity:
    def __init__(self, store, hints=None, keep=KEEP, dry_run=False, log=None, clock=time.time):
        self.store, self.hints, self.keep, self.dry_run = store, hints, keep, dry_run
        self.log = log or (lambda m: print(m, file=sys.stderr, flush=True))
        self.clock = clock
        self.last = None            # counts of the latest pass
        self.at = None
        self.running = False

    def scan(self):
        """Go over every trace: {"rows", "delete": {id: why}, "notes": {id: note}, "empty_ips", counters}."""
        rows = self.store.trace_rows()
        c = {"rows": len(rows), "hosts": len({r[1] for r in rows}),
             "no_response": 0, "no_response_pruned": 0, "unplaced": 0, "impossible": 0,
             "not_global": 0, "unreadable": 0, "expired": 0, "unreached": 0}
        delete, notes, newest_empty = {}, {}, {}
        now = self.clock()
        for tid, ip, started, status, raw in rows:     # newest first
            if started < now - self.keep:
                delete[tid] = "expired"
                c["expired"] += 1
                continue
            if not global_ip(ip):
                delete[tid] = "not_global"
                c["not_global"] += 1
                continue
            try:
                hops = json.loads(raw)
                if not isinstance(hops, list) or not all(isinstance(h, dict) for h in hops):
                    raise ValueError("hops")
                hops = tcptrace.upto(hops, ip)
            except ValueError:
                delete[tid] = "unreadable"
                c["unreadable"] += 1
                continue
            if status != "done":
                continue
            if not responded(hops):
                if ip in newest_empty:
                    delete[tid] = "no_response_pruned"
                    c["no_response_pruned"] += 1
                else:
                    newest_empty[ip] = tid
                    notes[tid] = "no response"
                    c["no_response"] += 1
                continue
            newest_empty.setdefault(ip, None)   # a newer answered trace: older empty ones are history
            if not any(h.get("ip") == ip for h in hops):
                c["unreached"] += 1
            bad = judge(hops, self.hints)
            if bad:
                notes[tid] = bad
                c["unplaced" if bad == "unplaced" else "impossible"] += 1
        return {"counts": c, "delete": delete, "notes": notes}

    def run_once(self):
        """One pass. Returns the counts; applies them unless this is a dry run."""
        self.running = True
        try:
            r = self.scan()
            c = r["counts"]
            c["deleted"] = len(r["delete"])
            c["marked"] = len(r["notes"])
            if not self.dry_run:
                self.store.apply_sanity(r["delete"], r["notes"])
            c["dry_run"] = self.dry_run
            self.last, self.at = c, self.clock()
            self.log(self.summary(c))
            return c
        finally:
            self.running = False

    @staticmethod
    def summary(c):
        return ("sanity:  {rows} saved traces of {hosts} hosts; {no_response} no response (+{no_response_pruned} older pruned), "
                "{unplaced} unplaced, {impossible} impossible, {not_global} non-global, {unreadable} unreadable, "
                "{expired} expired{dry}").format(dry=" (dry run: nothing changed)" if c.get("dry_run") else "", **c)

    def status(self):
        return {"at": self.at, "running": self.running, "counts": self.last, "dry_run": self.dry_run}

    def run(self, first=30, every=DAY):
        """Forever: one pass `first` seconds after start (the live feed and the trace workers come first), then every `every`."""
        time.sleep(first)
        while True:
            try:
                self.run_once()
            except Exception as e:
                self.log(f"sanity:  pass failed: {type(e).__name__}")
            time.sleep(every)

    def start(self, first=30, every=DAY):
        threading.Thread(target=self.run, args=(first, every), daemon=True, name="sanity").start()
