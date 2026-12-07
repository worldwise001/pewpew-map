#!/usr/bin/env python3
"""pewpew — live "pew pew" network map.

Sources (pick one with --source):
  tshark  live capture on an interface (default; or a mirror/SPAN port)
  pcap    replay a capture file (-r FILE)
  demo    synthetic traffic

Traffic is aggregated into host/flow state, classified (application, transport,
encryption, errors), geolocated offline from MaxMind .mmdb files, streamed to the
browser over Server-Sent Events, and rolled up into a windowed SQLite history.

Stdlib only.  python3 server.py --help
"""
import argparse  # noqa: F401  (tests read server.argparse)
import base64
import collections
import hmac
import ipaddress
import json
import os
import queue
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import pewpath

from . import about as about_mod
from . import (
    autotrace,
    badges,
    cloud,
    customtrace,
    demo,
    frontend,
    infra,
    ipbackfill,
    ipinfo,
    mikrotik,
    netaddr,
    ownlookups,
    pops,
    probable,
    procs,
    providers,
    refresh,
    replace_saved,
    sanity,
    shodan,
    suggest,
)
from . import health as health_mod
from .capture import (  # noqa: F401  (re-exported, as below)
    COLLECTOR_UDP_PORTS,
    MAC_WS_BIN,
    SOURCES,
    TSHARK_RESET,
    build_bpf,
    default_iface,
    find_tool,
    local_addrs,
    pump,
    run_demo,
    run_tshark,
    safe_ingest,
    stderr_logger,
    tshark_cmd,
)
from .classify import (  # noqa: F401  (re-exported: tests and older callers read them from here)
    CTL_PROTOS,
    ENC_PORTS,
    ENC_PROTOS,
    FIELDS,
    IP_PROTO,
    NOTE_INFO,
    PLAIN_PORTS,
    PLAIN_PROTOS,
    SERVICE_PORTS,
    WARN_INFO,
    F,
    app_category,
    cast_of,
    classify,
    ip_kind,
    parse_line,
    port_label,
    server_is_dst,
)
from .cli import build_parser, fine_asns, load_hints, parse_duration, pewpath_info, resolve_db, want_apps  # noqa: F401
from .geo import Geo, find_dbs
from .lookups import Lookups, valid_ip
from .state import (  # noqa: F401  (re-exported, as above)
    CLIENT_DNS_AGE,
    CLIENT_DNS_MAX,
    GEO_BACKLOG_MAX,
    HOSTS_MAX,
    MAC_TABLE_MAX,
    PTR_BACKLOG_MAX,
    UNSPECIFIED,
    Host,
    State,
    broadcast_tick,
    broadcaster,
)
from .store import Store, default_path  # noqa: F401  (re-exported)

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")


def static_rev():
    """A short id of the page files and this server process: an open page compares it between polls and offers a reload after a restart."""
    try:
        files = sorted(os.path.join(d, n) for d, _, ns in os.walk(STATIC) for n in ns)
        return "%x" % hash(tuple((f, os.stat(f).st_mtime_ns) for f in files))
    except OSError:
        return ""
ROOT = os.path.dirname(HERE)  # the checkout: GeoIP files may sit next to the top-level server.py


def cities_payload():
    """[[city, lon, lat, iata, icao], ...] from pewpath's gazetteer. The airport codes come with pewpath 0.4.2 and later;
    with an older one they are empty strings and the map labels show the city alone."""
    places = getattr(pewpath, "places", None)
    return [[c["city"], c["lon"], c["lat"], c.get("iata", ""), c.get("icao", "")] for c in places()] if places else []


def node_detail(lk, ip):
    """/api/host for an address pewpew has seen no traffic with (a router on a traceroute, a hop): the same record a
    host has, built from the lookups every view shares (GeoIP, ASN, reverse DNS) and with zero traffic. None for
    private or malformed addresses."""
    a = valid_ip(ip)
    if a is None or not netaddr.is_public(a):
        return None
    rd = lk.rdns_cached(ip)
    asn = lk.asn_for([ip]).get(ip)
    return {"ip": ip, "kind": "remote", "mac": "", "vendor": "", "label": "", "hostname": rd or "",
            "names": [rd] if rd else [], "geo": lk.geo.lookup(ip), "asn": asn, "node_only": True,
            "bytes_in": 0, "bytes_out": 0, "pkts": 0, "first": None, "last": None, "protos": [], "protos_gen": [], "ports": [],
            "peers": [], "peers_out": {}, "recent": [], "rate": [], "enc": {}, "errs": [], "dirs": {}}


