"""On-demand path and network lookups for pewpew (stdlib only).

- traceroute: runs the system traceroute against one IP, records every hop with RTT,
  geolocation, ASN and reverse DNS as it lands, and saves the result to SQLite.
- IP -> ASN: offline GeoLite2-ASN DB when present, else Team Cymru bulk whois.
- ASN -> peering: PeeringDB (IXPs, facilities, policy) + RIPEstat (BGP neighbours).
- IP -> owner: RDAP via rdap.org (network name, org, CIDR, country, abuse contact).
- IP -> exposure: Shodan (optional, off by default). With SHODAN_API_KEY it uses the
  host API; without a key it uses the keyless InternetDB.

Everything that leaves the machine runs only when the UI asks for it, results are
cached in SQLite, and nothing at all goes out with --offline.
"""
import os
import shutil
import sys
import threading
import time

import pewpath

from .lookup_net import DAY, LookupError_, PeeringDB, ShodanGate, valid_ip  # noqa: F401  (read from here by other modules)
from .lookup_paths import PathMixin
from .lookup_registry import RegistryMixin
from .lookup_trace import MAX_TRACES, TraceMixin  # noqa: F401  (MAX_TRACES: read as lookups.MAX_TRACES)


class Lookups(TraceMixin, PathMixin, RegistryMixin):
    def __init__(self, geo, store, offline=False, shodan=False, hints=None, ping=False, shodan_auto=False):
        self.geo, self.store = geo, store
        self.ping_enabled = ping and not offline   # opt-in (--ping-hosts), see docs/privacy.md
        self._ping_gate, self._ping_last = threading.Lock(), 0.0
        self.hints = hints or pewpath.hints.default()
        self.offline = offline
        self.shodan_enabled = shodan and not offline
        self.shodan_auto = shodan_auto and self.shodan_enabled   # background lookups (--shodan-auto); see shodan.AutoShodan
        self.shodan_key = os.environ.get("SHODAN_API_KEY", "").strip() if self.shodan_enabled else ""
        self.lock = threading.Lock()
        self._hist_lock = threading.Lock()   # not self.lock: place_path is called with that one held
        self._hist = (0.0, {})   # (when, {ip: least reply time over all stored runs}), rebuilt every HIST_TTL
        self.where = None      # callable -> {"lat", "lon"} of this machine as measured (pops.whereami), the home when the page set none
        self._warned = {}
        self.running = {}      # ip -> live trace dict
        self.ended = {}        # ip -> when its last trace finished (a short while, for stray replies)
        self.custom_done = {}  # ip -> a finished custom trace (the Trace tool), newest last, in memory only
        self.as_names = {}
        self.tool4 = shutil.which("traceroute") or "/usr/sbin/traceroute"
        self.tool6 = shutil.which("traceroute6") or "/usr/sbin/traceroute6"
        self.tcp_ok = {4: None, 6: None}   # whether this system's traceroute can send TCP probes; found out on the first try, never forced
        self.probe_ok = {}   # (method, IP version) -> False once this system's traceroute refused it (the Trace tool's ICMP)
        self._runs = {}   # ip -> (when, stored runs): see trace_runs
        self._tcp_tried = {}   # prefix -> when the TCP fallback last ran for it (automatic traces)

    def capabilities(self):
        return {"online": not self.offline, "shodan": self.shodan_enabled, "shodan_auto": self.shodan_auto,
                "shodan_mode": ("api" if self.shodan_key else "internetdb") if self.shodan_enabled else None,
                "trace": not self.offline and (os.path.exists(self.tool4) or bool(shutil.which("traceroute"))),
                "ping": self.ping_enabled and bool(shutil.which("ping"))}

    def _cached(self, kind, key, max_age, fetch):
        hit = self.store.get(kind, key, max_age)
        if hit is not None:
            return hit
        val = fetch()
        if val is not None:
            self.store.put(kind, key, val)
            if isinstance(val, dict):
                val["_fetched"] = time.time()
        return val

    # ------------------------------------------------------------ traceroute
    @staticmethod
    def origin_from(q):
        """(lat, lon) from the `lat`/`lon` query parameters, or None. The page sends them only when the user
        set home themselves: a guessed home would wrongly reject good hops."""
        try:
            lat, lon = float(q.get("lat", "")), float(q.get("lon", ""))
        except (TypeError, ValueError):
            return None
        return (lat, lon) if -90 <= lat <= 90 and -180 <= lon <= 180 else None

    def _warn(self, what, e):
        """One stderr line per minute per kind of failure (the count of the ones skipped since): a bad record read on every
        poll must not fill the log. The line names the exception type only, never its text or any address."""
        now = time.time()
        with self.lock:
            n, last = self._warned.get(what, (0, 0.0))
            if now - last < 60:
                self._warned[what] = (n + 1, last)
                return
            self._warned[what] = (0, now)
        extra = f" (+{n} since the last line)" if n else ""
        print(f"{what}: {type(e).__name__}{extra}", file=sys.stderr, flush=True)
