"""Keep the saved traces in step with the placement rules.

Hops are placed again every time a trace is read, so the map is right as soon as the rules are. The saved rows are
not: the city, confidence and reasons they carry are from whenever they were taken, and search, exports and the
sanity counts read them. This pass places every saved trace with today's rules and writes the answer to
`hop_places` (one row per hop: city, country, point, how it was decided, probable-area flag, and the rules stamp),
and gives hops the reverse-DNS name the cache now has when the row lacks one. It never writes placement back into
the hops themselves: those are evidence the next placement starts from.

The stamp is the pewpath version, a hash of pewpath's own sources and hints files, and LOGIC (bumped when pewpew's
way of placing changes). When it differs from the stored one, the pass runs again at startup, in the background,
one small transaction at a time, after a copy of the database is made next to it. `--replace-saved` runs it
regardless. Only counts are logged, never addresses.
"""
import copy
import glob
import hashlib
import json
import os
import sys
import threading
import time

import pewpath

from . import tcptrace

LOGIC = 1            # bump when pewpew's own placement of a trace changes
BATCH = 40           # saved traces per transaction
PAUSE = 0.05         # seconds between batches, so the capture and the server keep their share
HOME_WAIT = 300      # seconds to wait for this machine's measured location before giving up for now


def rules_stamp(hints_files=()):
    """pewpath version + a hash of what decides placement (its sources and hints files) + pewpew's logic version."""
    h = hashlib.sha256()
    root = os.path.dirname(os.path.abspath(pewpath.__file__))
    for path in sorted(glob.glob(os.path.join(root, "*.py"))) + sorted(glob.glob(os.path.join(root, "*.json"))):
        with open(path, "rb") as fh:
            h.update(fh.read())
    for path in sorted(hints_files or ()):
        try:
            with open(path, "rb") as fh:
                h.update(fh.read())
        except OSError:
            h.update(path.encode())
    return f"{getattr(pewpath, '__version__', '?')}+{h.hexdigest()[:10]}+L{LOGIC}"


def place_rows(hops, stamp):
    """[(ttl, ip, city, cc, lat, lon, via, conf, probable, radius_km, how, stamp)] for the hops that replied."""
    rows = []
    for i, h in enumerate(hops):
        if not isinstance(h, dict) or not h.get("ip"):
            continue
        f = h.get("place") or {}
        v = f.get("value") or {}
        at = v.get("at")
        rows.append((h.get("ttl") if isinstance(h.get("ttl"), int) else i + 1, h["ip"], v.get("city"), v.get("cc"),
                     at[1] if at else None, at[0] if at else None, v.get("via"), f.get("confidence"),
                     1 if v.get("probable") else 0, v.get("radius_km"), "; ".join(f.get("how") or [])[:300], stamp))
    return rows


class Replacer:
    def __init__(self, store, lookups, hints_files=(), force=False, log=None, delay=20, pause=PAUSE, batch=BATCH,
                 home_wait=HOME_WAIT, clock=time.time):
        self.store, self.lookups, self.hints_files = store, lookups, tuple(hints_files)
        self.force, self.delay, self.pause, self.batch, self.home_wait, self.clock = force, delay, pause, batch, home_wait, clock
        self._log = log or (lambda m: print(m, file=sys.stderr, flush=True))
        self.stamp = rules_stamp(self.hints_files)
        self.state, self.done, self.total, self.changed, self.hops_changed = "idle", 0, 0, 0, 0
        self.backup, self.finished = None, None

    def status(self):
        """For /api/info: the rules stamp, what the saved rows were last placed with, and how far a pass is."""
        return {"stamp": self.stamp, "stored": self.store.state_get("stamp"), "state": self.state, "done": self.done,
                "total": self.total, "changed": self.changed, "backup": os.path.basename(self.backup) if self.backup else None}

    def needed(self):
        return self.force or self.store.state_get("stamp") != self.stamp

    def _backup(self):
        """A dated copy of the database before the first pass for these rules; one that exists is not made again."""
        path = self.store.path
        if path == ":memory:":
            return None
        tag = self.stamp.replace("+", "_")
        have = sorted(p for p in glob.glob(f"{path}.pre-{tag}-*") if not p.endswith(("-wal", "-shm")))
        if have:
            return have[-1]
        dest = f"{path}.pre-{tag}-{time.strftime('%Y%m%d-%H%M%S', time.localtime(self.clock()))}"
        self.store.backup_to(dest)
        return dest

    def home(self):
        """(lat, lon) this machine measured, waiting for it a while; None when it never did."""
        where = getattr(self.lookups, "where", None)
        if not where:
            return None
        end = self.clock() + self.home_wait
        while True:
            me = where()
            if me and me.get("lat") is not None and me.get("lon") is not None:
                return (me["lat"], me["lon"])
            if self.clock() >= end:
                return None
            time.sleep(min(5, max(self.home_wait, 0.01)))

    def replace_all(self, origin):
        t0 = self.clock()
        rows = self.store.trace_rows()
        self.total, self.done, self.changed, self.hops_changed = len(rows), 0, 0, 0
        names = self.store.rdns_names()
        before = self.store.hop_place_cities()
        for start in range(0, len(rows), self.batch):
            batch = []
            for tid, ip, _started, _status, raw in rows[start:start + self.batch]:
                try:
                    hops = json.loads(raw)
                except ValueError:
                    continue
                if not isinstance(hops, list):
                    continue
                named = False
                for h in hops:
                    if isinstance(h, dict) and h.get("ip") and not h.get("name") and names.get(h["ip"]):
                        h["name"], named = names[h["ip"]], True
                placed = copy.deepcopy(tcptrace.upto(hops, ip))
                try:
                    self.lookups._replace(placed, origin)
                except Exception as e:   # one trace the library cannot place keeps its old rows
                    self.lookups._warn("a saved trace could not be placed again", e)
                    continue
                prows = place_rows(placed, self.stamp)
                self.changed += sum(1 for r in prows if before.get((tid, r[0])) != r[2])
                self.hops_changed += named
                batch.append((tid, json.dumps(hops) if named else None, prows))
            if batch:
                self.store.apply_replaced(batch)
            self.done = min(start + self.batch, len(rows))
            time.sleep(self.pause)
        self.store.prune_hop_places()
        self.store.state_set("stamp", self.stamp)
        self.finished = self.clock()
        self._log(f"placement: {self.done} saved traces placed with rules {self.stamp}; {self.changed} hop places changed, "
                  f"{self.hops_changed} traces gained a name, {self.finished - t0:.1f}s")

    def run_once(self):
        """One pass if the rules changed (or it was forced). Returns True when it ran."""
        if not self.needed():
            self.state = "current"
            return False
        self.state = "waiting"
        origin = self.home()
        if origin is None and not self.force and getattr(self.lookups, "where", None):
            self._log("placement: waiting for this machine's measured location before placing saved traces again")
            return False
        self.state = "backup"
        try:
            self.backup = self._backup()
            if self.backup:
                self._log(f"placement: database copied to {self.backup}")
        except Exception as e:
            self._log(f"placement: no backup made ({type(e).__name__}); saved traces left as they are")
            self.state = "failed"
            return False
        self.state = "running"
        self.replace_all(origin)
        self.state = "current"
        return True

    def run(self):
        time.sleep(self.delay)
        while True:
            try:
                self.run_once()
            except Exception as e:   # never end the thread: try again later
                self.state = "failed"
                self._log(f"placement: pass failed ({type(e).__name__})")
            time.sleep(3600)

    def start(self):
        threading.Thread(target=self.run, daemon=True, name="replace-saved").start()