PLACEMENT_BATCH = 60   # hosts per /api/placement request


_request_errors = [0, 0.0]


def _request_failed(path, e):
    """One stderr line a minute for failing requests: the endpoint (no query string, so no address) and the exception type."""
    now = time.time()
    _request_errors[0] += 1
    if now - _request_errors[1] >= 60:
        n, _request_errors[0], _request_errors[1] = _request_errors[0], 0, now
        print(f"request failed: {urlparse(path).path}: {type(e).__name__}" + (f" ({n} since the last line)" if n > 1 else ""),
              file=sys.stderr, flush=True)


# ---------------------------------------------------------------- http


class QuietServer(ThreadingHTTPServer):
    """Browsers drop connections all the time (tab closed, reload, SSE reconnect): not worth a traceback."""
    daemon_threads = True

    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], (ConnectionResetError, BrokenPipeError, ConnectionAbortedError, TimeoutError)):
            return
        super().handle_error(request, client_address)


def place_evidence(geo, asn):
    """A host's stored record as evidence for pewpath.place: {geo, asn, name}.

    Where the host's name chose the stored place, the name and the GeoIP answer it replaced go back in, so pewpath
    judges both again (a ping can then rule out what the name said). An "edge" mark from older versions was only
    an assumption from the ASN: pewpath makes that call itself."""
    g = dict(geo or {})
    name = None
    if g.get("loc_src") == "hostname" and g.get("loc_name"):
        name = g["loc_name"]
        for k in ("lat", "lon", "radius", "city", "cc", "loc_src", "loc_how", "loc_name"):
            g.pop(k, None)
        g.update(g.pop("loc_raw", None) or {})
    elif g.get("loc_src") == "edge":
        g.pop("loc_src")
        g.pop("edge", None)
    return {"geo": g, "asn": asn, "name": name}


