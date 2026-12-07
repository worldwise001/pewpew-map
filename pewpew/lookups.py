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
import ipaddress
import os
import shutil
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import pewpath

from . import geo as geo_mod
from . import netaddr
from . import shodan as shodan_mod
from .lookup_net import DAY, LookupError_, PeeringDB, ShodanGate, _http_json, cymru_bulk, rdns, valid_ip
from .lookup_trace import MAX_TRACES, TraceMixin  # noqa: F401  (MAX_TRACES: read as lookups.MAX_TRACES)


class Lookups(TraceMixin):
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

    # ------------------------------------------------------------ IP -> ASN
    def asn_for(self, ips):
        """{ip: {asn, name, prefix, cc}} from the offline DB, the cache, then Cymru."""
        res, missing = {}, []
        for ip in dict.fromkeys(ips):
            a = valid_ip(ip)
            if a is None or not netaddr.is_public(a):
                continue
            g = self.geo.lookup(ip)
            if g.get("asn"):
                res[ip] = {"asn": g["asn"], "name": g.get("as_name", ""), "prefix": "", "cc": g.get("cc", "")}
                continue
            hit = self.store.get("ipasn", ip, 7 * DAY)
            if hit:
                res[ip] = hit
            else:
                missing.append(ip)
        if missing and not self.offline:
            try:
                for cols in cymru_bulk(missing):  # AS | IP | Prefix | CC | Registry | Allocated | Name
                    if len(cols) >= 7:
                        v = {"asn": int(cols[0]), "prefix": cols[2], "cc": cols[3], "registry": cols[4], "name": cols[6]}
                        res[cols[1]] = v
                        self.store.put("ipasn", cols[1], v)
            except OSError:
                pass
        for v in res.values():
            if v.get("name"):
                self.as_names.setdefault(v["asn"], v["name"])
        return res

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

    HIST_TTL = 300

    def rtt_history(self):
        """{ip: least reply time over all stored runs}, cached: one pass over the stored traces every few minutes."""
        with self._hist_lock:
            when, d = self._hist
        if time.time() - when > self.HIST_TTL:
            try:
                d = self.store.min_rtts()
            except Exception as e:   # the history only tightens bounds: without it placement is as before
                self._warn("reply-time history could not be read", e)
            with self._hist_lock:
                self._hist = (time.time(), d)
        return d

    def place_path(self, hops, home=None):
        """pewpath.place_path for one trace, or None when it raises: a record the library cannot place must cost that one
        trace its re-placement (the stored placement is served), not the whole endpoint. Each hop is judged by the least
        reply time it has ever had (all stored runs); the reply time the hop shows stays its own."""
        try:
            hist = self.rtt_history()
            judged = []
            for h in hops:
                r, best = h.get("rtt"), hist.get(h.get("ip"))
                judged.append(dict(h, rtt=min(r, best)) if best is not None and isinstance(r, (int, float)) and best < r else h)
            out = pewpath.place_path(judged, home=home, hints=self.hints)
            for given, c in zip(hops, out["hops"], strict=True):
                if "rtt" in given:
                    c["rtt"] = given["rtt"]
            return self._draw_placed(out, home)
        except Exception as e:
            self._warn("trace placement failed, serving the stored placement", e)
            return None

    def _draw_placed(self, out, home):
        """Make each hop's geo say where pewpath placed it, and draw the path from that. A hop pewpath put "at the best
        prior hop" (a network's listed sites are all out of ping range) keeps its GeoIP record, and the path was drawn
        from the record: the line then went to the registry address (Bell's hops to Ottawa) the placement had rejected.
        Moving only the hops whose placement and record disagree leaves every other trace as pewpath returned it."""
        last_city = {}
        moved = False
        for c in out["hops"]:
            v = ((c.get("place") or {}).get("value")) or {}
            at, g = v.get("at"), c.get("geo") or {}
            if at and (g.get("lat") is None or abs(g["lat"] - at[1]) > 0.05 or abs(g["lon"] - at[0]) > 0.05):
                city = v.get("city") or (last_city.get("city") if v.get("via") == "traceroute" else None) or ""
                c["geo"] = {"lat": at[1], "lon": at[0], "radius": 100, "city": city, "cc": v.get("cc") or last_city.get("cc") or g.get("cc", ""),
                            "loc_src": v.get("via") or "placed"}
                c["geo_src"] = "geoip"
                moved = True
            elif v.get("via") == "unplaced" and not at and g.get("lat") is not None and (g.get("radius") or 0) < 500 \
                    and not g.get("anycast"):
                # judged not drawable (a listed site is out of ping range and there is no earlier hop): the record stays as
                # geo_rejected, as pewpath does for a place the reply times rule out, and the path does not draw it
                c["geo_rejected"], c["geo"] = g, None
                moved = True
            cg = c.get("geo") or {}
            if cg.get("city"):
                last_city = {"city": cg["city"], "cc": cg.get("cc")}
        if not moved and out.get("path"):   # a point no hop stands at any more: the path was drawn before pewpath changed a hop
            here = [(c["geo"]["lon"], c["geo"]["lat"]) for c in out["hops"]
                    if (c.get("geo") or {}).get("lat") is not None and ((c["geo"].get("radius") or 0) < 500)]
            moved = any(not any(abs(p[0] - x) < 0.3 and abs(p[1] - y) < 0.3 for x, y in here) for p in out["path"]["path"])
        if moved:
            out["path"] = pewpath.hops.placed_path(out["hops"], self.hints, origin=(home[1], home[0]) if home else None)
        return out

    def _fresh_geo(self, hops):
        """Give every public hop the location the databases and IPinfo give it now, not the one saved with the trace: a hop
        saved under an older GeoLite2 fix would otherwise show that fix while its own host pane (a fresh lookup) shows
        today's. Cached answers are cheap; an address with no IPinfo answer yet is queued for one and shows the files'
        fix until the answer lands (the next read places it). A lookup that finds nothing keeps what was saved.
        Replaces each hop's geo with a copy, so the shared cache entry is never written to."""
        for h in hops:
            g = h.get("geo")
            if g and "radius" in g and (isinstance(g["radius"], bool) or not isinstance(g["radius"], (int, float))):
                h["geo"] = g = dict(g, radius=None)   # saved with "" by a source that gave none; pewpath compares it with numbers
            if g and any(isinstance(v.get("radius"), str) for v in g.get("geo_votes") or ()):
                h["geo"] = g = dict(g, geo_votes=[dict(v, radius=None) if isinstance(v.get("radius"), str) else v for v in g["geo_votes"]])
            if h.get("ip") and not h.get("private"):
                a = valid_ip(h["ip"])
                if a is not None and netaddr.is_public(a):
                    g = self.geo.lookup(h["ip"])
                    if g:
                        h["geo"] = dict(g)

    def _replace(self, hops, origin=None):
        """Place saved hops again with today's rules: pewpath.place_path judges every hop from its record, name and
        exchange (a backbone router named tor2 saved in Florida moves; a place an older run rejected is looked at
        again), then drops what the round-trip times rule out, and with `origin` (where the trace ran from) a hop
        too far from it for its reply time. Updates `hops` in place; returns {"hops", "path"}."""
        self._fresh_geo(hops)
        if origin is None and self.where:   # no home sent: where this machine measured itself, so a sites rule has an anchor
            me = self.where()
            if me and me.get("lat") is not None and me.get("lon") is not None:
                origin = (me["lat"], me["lon"])
        out = self.place_path(hops, [origin[1], origin[0]] if origin else None)
        if out is None:
            return {"hops": hops, "path": None}
        for h, c in zip(hops, out["hops"], strict=True):
            h.clear()
            h.update(c)
            if h.get("geo"):
                h["geo"] = geo_mod.provenance_after_placing(h["geo"], h.get("geo_src"))
        return out

    def routes(self, max_age=7 * DAY, origin=None):
        """{ip: [[lon, lat], ...]} geolocated hop path of the latest trace per IP (for route-following pew pews)."""
        out = {}
        for ip, started, hops in self.store.latest_traces(time.time() - max_age):
            try:
                r = self._replace(hops, origin)["path"]
                # a trace that placed nothing (every hop timed out or has no place) is still a finished trace: the host
                # joins home directly, rather than looking as if it had never been traced
                chain = self.hop_chain(hops)
                if r:
                    out[ip] = dict(r, at=started, full=self.full_path(hops), chain=chain)
                else:
                    out[ip] = {"path": [], "hops": [], "tail": len(hops), "at": started, "full": [], "chain": chain}
            except Exception as e:   # one malformed saved trace is left out; the others are still served
                self._warn("a saved trace could not be read, left out of the routes", e)
        return out

    @staticmethod
    def hop_chain(hops):
        """Every router that answered, in TTL order, with what the Home graph needs to name it: [{ttl, ip, name, asn, as_name,
        owner, ix, city, cc, private}]. Unlike `hops` (only the hops that could be placed on the map) it keeps the ISP's
        unannounced and unplaced routers; empty fields are left out and hops that never replied are not listed."""
        out, last = [], {}
        for h in hops:
            if not h.get("ip"):
                continue
            g = h.get("geo") or {}
            c = {k: h[k] for k in ("ttl", "ip", "name", "asn", "as_name", "owner", "ix") if h.get(k) not in (None, "")}
            if h.get("private"):
                c["private"] = True
            v = ((h.get("place") or {}).get("value")) or {}
            if v:   # the city is the placed one: a hop put "at the previous hop" says that hop's city, not its GeoIP record's
                if v.get("city"):
                    city, cc = v["city"], v.get("cc")
                elif v.get("via") == "traceroute" and v.get("at"):
                    city, cc = last.get("city"), last.get("cc")
                else:
                    city, cc = None, v.get("cc")
            else:
                city, cc = g.get("city"), g.get("cc")
            if city:
                c["city"] = city
            if cc:
                c["cc"] = cc
            if city:
                last = {"city": city, "cc": cc}
            out.append(c)
        return out

    @staticmethod
    def placed_at(hop):
        """Where pewpath put this hop: its [lon, lat], False when it judged the hop unplaced, None when the hop carries no
        verdict (a trace not run through place_path). The verdict outranks the geo record: a hop placed "at the best prior
        hop" because no listed site is in ping range keeps its GeoIP record, which must not draw the line."""
        v = ((hop.get("place") or {}).get("value")) or {}
        if not v:
            return None
        return v["at"] if v.get("at") else False

    @staticmethod
    def full_path(hops):
        """[[lon, lat], ...] of every placed hop in order. `path` merges hops within 0.3 degrees into one dot; this is
        the line the packets actually travelled, so the map can draw and follow it leg by leg."""
        pts = []
        for h in hops:
            g = h.get("geo") or {}
            if g.get("lat") is None or (g.get("radius") or 0) >= 500 or g.get("anycast"):
                continue
            at = Lookups.placed_at(h)
            if at is False:
                continue
            p = [round(at[0], 3), round(at[1], 3)] if at else [round(g["lon"], 3), round(g["lat"], 3)]
            if not pts or abs(pts[-1][0] - p[0]) >= 0.01 or abs(pts[-1][1] - p[1]) >= 0.01:
                pts.append(p)
        return pts

    def traced_recently(self, ip, max_age=DAY):
        with self.lock:
            if ip in self.running:
                return True
        t = self.store.last_trace(ip)
        return bool(t and time.time() - t["started"] < max_age)

    RUNS_TTL = 10   # seconds a route's stored runs are served from memory
    RUNS_KEPT = 200   # routes whose runs are held

    def trace_runs(self, ip):
        """The stored runs of `ip` (store.trace_runs), served from a small cache so a pane reopened or a segment's routes asked together do
        not read the database each time."""
        now = time.time()
        with self.lock:
            hit = self._runs.get(ip)
            if hit and now - hit[0] < self.RUNS_TTL:
                return hit[1]
        runs = self.store.trace_runs(ip)
        with self.lock:
            if len(self._runs) >= self.RUNS_KEPT:
                self._runs.pop(next(iter(self._runs)))
            self._runs[ip] = (now, runs)
        return runs

    def last_trace_empty(self, ip):
        """True when the newest saved trace of `ip` has no answering hop: nothing along the way replied."""
        t = self.store.last_trace(ip)
        return bool(t and not any(h.get("ip") for h in t["hops"]))

    # ------------------------------------------------------------ BGP / peering informed path
    def _annotate_bgp(self, t):
        """Tag hops sitting on an IXP peering LAN, and label each AS boundary with the
        BGP relationship RIPEstat sees between the two networks."""
        ixs = self.ix_prefixes()
        for h in t["hops"]:
            a = valid_ip(h["ip"]) if h["ip"] else None
            if a is None:
                continue
            for net, info in ixs.get(a.version, ()):
                if a in net:
                    h["ix"] = info
                    break
        prev = None
        for h in t["hops"]:
            asn = h.get("asn")
            if not asn:
                continue
            if prev and asn != prev:
                h["rel"] = self.relationship(prev, asn)
            prev = asn

    def _ix_names(self, asn):
        pdb = (self.asn_details(asn) or {}).get("peeringdb") or {}
        return set(pdb.get("ix_names") or [x["name"] for x in pdb.get("ixs") or []])

    def relationship(self, a, b):
        """How BGP sees AS b from AS a: upstream | downstream | neighbour | not adjacent."""
        info = self.asn_details(a)
        adj = (info.get("neighbours") or {}).get("all") or {}
        typ = adj.get(str(b))
        return {"left": "upstream", "right": "downstream", "uncertain": "neighbour"}.get(typ, typ or "not adjacent")

    def ix_prefixes(self):
        """{4: [(ip_network, {name, city, country})], 6: [...]} for every IXP peering LAN (PeeringDB)."""
        if getattr(self, "_ix", None) is not None and time.time() - self._ix_at < DAY:
            return self._ix
        raw = self.store.get("ixdb", "all", DAY)
        if raw is None and not self.offline:
            try:
                ix = {x["id"]: x for x in (PeeringDB.get("ix?fields=id,name,city,country") or {}).get("data", [])}
                lans = {x["id"]: x["ix_id"] for x in (PeeringDB.get("ixlan?fields=id,ix_id") or {}).get("data", [])}
                pfx = (PeeringDB.get("ixpfx?fields=prefix,ixlan_id") or {}).get("data", [])
                raw = []
                for p in pfx:
                    x = ix.get(lans.get(p.get("ixlan_id")))
                    if x and p.get("prefix"):
                        raw.append([p["prefix"], x.get("name", ""), x.get("city", ""), x.get("country", "")])
                self.store.put("ixdb", "all", raw)
            except LookupError_:
                raw = None
        out = {4: [], 6: []}
        for prefix, name, city, country in raw or []:
            try:
                n = ipaddress.ip_network(prefix, strict=False)
            except ValueError:
                continue
            out[n.version].append((n, {"name": name, "city": city, "country": country}))
        self._ix, self._ix_at = out, time.time()
        return out

    def _owner(self, ip):
        try:
            r = self._cached("rdap", ip, 7 * DAY, lambda: self._rdap(ip)) or {}
        except LookupError_:
            return ""
        return r.get("name") or (r.get("orgs") or [""])[0] if r.get("found") else ""

    def rdns_cached(self, ip):
        if self.offline:
            return ""
        hit = self.store.get("rdns", ip, DAY)
        if hit is not None:
            return hit.get("name", "")
        name = rdns(ip)
        self.store.put("rdns", ip, {"name": name})
        return name

    # ------------------------------------------------------------ IP -> owner (RDAP) + rDNS
    def ip_info(self, ip):
        a = valid_ip(ip)
        if a is None:
            return {"error": "bad ip"}
        out = {"ip": ip, "geo": self.geo.lookup(ip), "global": netaddr.is_public(a)}
        if not netaddr.is_public(a):
            out["note"] = "private / non-routable address"
            return out
        out["asn"] = self.asn_for([ip]).get(ip)
        if self.offline:
            return out
        out["rdns"] = self.rdns_cached(ip)
        try:
            out["rdap"] = self._cached("rdap2", ip, 7 * DAY, lambda: self._rdap(ip))
        except LookupError_ as e:
            out["rdap_error"] = str(e)
        return out

    def registry_place(self, ip, cc=None):
        """Registrant postal address (ARIN/RIPE/...) -> gazetteer city. Weak: it's where the
        org that holds the block is, not necessarily where the server is."""
        if self.offline:
            return None
        try:
            rd = self._cached("rdap2", ip, 30 * DAY, lambda: self._rdap(ip))
        except LookupError_:
            return None
        adr = rd.get("address") or ""
        for line in adr.replace(",", "\n").splitlines():
            place = pewpath.city_lookup(line.strip(), cc or rd.get("country"))
            if place:
                return place
        return None

    def _rdap(self, ip):
        d = _http_json(f"https://rdap.org/ip/{urllib.parse.quote(ip)}", timeout=10)
        if not d:
            return {"found": False}
        out = {"found": True, "handle": d.get("handle"), "name": d.get("name"), "type": d.get("type"),
               "country": d.get("country"), "parent": d.get("parentHandle"),
               "range": f"{d.get('startAddress', '')} – {d.get('endAddress', '')}",
               "cidr": [f"{c.get('v4prefix') or c.get('v6prefix')}/{c.get('length')}"
                        for c in d.get("cidr0_cidrs") or []],
               "orgs": [], "abuse": [], "port43": d.get("port43")}
        for ev in d.get("events") or []:
            if ev.get("eventAction") in ("registration", "last changed"):
                out[ev["eventAction"].replace(" ", "_")] = (ev.get("eventDate") or "")[:10]
        for ent in self._entities(d):
            roles, card = ent.get("roles") or [], self._vcard(ent)
            if "abuse" in roles and card.get("email"):
                out["abuse"].append(card["email"])
            if {"registrant", "administrative"} & set(roles) and card.get("fn"):
                out["orgs"].append(card["fn"])
            if "registrant" in roles and card.get("adr") and not out.get("address"):
                out["address"] = card["adr"]
        out["orgs"] = list(dict.fromkeys(out["orgs"]))[:4]
        out["abuse"] = list(dict.fromkeys(out["abuse"]))[:3]
        return out

    def _entities(self, d, depth=0):
        for ent in d.get("entities") or []:
            yield ent
            if depth < 2:
                yield from self._entities(ent, depth + 1)

    @staticmethod
    def _vcard(ent):
        out = {}
        arr = ent.get("vcardArray")
        if isinstance(arr, list) and len(arr) > 1:
            for item in arr[1]:
                if isinstance(item, list) and len(item) >= 4 and item[0] in ("fn", "email"):
                    out.setdefault(item[0], item[3])
                elif isinstance(item, list) and len(item) >= 4 and item[0] == "adr":
                    # ARIN puts the postal address in the "label" parameter; others fill the value array
                    label = (item[1] or {}).get("label", "") if isinstance(item[1], dict) else ""
                    val = item[3] if isinstance(item[3], list) else [item[3]]
                    parts = [x for x in val if isinstance(x, str)] + [label]
                    out.setdefault("adr", "\n".join(x for x in parts if x))
        return out

    # ------------------------------------------------------------ Shodan (optional)
    def shodan(self, ip):
        """Click-to-look-up: cached for a day (an automatic lookup within the last day is reused)."""
        if not self.shodan_enabled:
            return {"error": "Shodan is disabled (start with --shodan)"}
        try:
            return shodan_mod.enrich(self.shodan_lookup(ip, DAY, origin="click"), ip)
        except LookupError_ as e:
            return {"error": f"Shodan: {e}"}

    def _shodan_mode(self):
        return "api" if self.shodan_key else "internetdb"

    def shodan_peek(self, ip, max_age):
        """The cached answer if it is younger than max_age, else None. Never touches the network."""
        if not self.shodan_enabled:
            return None
        return self.store.get(f"shodan-{self._shodan_mode()}", ip, max_age)

    def shodan_lookup(self, ip, max_age, origin="click"):
        """Cached Shodan answer for a global address, fetched if older than max_age. Only the IP is sent."""
        a = valid_ip(ip)
        if a is None or not netaddr.is_public(a):
            return {"error": "Shodan only covers public IPs"}
        mode = self._shodan_mode()
        return self._cached(f"shodan-{mode}", ip, max_age, lambda: self._shodan_fetch(ip, mode, origin))

    def _shodan_fetch(self, ip, mode, origin="click"):
        ShodanGate.wait()
        if mode == "internetdb":
            d = _http_json(f"https://internetdb.shodan.io/{urllib.parse.quote(ip)}", on_http_error=ShodanGate.on_error)
            if not d:
                return {"found": False, "mode": mode, "origin": origin}
            return {"found": True, "mode": mode, "origin": origin, "ports": d.get("ports") or [],
                    "hostnames": d.get("hostnames") or [], "tags": d.get("tags") or [], "cpes": d.get("cpes") or [],
                    "vulns": d.get("vulns") or []}
        q = urllib.parse.urlencode({"key": self.shodan_key, "minify": "true"})
        d = _http_json(f"https://api.shodan.io/shodan/host/{urllib.parse.quote(ip)}?{q}", redact=self.shodan_key,
                       on_http_error=ShodanGate.on_error)
        if not d:
            return {"found": False, "mode": mode, "origin": origin}
        return {"found": True, "mode": mode, "origin": origin, "ports": d.get("ports") or [],
                "hostnames": d.get("hostnames") or [], "tags": d.get("tags") or [],
                "vulns": sorted(d.get("vulns") or [])[:50], "org": d.get("org"),
                "isp": d.get("isp"), "os": d.get("os"), "asn": d.get("asn"),
                "last_update": (d.get("last_update") or "")[:10], "country": d.get("country_name"),
                "city": d.get("city")}

    # ------------------------------------------------------------ ASN -> peering
    def asn_details(self, asn):
        if self.offline:
            return {"error": "network lookups disabled (--offline)"}
        hit = self.store.get("asn", asn, DAY)
        if hit:
            return hit
        info = {"asn": asn, "name": self.as_names.get(asn, ""), "peeringdb": None, "neighbours": None, "errors": []}
        threads = [threading.Thread(target=self._pdb, args=(asn, info)),
                   threading.Thread(target=self._ripe, args=(asn, info))]
        for th in threads:
            th.start()
        for th in threads:
            th.join(15)
        if not info["errors"]:
            self.store.put("asn", asn, info)
        return info

    def _pdb(self, asn, info):
        try:
            d = PeeringDB.get(f"net?asn={int(asn)}&depth=2", timeout=8)
        except LookupError_ as e:
            info["errors"].append(f"PeeringDB: {e}")
            return
        nets = (d or {}).get("data") or []
        if not nets:
            info["peeringdb"] = {"found": False}
            return
        n = nets[0]
        ixs = {}
        for x in n.get("netixlan_set") or []:
            name = x.get("name") or f"IX {x.get('ix_id')}"
            e = ixs.setdefault(name, {"name": name, "speed": 0, "ports": 0})
            e["speed"] += x.get("speed") or 0
            e["ports"] += 1
        info["peeringdb"] = {
            "found": True, "id": n.get("id"), "name": n.get("name"), "aka": n.get("aka"),
            "website": n.get("website"), "type": n.get("info_type"), "scope": n.get("info_scope"),
            "traffic": n.get("info_traffic"), "ratio": n.get("info_ratio"), "policy": n.get("policy_general"),
            "prefixes4": n.get("info_prefixes4"), "prefixes6": n.get("info_prefixes6"),
            "irr_as_set": n.get("irr_as_set"),
            "ixs": sorted(ixs.values(), key=lambda e: -e["speed"])[:40],
            "ix_names": sorted(ixs),   # every exchange, for matching two networks' shared ones
            "facilities": sorted({f.get("name") for f in n.get("netfac_set") or [] if f.get("name")})[:40],
        }
        info["name"] = info["name"] or n.get("name", "")

    def _ripe(self, asn, info):
        q = urllib.parse.urlencode({"resource": f"AS{int(asn)}", "sourceapp": "pewpew"})
        try:
            d = _http_json(f"https://stat.ripe.net/data/asn-neighbours/data.json?{q}", timeout=12)
        except LookupError_ as e:
            info["errors"].append(f"RIPEstat: {e}")
            return
        ns = ((d or {}).get("data") or {}).get("neighbours") or []
        ns.sort(key=lambda n: -(n.get("power") or 0))
        top = ns[:30]
        want = [n["asn"] for n in top if n["asn"] not in self.as_names] + ([asn] if asn not in self.as_names else [])
        if want:
            try:
                for cols in cymru_bulk([f"AS{a}" for a in want]):  # AS | CC | Registry | Allocated | Name
                    if len(cols) >= 5:
                        self.as_names[int(cols[0])] = cols[4]
            except OSError:
                pass
        info["name"] = info["name"] or self.as_names.get(asn, "")
        info["neighbours"] = {
            "all": {str(n["asn"]): n.get("type") for n in ns},
            "total": len(ns),
            "left": sum(1 for n in ns if n.get("type") == "left"),
            "right": sum(1 for n in ns if n.get("type") == "right"),
            "top": [{"asn": n["asn"], "type": n.get("type"), "power": n.get("power"),
                     "name": self.as_names.get(n["asn"], "")} for n in top],
        }
