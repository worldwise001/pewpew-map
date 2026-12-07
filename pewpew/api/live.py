"""Routes for the live picture: the event stream, the snapshot a page starts from, the light status poll, packet health,
Prometheus metrics and the hits report. A mixin of server.Handler."""
import collections

from ..packets import health as health_mod
from ..state import State
from .web import static_rev


class LiveRoutes:
    def get_events(self, q):
        return self._sse()

    def post_own(self, body):   # Settings: whether pewpew's own lookups and downloads are part of the map and statistics
        on = body.get("include")
        if not isinstance(on, bool):
            return self._json({"error": "include must be true or false"}, 400)
        self.state.store.set_setting("include_own", on)
        self.state.set_include_own(on)
        return self._json({"include": on})

    def get_health(self, q):
        st = self.state
        with st.lock:
            rows = [(ip, h.pkts, collections.Counter(h.errs)) for ip, h in st.hosts.items() if h.kind == "remote" and h.errs]
            body = health_mod.payload(st.health, rows)
        return self._json(body)

    def get_snapshot(self, q):
        st, lk = self.state, self.lookups
        return self._json({**st.snapshot(), **self.info, "caps": lk.capabilities(),
                           "autotrace": self.tracer.status() if self.tracer else None})

    def get_info(self, q):   # light status poll (the UI's trace-queue button): no host list
        return self._json({"rev": static_rev(),   # changes when the page's own files do: an open page offers a reload
                           "autotrace": self.tracer.status() if self.tracer else None,
                           "shodan_auto": self.shodan_auto.status() if self.shodan_auto else None,
                           "sanity": self.sanity.status() if self.sanity else None,
                           "placement": self.replacer.status() if self.replacer else None,
                           "ipinfo": self.ipinfo.status() if self.ipinfo else None,
                           "sources": self.refresher.status() if self.refresher else [],
                           **({"dbip": True} if self.info.get("dbip") else {})})   # the hits page owes DB-IP a credit

    def get_metrics(self, q):
        st = self.state
        b = st.metrics(self.info).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; version=0.0.4")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)
        return

    def get_hits(self, q):
        st, lk = self.state, self.lookups
        try:
            window = max(60, min(int(q.get("window", 3600)), self.info["retention"]))
        except ValueError:
            window = 3600
        group = q.get("group", "host")
        if group not in State.HIT_GROUPS:
            group = "host"
        direction = q.get("dir", "all")
        if direction not in ("all", "in", "out", "scan", "lan"):
            direction = "all"
        resolver = lk.asn_for if group == "asn" and not lk.offline else None
        return self._json(st.hits_report(window, group, direction, resolver))