class Handler(BaseHTTPRequestHandler):
    state = lookups = topology = pops = refresher = tracer = shodan_auto = sanity = ipinfo = about = replacer = None
    info = {}
    auth = None
    frontend = "vendor"   # "cdn" (--cdn): index.html names jsdelivr, not /vendor (see frontend.py)
    allowed_hosts = None   # set of Host names served, or None for any (see local_host_names)
    trace_gate = customtrace.Gate()   # rate limit for the Trace tool's starts (see customtrace.py)
    timeout = 120          # idle/stalled connections (a client that stops reading the event stream) give up
    protocol_version = "HTTP/1.1"
    server_version = "pewpew"
    sys_version = ""

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        b = json.dumps(obj, default=list).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def _authorized(self):
        if not self.auth:
            return True
        h = self.headers.get("Authorization", "")
        if h.startswith("Basic "):
            try:
                given = base64.b64decode(h[6:]).decode()
            except ValueError:
                given = ""
            if hmac.compare_digest(given.encode(), self.auth.encode()):
                return True
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="pewpew"')
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def _host_ok(self):
        # DNS rebinding: a page on evil.example whose name is re-pointed at 127.0.0.1 reaches this server as
        # same-origin, so it could read the map and send the X-Pewpew header. Its requests still say
        # "Host: evil.example", so refuse names we weren't started for (only matters without --auth).
        if self.allowed_hosts is None:
            return True
        host = self.headers.get("Host", "").lower()
        host = host[1:].partition("]")[0] if host.startswith("[") else host.partition(":")[0]
        if host in self.allowed_hosts:
            return True
        self._json({"error": "unexpected Host header"}, 421)
        return False

    def _action_ok(self):
        # Endpoints with outside effects need a custom header: browsers can't send it cross-site
        # without a CORS preflight, which this server never approves.
        if self.headers.get("X-Pewpew") == "1":
            return True
        self._json({"error": "missing X-Pewpew header"}, 403)
        return False

    def _placement(self, q):
        """pewpath.place for the hosts asked about: the server owns the host records, the page sends what only it
        knows (a ping time, the last placed hop of its route) and draws what comes back."""
        try:
            asked = json.loads(q.get("q") or "[]")[:PLACEMENT_BATCH]
            home = [float(q["lon"]), float(q["lat"])] if "lat" in q and "lon" in q else None
        except (ValueError, TypeError):
            return {}
        pops_now = self.pops.get() if self.pops else {}
        out = {}
        for item in asked:
            if not isinstance(item, list) or not item or not isinstance(item[0], str):
                continue
            rtt = item[1] if len(item) > 1 and isinstance(item[1], (int, float)) else None
            route = item[2] if len(item) > 2 and isinstance(item[2], list) and len(item[2]) == 2 else None
            with self.state.lock:
                h = self.state.hosts.get(item[0])
                geo, asn = (h.geo or {}, (h.asn or {}).get("asn")) if h else (None, None)
            if geo is not None:
                out[item[0]] = pewpath.place(dict(place_evidence(geo, asn), pops=pops_now, pop_asn=pops.ASN_PROVIDER,
                                                  route=route, rtt=rtt, home=home), self.state.hints)
        return out

    def do_GET(self):
        try:
            self._do_get()
        except (BrokenPipeError, ConnectionError, TimeoutError):
            raise   # the client went away: the server's own handling of that stays
        except Exception as e:   # a bug in one endpoint answers as a JSON error, not a socketserver traceback
            _request_failed(self.path, e)
            try:
                self._json({"error": "internal error"}, 500)
            except OSError:
                pass

    def do_POST(self):
        try:
            self._do_post()
        except (BrokenPipeError, ConnectionError, TimeoutError):
            raise
        except Exception as e:
            _request_failed(self.path, e)
            try:
                self._json({"error": "internal error"}, 500)
            except OSError:
                pass

    def _do_post(self):
        if not self._host_ok() or not self._authorized():
            return
        u = urlparse(self.path)
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).netloc.lower() != self.headers.get("Host", "").lower():
            return self._json({"error": "cross-origin request refused"}, 403)
        if not self._action_ok():
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n).decode("utf-8")) if 0 < n <= 4096 else None
        except (ValueError, UnicodeDecodeError):
            body = None
        if not isinstance(body, dict):
            return self._json({"error": "send a small JSON object"}, 400)
        name = self.POST.get(u.path)
        if name:
            return getattr(self, name)(body)
        self._json({"error": "not found"}, 404)

    def post_trace(self, body):   # the Trace tool: {target} starts one, {cancel: ip} stops one
        lk = self.lookups
        if body.get("cancel"):
            return self._json({"ok": lk.cancel_custom(str(body["cancel"]))})
        res, code = customtrace.start(lk, self.trace_gate, body, resolver=getattr(lk, "resolver", None) or customtrace.resolve)
        return self._json(res, code)

    POST = {"/api/trace": "post_trace"}

    def _do_get(self):
        if not self._host_ok() or not self._authorized():
            return
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        name = self.GET.get(u.path)
        if name:
            return getattr(self, name)(q)
        path = {"/": "index.html", "": "index.html", "/hits": "hits.html"}.get(u.path, u.path.lstrip("/"))
        full = os.path.realpath(os.path.join(STATIC, path))
        if not full.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(full):
            return self._json({"error": "not found"}, 404)
        ctype = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                 ".json": "application/json"}.get(os.path.splitext(full)[1], "application/octet-stream")
        with open(full, "rb") as fh:
            b = fh.read()
        if path == "index.html":
            b = frontend.render_index(b.decode("utf-8"), self.frontend).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(b)

    def get_events(self, q):
        return self._sse()

    def get_search_places(self, q):   # hops by where the rules put them, for the search box (read-only, capped)
        st = self.state
        vias = [v for v in q.get("via", "").split(",") if v][:8]
        return self._json({"places": st.store.search_places(q.get("q", "")[:60], vias, q.get("probable") == "1")})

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

    def get_about(self, q):   # versions, data sources and flags for the About page: no addresses, tokens, paths or places
        return self._json(self.about.payload(self.ipinfo.status() if self.ipinfo else None) if self.about else {})

    def get_info(self, q):   # light status poll (the UI's trace-queue button): no host list
        return self._json({"rev": static_rev(),   # changes when the page's own files do: an open page offers a reload
                           "autotrace": self.tracer.status() if self.tracer else None,
                           "shodan_auto": self.shodan_auto.status() if self.shodan_auto else None,
                           "sanity": self.sanity.status() if self.sanity else None,
                           "placement": self.replacer.status() if self.replacer else None,
                           "ipinfo": self.ipinfo.status() if self.ipinfo else None,
                           "sources": self.refresher.status() if self.refresher else []})

    def get_through(self, q):   # traffic of the hosts whose paths cross a router: ?ips=a,b,c
        st = self.state
        ips = [x for x in q.get("ips", "").split(",") if x][:200]
        return self._json(st.host_traffic(ips))

    def get_host(self, q):
        st, lk = self.state, self.lookups
        d = st.host_detail(q.get("ip", "")) or node_detail(lk, q.get("ip", ""))
        if d:
            d["probable"] = probable.describe_host(d, self.refresher, st.hints, lk.origin_from(q))
            d["badges"] = badges.from_facts(d["probable"])
            if d.get("kind") == "self" and self.pops:
                d["wan_ip"] = self.pops.wan_ip()   # the address the internet sees for this network (NAT), from a CDN trace
            ex = ((d["probable"] or {}).get("exchange") or {}).get("value")
            if isinstance(ex, dict) and ex.get("member_asn"):   # the network PeeringDB lists for this exchange port
                ex["member_name"] = lk.as_names.get(ex["member_asn"], "")
            hit = lk.shodan_peek(d["ip"], shodan.TTL) if d.get("kind") == "remote" else None   # cache only, no request
            if hit and hit.get("found"):
                d["shodan"] = shodan.enrich(hit, d["ip"])
                d["badges"] += shodan.badges(hit, d["ip"])
        return self._json(d or {"error": "unknown host"}, 200 if d else 404)

    def get_flow(self, q):
        st = self.state
        d = st.flow_detail(q.get("a", ""), q.get("b", ""))
        return self._json(d or {"error": "unknown flow"}, 200 if d else 404)

    def get_autotrace(self, q):   # how often a path with live traffic is traced again (the settings panel)
        if not self.tracer:
            return self._json({"error": "auto-trace is off"}, 400)
        if "active_refresh_min" in q or "refresh_min" in q:
            if not self._action_ok():
                return
            try:
                if "active_refresh_min" in q:
                    self.tracer.set_active_refresh(int(q["active_refresh_min"]))
                if "refresh_min" in q:
                    self.tracer.set_refresh(int(q["refresh_min"]))
            except ValueError:
                return self._json({"error": "the intervals are whole numbers of minutes"}, 400)
        return self._json(self.tracer.status())

    def get_trace_custom(self, q):   # a Trace tool run (live or just finished), in memory only
        st, lk = self.state, self.lookups
        ip = q.get("ip", "")
        if valid_ip(ip) is None:
            return self._json({"error": "bad ip"}, 400)
        return self._json(probable.annotate_trace(lk.custom_trace(ip, lk.origin_from(q)), self.refresher, st.hints))

    def get_trace(self, q):
        st, lk = self.state, self.lookups
        if q.get("start") and not self._action_ok():
            return
        ip = q.get("ip", "")
        if q.get("start"):
            res = lk.start_trace(ip)
            if res.get("error"):
                return self._json(res, 400)
        return self._json(probable.annotate_trace(lk.trace(ip, lk.origin_from(q)), self.refresher, st.hints))

    def get_ping(self, q):
        st, lk = self.state, self.lookups
        if not self._action_ok():
            return
        ip = q.get("ip", "")
        with st.lock:
            seen = ip in st.hosts
        return self._json(lk.ping(ip) if seen else {"error": "unknown host"}, 200 if seen else 404)

    def get_topology(self, q):
        topo = self.topology.get() if self.topology else {"switches": [], "links": [], "attach": {}, "disabled": True}
        return self._json({k: v for k, v in topo.items() if k != "names"})

    def get_runs(self, q):   # the stored runs of one route (newest first, at most 10, a few fields per hop), read-only
        lk = self.lookups
        ip = q.get("ip", "")
        if valid_ip(ip) is None:
            return self._json({"error": "bad ip"}, 400)
        return self._json({"ip": ip, "runs": lk.trace_runs(ip)})

    def get_routes(self, q):
        st, lk = self.state, self.lookups
        return self._json(probable.annotate_routes(lk.routes(origin=lk.origin_from(q)), self.refresher, st.hints))

    def get_suggestions(self, q):   # unidentified networks and names to send back by hand: read-only, see suggest.py
        st, lk = self.state, self.lookups
        own = set(st.self_ips) | {st.gateway, self.pops.wan_ip() if self.pops else None}
        return self._json(suggest.build(suggest.gather(st, lk, place_evidence), st.hints, probable.bundle(self.refresher), own))

    def get_infra(self, q):
        return self._json(infra.payload(self.refresher))

    def get_providers(self, q):
        return self._json(providers.payload(self.refresher))

    def get_cities(self, q):
        return self._json({"cities": cities_payload()})

    def get_placement(self, q):   # q = JSON [[ip, rtt_ms|null, [lon, lat]|null], ...], plus the user's own home
        return self._json(self._placement(q))

    def get_pops(self, q):
        lk = self.lookups
        return self._json({"pops": self.pops.get() if self.pops else {}, "asn": pops.ASN_PROVIDER,
                           "me": self.pops.whereami() if self.pops else None,
                           "fine_asns": sorted(fine_asns(lk.hints))})

    def get_ipinfo(self, q):
        st, lk = self.state, self.lookups
        if not self._action_ok():
            return
        d = lk.ip_info(q.get("ip", ""))
        if d.get("asn") or d.get("rdns"):
            st.set_names(d["ip"], (), d.get("asn"), ptr=d.get("rdns"))
        return self._json(d)

    def get_asn(self, q):
        lk = self.lookups
        if not self._action_ok():
            return
        try:
            asn = int(q.get("asn", "").upper().removeprefix("AS"))
        except ValueError:
            return self._json({"error": "bad asn"}, 400)
        if not 0 < asn < 2**32:   # each distinct number costs upstream requests and a cache row
            return self._json({"error": "bad asn"}, 400)
        return self._json(lk.asn_details(asn))

    def get_shodan(self, q):
        lk = self.lookups
        if not self._action_ok():
            return
        return self._json(lk.shodan(q.get("ip", "")))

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

    GET = {
        "/events": "get_events",
        "/api/search/places": "get_search_places",
        "/api/health": "get_health",
        "/api/snapshot": "get_snapshot",
        "/api/about": "get_about",
        "/api/info": "get_info",
        "/api/through": "get_through",
        "/api/host": "get_host",
        "/api/flow": "get_flow",
        "/api/autotrace": "get_autotrace",
        "/api/trace/custom": "get_trace_custom",
        "/api/trace": "get_trace",
        "/api/ping": "get_ping",
        "/api/topology": "get_topology",
        "/api/runs": "get_runs",
        "/api/routes": "get_routes",
        "/api/suggestions": "get_suggestions",
        "/api/infra": "get_infra",
        "/api/providers": "get_providers",
        "/api/cities": "get_cities",
        "/api/placement": "get_placement",
        "/api/pops": "get_pops",
        "/api/ipinfo": "get_ipinfo",
        "/api/asn": "get_asn",
        "/api/shodan": "get_shodan",
        "/metrics": "get_metrics",
        "/api/hits": "get_hits",
    }

    def _sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        q = queue.Queue(maxsize=100)
        self.state.clients.append(q)
        try:
            while True:
                try:
                    msg = q.get(timeout=15)
                except queue.Empty:
                    msg = ": ping\n\n"
                self.wfile.write(msg.encode())
                self.wfile.flush()
        except OSError:
            pass
        finally:
            self.state.clients.remove(q)


