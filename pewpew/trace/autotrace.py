"""Background traceroutes: map as many paths as possible without flooding the network.

Every few seconds remote hosts without a recent trace are queued: hosts we can't place (country-level or no
GeoIP) first, then hosts whose GeoIP databases disagree, then the busiest.
Workers pop the queue and run one traceroute each, a few at a time with a pause between starts.
Addresses in the same /24 (IPv4) or /48 (IPv6) almost always share their path, so one trace per
prefix per refresh interval (an hour by default) stands for all of them. Hosts with traffic in the last few minutes are traced again more often
(`active_refresh`, 15 minutes by default, settable at run time), because their paths are the ones worth keeping fresh.
Results land in SQLite and feed /api/routes and the hop dots.
"""
import collections
import heapq
import ipaddress
import itertools
import threading
import time

from pewpath import geohint

from ..packets import netaddr

DAY = 86400
BUSY_BYTES = 1_000_000   # a host is busy when it moved this many bytes in the last `active_window` (10 min)
MAX_WORKERS = 32    # most traceroutes the background tracer runs at once


TIER = 10 ** 15     # outweighs any byte count: a host's need for a trace decides the order, traffic breaks ties
AMBIGUOUS_KM = 300  # GeoIP databases further apart than this don't agree


def need(geo):
    """2 for a host we can't place (country-level or nothing), 1 when its GeoIP databases disagree, else 0."""
    g = geo or {}
    if g.get("loc_src") in ("hostname", "hint", "cloud", "asn") and not geohint.is_coarse(g):
        return 0
    if geohint.is_coarse(g):
        return 2
    v = g.get("geo_votes") or []
    for i, a in enumerate(v):
        for b in v[i + 1:]:
            if geohint.distance_km(a["lat"], a["lon"], b["lat"], b["lon"]) > AMBIGUOUS_KM:
                return 1
    return 0


def prefix_of(ip, fine=False):
    """The block one trace stands for: a /24 (IPv6 /48), or just the address when `fine` (datacenter providers sell
    /28, /29 and even /32s, so neighbours in a /24 can belong to different customers on different paths)."""
    if fine:
        return ip
    a = ipaddress.ip_address(ip)
    return str(ipaddress.ip_network(f"{ip}/{24 if a.version == 4 else 48}", strict=False))


