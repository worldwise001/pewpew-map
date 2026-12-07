"""Routes about places: where hosts are put (pewpath), the city gazetteer, the PoPs that serve this network, the search
box's place search, and the cables and exchanges drawn on the map. A mixin of server.Handler."""
import json

import pewpath

from ..cli import fine_asns
from ..reference import infra, pops


def cities_payload():
    """[[city, lon, lat, iata, icao, cc], ...] from pewpath's gazetteer. The airport codes come with pewpath 0.4.2 and later;
    with an older one they are empty strings and the map labels show the city alone."""
    places = getattr(pewpath, "places", None)
    return [[c["city"], c["lon"], c["lat"], c.get("iata", ""), c.get("icao", ""), c.get("cc", "")] for c in places()] if places else []


PLACEMENT_BATCH = 60   # hosts per /api/placement request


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


class PlaceRoutes:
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

    def get_search_places(self, q):   # hops by where the rules put them, for the search box (read-only, capped)
        st = self.state
        vias = [v for v in q.get("via", "").split(",") if v][:8]
        return self._json({"places": st.store.search_places(q.get("q", "")[:60], vias, q.get("probable") == "1")})

    def get_infra(self, q):
        return self._json(infra.payload(self.refresher))

    def get_cities(self, q):
        return self._json({"cities": cities_payload()})

    def get_placement(self, q):   # q = JSON [[ip, rtt_ms|null, [lon, lat]|null], ...], plus the user's own home
        return self._json(self._placement(q))

    def get_pops(self, q):
        lk = self.lookups
        return self._json({"pops": self.pops.get() if self.pops else {}, "asn": pops.ASN_PROVIDER,
                           "me": self.pops.whereami() if self.pops else None,
                           "fine_asns": sorted(fine_asns(lk.hints))})
