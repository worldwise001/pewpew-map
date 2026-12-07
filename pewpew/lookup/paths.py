"""Lookups over saved routes: placing a path's hops (pewpath), the routes the map draws, the chain and full path of a
run, the stored runs of one route and the round-trip history. A mixin of lookups.Lookups."""
import time

import pewpath

from ..geoip import geo as geo_mod
from ..packets import netaddr
from .net import DAY, valid_ip


class PathMixin:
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
        from the record: the line then went to the registry address (an ISP's hops, to its registrant's city) the placement had rejected.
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
            at = PathMixin.placed_at(h)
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