def local_host_names(bind):
    """Host header names that mean this machine when listening on loopback only, else None (any)."""
    if bind not in ("127.0.0.1", "::1", "localhost"):
        return None
    return {"localhost", "127.0.0.1", "::1", bind}


def main():
    ap = build_parser(__doc__)
    args = ap.parse_args()

    if args.demo:
        args.source = "demo"
    if args.shodan_auto and not args.shodan:
        ap.error("--shodan-auto needs --shodan")
    if not args.source:
        args.source = "pcap" if args.pcap else "tshark"
    if args.source == "pcap" and not args.pcap:
        ap.error("--source pcap needs -r FILE")
    args.iface = args.iface or default_iface()
    args.exclude_udp = set() if args.no_exclude else (COLLECTOR_UDP_PORTS | set(args.exclude_port))
    if args.bind not in ("127.0.0.1", "::1", "localhost") and not args.auth:
        print("WARNING: listening beyond localhost without --auth; anyone who can reach this port sees your traffic map",
              file=sys.stderr)

    watch = []
    for w in args.watch:
        net, _, label = w.partition("=")
        try:
            watch.append((ipaddress.ip_network(net.strip(), strict=False), label.strip()))
        except ValueError:
            ap.error(f"bad --watch {w!r}")
    netaddr.set_demo(args.source == "demo")   # the demo's world is documentation addresses, which count as public there
    if args.source == "demo":  # made-up LAN: screenshots of the demo must not show the real machine or network
        self_ips, gw = {"192.168.1.23"}, "192.168.1.1"
    else:
        self_ips, gw = local_addrs(args.iface)
    city, asn = find_dbs(args.mmdb, ROOT)
    print(about_mod.traffic_source_line(source=args.source, iface=args.iface, pcap=args.pcap, speed=args.speed, custom_filter=args.filter,
                                        exclude_udp=args.exclude_udp), flush=True)
    where = os.path.dirname(pewpath.__file__)
    print(f"pewpath: {getattr(pewpath, '__version__', '?')} ({where})")   # which copy is running
    sibling = os.path.join(os.path.dirname(ROOT), "pewpath")
    if "site-packages" in where and os.path.isdir(os.path.join(sibling, "pewpath")):
        print(f"WARNING: running published pewpath {getattr(pewpath, '__version__', '?')}, not the checkout next to this one; "
              "start with PEWPATH_DEV=../pewpath to test local changes (`uv run --with-editable` does not override "
              "the copy in the project's environment)", file=sys.stderr)
    HINTS = load_hints(args.hints)   # packaged hints.json + --hints files; one read-only Hints for the whole process
    geo = (demo.DemoGeo if args.source == "demo" else Geo)(city, asn, hints=HINTS, order="file" if args.ipinfo_vote_only else args.geo_order)
    for e in HINTS.errors:
        print(f"hints: {e}", file=sys.stderr)
    args.db = resolve_db(args.db, args.source)
    store = Store(args.db)
    state = State(geo, store, self_ips, gw,
                  {"udp": args.exclude_udp, "tcp_self": set() if args.no_exclude else {args.port}}, watch, hints=HINTS)
    state.health = health_mod.Health(feed=args.source, synthetic=args.source == "demo")
    if args.source == "demo":
        state.self_name = "demo-laptop"
    elif not args.show_own_lookups:
        state.own_lookups = ownlookups.registry
        ownlookups.install()
    if not args.no_rdns and not args.offline and args.source != "demo":
        state.rdns = ThreadPoolExecutor(max_workers=8)
    lookups = (demo.DemoLookups if args.source == "demo" else Lookups)(
        geo, store, offline=args.offline, shodan=args.shodan, hints=HINTS, ping=args.ping_hosts,
        shodan_auto=args.shodan_auto and args.source != "demo",   # demo traffic is made up: never ask about it
        **({"seed": args.demo_seed} if args.source == "demo" else {}))
    if args.source == "demo":
        demo.seed_traces(store, time.time(), args.demo_seed)   # saved routes from the start: the world answers, nothing is probed
    state.lookups = lookups
    if not args.offline:
        threading.Thread(target=state.geo_worker, daemon=True, name="geo-hints").start()
        # Reference data on one serial scheduler (refresh.py). Provider facilities are not for --demo.
        extra = [] if args.source == "demo" else [providers.SOURCE, *probable.sources(not args.no_anonymizer_lists, not args.no_reputation_lists)]
        details = [infra.details_source(store)] if args.cable_details and args.source != "demo" else []
        Handler.refresher = refresh.Refresher(store, [*infra.SOURCES, *details, *extra])
        threading.Thread(target=Handler.refresher.run, daemon=True, name="refresh").start()
        geo.cloud = cloud.CloudRanges(store)
        threading.Thread(target=geo.cloud.run, kwargs={"on_change": state.regeo}, daemon=True, name="cloud").start()

    info = {"source": args.source, "mode": args.source, "iface": args.iface, "geo": bool(city), "asn_db": bool(asn),
            "retention": args.retention,
            "pewpath": pewpath_info(),
            "excluding": sorted(args.exclude_udp),
            "pcap": os.path.basename(args.pcap) if args.pcap else None, "speed": args.speed, "filtered": bool(args.filter),
            "watch": [{"net": str(n), "label": lab} for n, lab in watch]}
    poller = mikrotik.from_env_and_args(args.mikrotik, args.mikrotik_insecure, args.mikrotik_every)
    if poller:
        poller.on_update = state.apply_topology
        threading.Thread(target=poller.run, daemon=True).start()
        print(f"topology: polling {len(poller.devices)} MikroTik device(s) every {args.mikrotik_every}s")
    token = os.environ.get(args.ipinfo_token_env, "")
    if token and not args.no_ipinfo and not args.offline and args.source != "demo":   # demo traffic is made up
        def own_address(ip):
            pops_ = Handler.pops
            return ip in state.self_ips or ip == state.gateway or (pops_ is not None and ip == pops_.wan_ip())
        cache = ipinfo.IpinfoCache(ipinfo.default_cache_path(args.db))
        landed = []   # called with each address an answer arrives for
        geo.api = ipinfo.IpinfoApi(cache, token, monthly_limit=args.ipinfo_monthly_limit, ttl=args.ipinfo_ttl,
                                   skip=own_address, on_result=lambda ip: [f(ip) for f in (state.regeo_ip, *landed)])
        geo.api.start()
        if not args.no_ipinfo_backfill:
            def usage():
                now = time.time()
                with state.lock:
                    return {ip: (getattr(h, "last", 0) >= now - 600, h.bytes_in + h.bytes_out)
                            for ip, h in state.hosts.items() if h.kind == "remote"}
            share = args.ipinfo_backfill_share
            backfill = ipbackfill.Backfill(store, geo.api, geo, usage=usage, share=share / 100 if share > 1 else share,
                                         window=args.retention)
            landed.append(backfill.note)
            backfill.start()
        Handler.ipinfo = geo.api
        print("ipinfo api: on, sends public IPs of hosts and hop routers to ipinfo.io")
        print(geo.api.summary())
    Handler.state, Handler.lookups, Handler.info, Handler.auth = state, lookups, info, args.auth or None
    Handler.topology = poller
    Handler.frontend = "cdn" if args.cdn else "vendor"
    gone = [] if args.cdn else frontend.missing(os.path.join(STATIC, "vendor"))
    if gone:
        more = ", ..." if len(gone) > 3 else ""
        print(f"WARNING: {len(gone)} bundled frontend file(s) are missing ({', '.join(gone[:3])}{more}): the page shows an error, not the map.\n"
              f"         Download them with  {frontend.FETCH_HINT}  or start with --cdn to load them from jsdelivr.", file=sys.stderr)
    Handler.allowed_hosts = None if args.auth else local_host_names(args.bind)
    # Which CDN/anycast PoPs serve us: places anycast hosts where they really are. Skipped for --demo:
    # the traffic is made up, and real PoPs would reveal where the machine running the demo is.
    if args.source == "demo":
        Handler.pops = demo.DemoPops()   # home is downtown Toronto, not wherever this machine is
        lookups.where = Handler.pops.whereami
    elif not args.offline:
        Handler.pops = pops.PopFinder(geo=geo)
        lookups.where = Handler.pops.whereami
        threading.Thread(target=Handler.pops.run, daemon=True, name="pops").start()

    print(f"geo:     {geo.describe()}")
    Handler.about = about_mod.Facts(root=ROOT, pewpath_mod=pewpath, geo=geo, info=info, retention=args.retention)
    print(f"hints:   {len(HINTS.rules)} hostname rules, {len(HINTS.edge_asns) + len(HINTS.asn_places)} ASN hints, "
          f"{len(HINTS.prefixes)} prefixes from {', '.join(os.path.basename(f) for f in HINTS.files) or 'none'}")
    print(f"db:      {args.db} (history {args.retention // 3600}h)")
    print(f"lookups: {'offline' if args.offline else 'on demand'}"
          f"{'; shodan ' + lookups.capabilities()['shodan_mode'] if args.shodan and not args.offline else ''}")
    if args.exclude_udp:
        print(f"exclude: udp ports {sorted(args.exclude_udp)} + tcp/{args.port} to/from this host")
        print("         (router feeds: NetFlow 2055/9995/9996, IPFIX 4739, sFlow 6343, TZSP 37008, and this page's own traffic;")
        print("          drawing them would show the map's input as traffic. --exclude-port adds more, --no-exclude turns it off)")

    print("apps:    " + ("on (local socket table read every few seconds; program names stay in memory)" if want_apps(args)
                           else "off (--apps guesses the program behind this machine's own connections)"))
    if want_apps(args):
        state.attr = procs.Attribution()
        threading.Thread(target=state.attr.run, daemon=True, name="procs").start()
    info["apps"] = state.attr is not None
    threading.Thread(target=SOURCES[args.source], args=(state, args, info), daemon=True).start()
    threading.Thread(target=broadcaster, args=(state, 0.1, args.retention), daemon=True).start()
    if args.auto_trace > 0 and not args.offline:   # in the demo the tracer runs against the made-up world, not the network
        Handler.tracer = autotrace.AutoTracer(lookups, workers=args.auto_trace, burst=args.trace_burst, fine_asns=fine_asns(lookups.hints),
                                             refresh=max(5, args.trace_refresh) * 60, active_refresh=max(0, args.retrace_active) * 60)
        Handler.tracer.start(state)
        print(f"trace:   auto-tracing remote hosts (unplaced first), {Handler.tracer.workers} at a time, one per /24 per {args.trace_refresh} min"
              + (f"; faster for the first {args.trace_burst // 60} min" if args.trace_burst else ""))

    if not args.no_sanity and args.source != "demo":   # a demo's database is throwaway
        Handler.sanity = sanity.Sanity(store, hints=HINTS, keep=args.sanity_keep, dry_run=args.sanity_dry_run)
        Handler.sanity.start()

    if args.source != "demo" or args.replace_saved:   # a demo's database is throwaway
        Handler.replacer = replace_saved.Replacer(store, lookups, hints_files=HINTS.files, force=args.replace_saved)
        Handler.replacer.start()
        print(f"placement: saved traces follow rules {Handler.replacer.stamp}"
              + (" (placing them again now)" if args.replace_saved else ""))

    srv = QuietServer((args.bind, args.port), Handler)
    srv.daemon_threads = True
    print(f"pewpew → http://{args.bind}:{args.port}   source={args.source}"
          f"{' iface=' + args.iface if args.source == 'tshark' else ''} gw={gw}", flush=True)
    if lookups.shodan_auto:
        Handler.shodan_auto = shodan.AutoShodan(lookups, per_hour=args.shodan_auto_rate)
        threading.Thread(target=Handler.shodan_auto.run, args=(state,), daemon=True, name="shodan-auto").start()
        print(f"shodan:  automatic lookups for unnamed hosts, at most {Handler.shodan_auto.per_hour} an hour, once per address per 7 days")

    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        state.persist()


if __name__ == "__main__":
    main()
