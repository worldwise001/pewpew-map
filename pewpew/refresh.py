"""One background scheduler that keeps slow-changing reference data fresh.

A source is (name, fetch, build, ttl): `fetch()` returns a JSON-able raw payload from the network, `build(raw)`
turns it into the object the rest of pewpew uses. The scheduler:

  - stores the RAW payload plus its fetched-at time in SQLite (`cache` table, kind "source", key "<name>:v<version>"),
    and rebuilds the object from it at startup and after each refresh. A pewpath upgrade can therefore reinterpret old
    data without refetching; bump `version` only when the raw shape itself changes;
  - refreshes a source when its stored copy is older than its ttl (DEFAULT_TTL, 7 days, unless the source sets
    one), one source at a time (no bursts), after a random
    start-up delay so restarts do not all hit the network together;
  - backs off exponentially after a failure (base 5 min, doubling to 6 h, with jitter), never a tight retry loop, and
    keeps serving the previous (stale) object while a refresh is pending or failing: a failure never drops data;
  - keeps no raw payload in memory after building, and refuses payloads over MAX_BYTES.

Sources are never refreshed with --offline or --demo (the server just does not start the thread), and tests drive
`tick()` with a fake clock and fake sources. See docs/development.md for how to add one.
"""
import json
import random
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

KIND = "source"
DEFAULT_TTL = 7 * 86400  # a stored copy older than this is stale and due, including at startup
MAX_BYTES = 64 * 1024 * 1024
BACKOFF_BASE = 300
BACKOFF_MAX = 6 * 3600
START_JITTER = 120
MIN_GAP = 2.0  # seconds between two fetches
IDLE_MAX = 3600  # re-check the schedule at least this often


@dataclass(frozen=True)
class Source:
    name: str
    fetch: Callable[[], Any]
    build: Callable[[Any], Any]
    ttl: float = DEFAULT_TTL
    version: int = 1
    note: str = ""  # what leaves the machine, for docs and /api/info


class Refresher:
    def __init__(self, store, sources, clock=time.time, rng=None, sleep=None, offline=False):
        self.store, self.sources, self.clock, self.offline = store, {s.name: s for s in sources}, clock, offline
        self.rng = rng or random.Random()
        self._sleep = sleep or threading.Event().wait
        self.lock = threading.Lock()
        self.built = {}
        self.state = {n: {"fetched": None, "error": None, "fails": 0, "next": None, "loaded": False} for n in self.sources}
        self._started = False

    def _key(self, s):
        return f"{s.name}:v{s.version}"

    def _read(self, s):
        row = self.store.get(KIND, self._key(s), float("inf")) if self.store else None
        return (row["raw"], row["_fetched"]) if row and "raw" in row else (None, None)

    def _install(self, s, raw, fetched):
        obj = s.build(raw)
        with self.lock:
            self.built[s.name] = obj
            self.state[s.name].update(fetched=fetched, loaded=True)

    def load_cached(self):
        """Rebuild every source from its stored raw payload (any age). A build failure is reported, not fatal."""
        now = self.clock()
        for s in self.sources.values():
            st = self.state[s.name]
            raw, fetched = self._read(s)
            if raw is None:
                continue
            try:
                self._install(s, raw, fetched)
            except Exception as e:  # e.g. an upgraded pewpath that no longer accepts old rows
                st["error"] = f"cached copy could not be rebuilt: {e}"
                st["fetched"] = None  # treat as absent so it is refetched
            del raw
        self._schedule(now)

    def _schedule(self, now):
        for s in self.sources.values():
            st = self.state[s.name]
            jitter = now + self.rng.uniform(0, START_JITTER)  # restarts must not all hit the network at once
            due = None if st["fetched"] is None else st["fetched"] + s.ttl
            st["next"] = due if due is not None and due > now else jitter

    def refresh(self, s):
        """Fetch, store and build one source now. Returns True on success; failures are recorded with a backoff."""
        st, now = self.state[s.name], self.clock()
        try:
            raw = s.fetch()
            if len(json.dumps(raw)) > MAX_BYTES:
                raise ValueError("payload too large")
            obj = s.build(raw)  # build before storing: a payload we cannot read is not worth keeping
            if self.store:
                self.store.put(KIND, self._key(s), {"raw": raw})
            del raw
        except Exception as e:  # a background refresh must never take the server down
            with self.lock:
                st["fails"] += 1
                st["error"] = str(getattr(e, "reason", e)) or type(e).__name__
                delay = min(BACKOFF_MAX, BACKOFF_BASE * 2 ** (st["fails"] - 1))
                st["next"] = now + delay * self.rng.uniform(0.75, 1.25)
            return False
        with self.lock:
            self.built[s.name] = obj
            st.update(fetched=now, error=None, fails=0, loaded=True, next=now + s.ttl)
        return True

    def tick(self):
        """Refresh the single most overdue source, if any is due. Returns seconds until the next one is due."""
        now = self.clock()
        if not self._started:
            self._started = True
            self.load_cached()
            now = self.clock()
        due = [(st["next"], n) for n, st in self.state.items() if st["next"] is not None and st["next"] <= now]
        if due:
            self.refresh(self.sources[min(due)[1]])  # serial: one fetch per tick
            now = self.clock()
        nxt = [st["next"] for st in self.state.values() if st["next"] is not None]
        if not nxt:
            return IDLE_MAX
        wait = min(nxt) - now
        # a source that is still due (several were) waits a beat, so back-to-back fetches never run in a burst
        return min(IDLE_MAX, max(wait, MIN_GAP))

    def run(self):
        while True:
            try:
                wait = self.tick()
            except Exception:  # tick itself must not die; fall back to a slow retry
                wait = IDLE_MAX
            self._sleep(wait)

    def get(self, name):
        """The built object for `name`, or None until its first successful load."""
        with self.lock:
            return self.built.get(name)

    def status(self):
        """Per-source status for /api/info: no payloads, no URLs."""
        now = self.clock()
        out = []
        with self.lock:
            for n, st in self.state.items():
                f = st["fetched"]
                out.append({"name": n, "ttl": self.sources[n].ttl, "fetched_at": f,
                            "age": None if f is None else max(0, round(now - f)),
                            "stale": f is not None and now - f > self.sources[n].ttl,
                            "ok": st["error"] is None and st["loaded"], "error": st["error"],
                            "fails": st["fails"], "next_due": st["next"], "note": self.sources[n].note})
        return out