class AutoTracer:
    def __init__(self, lookups, workers=12, gap=1.5, refresh=3600, max_queue=5000, wait=120,
                 burst=600, burst_workers=4, burst_gap=0.5, fine_asns=(), active_refresh=900, active_window=600):
        """burst: for this many seconds after start, `burst_workers` extra workers run and starts are `burst_gap`
        apart, because at launch every host is new and nothing is mapped yet. 0 turns the burst off."""
        workers = max(1, min(int(workers), MAX_WORKERS))
        self.lookups, self.workers, self.gap, self.refresh = lookups, workers, gap, refresh
        self.burst, self.burst_workers, self.burst_gap, self.started = burst, burst_workers if burst else 0, burst_gap, time.time()
        self.max_queue, self.wait = max_queue, wait
        self.active_refresh, self.active_window = active_refresh, active_window   # seconds; 0 = never trace a busy path early
        self.active_ips = set()   # remote hosts with traffic in the last `active_window` seconds, as of the last sweep
        self.busy_ips = set()     # of those, the ones that moved BUSY_BYTES or more in a window: they get `active_refresh`
        self.mark = {}            # ip -> (when, bytes then, bytes moved in the window before): the window's running count
        self.fine_asns, self.asn_of = frozenset(fine_asns), {}   # ASNs traced address by address; ip -> origin ASN seen
        self.heap, self.queued, self.seq = [], set(), itertools.count()
        self.prefix_done = {}               # prefix -> when we last traced into it
        self.lock = threading.Lock()
        self.wake = threading.Condition(self.lock)
        self.last_start = 0.0
        self.done = self.skipped = 0
        self.active = {}                    # ip -> when its trace started
        self.recent = collections.deque(maxlen=8)   # (ip, finished at) of the last traces

    def refresh_for(self, ip):
        """How old a trace may get before this host is traced again: `active_refresh` for a busy host (BUSY_BYTES
        in the last window), `refresh` for the rest, and no sooner than a day when the last trace came back with
        no hops at all (the host drops probes). Only a host with traffic is traced again at all (see `sweep`)."""
        if self.lookups.last_trace_empty(ip):
            return max(self.refresh, DAY)
        if self.active_refresh and ip in self.busy_ips:
            return min(self.active_refresh, self.refresh)
        return self.refresh

    def set_refresh(self, minutes):
        """Trace every host again once its saved trace is this many minutes old (at least 5). Returns the value in effect."""
        self.refresh = max(5, min(int(minutes), 7 * 24 * 60)) * 60
        return self.refresh // 60

    def set_active_refresh(self, minutes):
        """Re-trace active paths every `minutes` (0 = off). Returns the value in effect."""
        self.active_refresh = max(0, min(int(minutes), 24 * 60)) * 60
        return self.active_refresh // 60

    def key_of(self, ip):
        return prefix_of(ip, self.asn_of.get(ip) in self.fine_asns)

    def bursting(self):
        return time.time() - self.started < self.burst

    # ---- feeding the queue
    def candidates(self, state):
        """(priority, ip) for remote, globally routed hosts, best first: unplaced, then ambiguous, then busiest."""
        with state.lock:
            hosts = [(h.bytes_in + h.bytes_out, ip, h.geo) for ip, h in state.hosts.items() if h.kind == "remote"]
            now = time.time()
            cutoff = now - self.active_window
            self.active_ips = {ip for ip, h in state.hosts.items() if h.kind == "remote" and getattr(h, "last", 0) >= cutoff}
            self.busy_ips = self._busy(state, now)
            for ip, h in state.hosts.items():
                if h.kind == "remote" and (getattr(h, "asn", None) or {}).get("asn") is not None:
                    self.asn_of[ip] = h.asn["asn"]
        out = []
        for b, ip, geo in hosts:
            try:
                if netaddr.is_public(ipaddress.ip_address(ip)):
                    out.append((b + TIER * need(geo), ip))
            except ValueError:
                continue
        return sorted(out, reverse=True)

    def _busy(self, state, now):
        """Active hosts that moved BUSY_BYTES within a window: the bytes since the window opened, or in the one before.
        Called with state.lock held. Hosts that went quiet are forgotten, so the table stays bounded."""
        busy = set()
        for ip in [ip for ip in self.mark if ip not in self.active_ips]:
            del self.mark[ip]
        for ip in self.active_ips:
            h = state.hosts[ip]
            total = h.bytes_in + h.bytes_out
            t0, b0, before = self.mark.get(ip, (now, total, 0))
            if now - t0 >= self.active_window:
                before, t0, b0 = total - b0, now, total
            self.mark[ip] = (t0, b0, before)
            if max(total - b0, before) >= BUSY_BYTES:
                busy.add(ip)
        return busy

    def enqueue(self, ip, weight=0):
        """Queue ip unless it (or its prefix) was traced recently. Returns True if queued."""
        now = time.time()
        pfx = self.key_of(ip)
        with self.lock:
            if ip in self.queued or now - self.prefix_done.get(pfx, 0) < self.refresh_for(ip):
                return False
            if len(self.heap) >= self.max_queue:
                return False
            self.queued.add(ip)
            heapq.heappush(self.heap, (-weight, next(self.seq), ip))
            self.wake.notify()
        return True

    def sweep(self, state, limit=None):
        limit = limit or (600 if self.bursting() else 200)
        n = 0
        for b, ip in self.candidates(state)[:limit]:
            if self.lookups.traced_recently(ip, self.refresh_for(ip)):
                with self.lock:
                    self.prefix_done.setdefault(self.key_of(ip), time.time())
                continue
            if ip not in self.active_ips and self.lookups.traced_recently(ip, float("inf")):
                continue                    # an idle host with a saved route waits until it shows traffic again
            n += self.enqueue(ip, b)
        return n

    # ---- running traces
    def next_ip(self, timeout=None):
        with self.lock:
            while not self.heap:
                if not self.wake.wait(timeout):
                    return None
            _w, _s, ip = heapq.heappop(self.heap)
            self.queued.discard(ip)
            pfx = self.key_of(ip)
            if time.time() - self.prefix_done.get(pfx, 0) < self.refresh_for(ip):
                self.skipped += 1           # a neighbour in the same prefix got traced while this one waited
                return ""
            self.prefix_done[pfx] = time.time()
            gap = min(self.gap, self.burst_gap) if self.bursting() else self.gap
            pause = self.last_start + gap - time.time()
            self.last_start = max(time.time(), self.last_start + gap)
        if pause > 0:
            time.sleep(pause)
        return ip

    def run_one(self, ip):
        if self.lookups.traced_recently(ip, self.refresh_for(ip)):
            self.skipped += 1
            return
        r = self.lookups.start_trace(ip)
        if r.get("error"):
            return
        with self.lock:
            self.active[ip] = time.time()
        try:
            deadline = time.time() + self.wait
            while time.time() < deadline:
                with self.lookups.lock:
                    if ip not in self.lookups.running:
                        break
                time.sleep(0.5)
        finally:
            with self.lock:
                self.active.pop(ip, None)
                self.recent.append((ip, time.time()))
                self.done += 1

    def worker(self, n=0):
        while True:
            if n >= self.workers and not self.bursting():   # an extra burst worker: idle once the burst is over
                time.sleep(5)
                continue
            ip = self.next_ip(timeout=5)
            if ip:
                try:
                    self.run_one(ip)
                except Exception:
                    pass

    def status(self):
        with self.lock:
            return {"workers": self.workers, "burst": self.bursting(), "active_refresh_min": self.active_refresh // 60,
                    "refresh_min": self.refresh // 60, "busy_bytes": BUSY_BYTES,
                    "queued": len(self.heap), "done": self.done, "skipped": self.skipped,
                    "prefixes": len(self.prefix_done),
                    "active": [[ip, round(time.time() - t0)] for ip, t0 in self.active.items()],
                    # [ip, bytes seen, need] busiest first; the heap key is bytes plus TIER * need (see candidates), so split it
                    "next": [[ip, -w % TIER, -w // TIER] for w, _s, ip in heapq.nsmallest(8, self.heap)],
                    "recent": [[ip, round(time.time() - t)] for ip, t in reversed(self.recent)]}

    def start(self, state, sweep_every=10):
        for i in range(self.workers + self.burst_workers):
            threading.Thread(target=self.worker, args=(i,), daemon=True, name=f"autotrace-{i}").start()

        def feeder():
            while True:
                try:
                    self.sweep(state)
                    with self.lock:   # forget old prefixes so the table stays bounded
                        cutoff = time.time() - self.refresh
                        for p in [p for p, t in self.prefix_done.items() if t < cutoff]:
                            del self.prefix_done[p]
                except Exception:
                    pass
                time.sleep(3 if self.bursting() else sweep_every)
        threading.Thread(target=feeder, daemon=True, name="autotrace-feed").start()
