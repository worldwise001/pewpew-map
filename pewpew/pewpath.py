"""pewpath: inferences about a traceroute path, as pure functions over its hop list (no network, no I/O).

A hop is a dict as stored with a trace: ttl, ip, name, rtt, asn, geo, and the annotations lookups.py adds
(`ix` when the address is on an IXP peering LAN). This module only reads and annotates those dicts.

  refine_hop_geo       place a hop from its router name or the exchange it sits on, when GeoIP is only coarse
  annotate_shared_ixs  at an AS boundary, name the exchanges both networks are members of (a hint, not proof)
  placed_path          the located hops of a trace as map points, and how many hops follow the last one
"""
from . import geohint

# GeoIP fixes from these sources are authoritative: a router name does not override them
TRUSTED_SRC = ("hint", "cloud")


def refine_hop_geo(hop):
    """GeoIP often only knows a router's country (or its owner's HQ). Router names usually say
    where they are (yto20, sttlwa01, frankfurt): use that when GeoIP has no city, or when a name that
    stands on its own (numbered site code, CLLI, city word) puts the router somewhere GeoIP does not."""
    g = hop.get("geo") or {}
    ix = hop.get("ix")
    if ix and not hop.get("geo_src") and (geohint.is_coarse(g) or g.get("anycast")):
        # an address on an exchange's peering LAN is a router port at the exchange, wherever its owner is registered
        place = geohint.city_lookup(ix.get("city"), ix.get("country"))
        if place:
            hop["geo"] = dict(g, lat=place["lat"], lon=place["lon"], radius=50, city=place["city"], cc=place["cc"])
            hop["geo"].pop("anycast", None)
            hop["geo_src"] = "ix"
            return hop
    if hop.get("geo_src") or not hop.get("name"):
        hop.setdefault("geo_src", "geoip")
        return hop
    if not (geohint.is_coarse(g) or g.get("anycast")):
        # a precise-looking fix is often the owner's registered address (a backbone router "in Florida"
        # named tor2): believe a strong name over it, unless the fix comes from a trusted source
        place, how = geohint.from_hostname(hop["name"])
        if place and g.get("loc_src") not in TRUSTED_SRC and geohint.contradicts(g, place):
            hop["geo"] = dict(g, lat=place["lat"], lon=place["lon"], radius=50, city=place["city"], cc=place["cc"])
            hop["geo_src"] = how
        else:
            hop["geo_src"] = "geoip"
        return hop
    # a coarse fix's country is often the registrant's, not the router's: only trust it to
    # confirm weak (short-code) matches, strong ones (CLLI, numbered IATA, city names) stand alone
    place, how = geohint.from_hostname(hop["name"])
    if place is None and g.get("cc"):
        place, how = geohint.from_hostname(hop["name"], g["cc"])
    if place:
        hop["geo"] = dict(g, lat=place["lat"], lon=place["lon"], radius=50, city=place["city"], cc=place["cc"])
        hop["geo"].pop("anycast", None)
        hop["geo_src"] = how
    else:
        hop["geo_src"] = "geoip"
    return hop


def annotate_shared_ixs(hops, ix_names):
    """At each AS boundary with no hop on an IXP peering LAN between the two networks, set `ix_guess` to the
    exchanges both are members of. It is only a hint: the two may peer privately or at another exchange.

    ix_names(asn) -> set of exchange names that network is a member of.
    """
    prev, lan = None, False
    for h in hops:
        if h.get("ix"):
            lan = True
        asn = h.get("asn")
        if not asn:
            continue
        if prev and asn != prev and not lan:
            common = sorted(ix_names(prev) & ix_names(asn))
            if common:
                h["ix_guess"] = common[:40]
        lan = False   # only an exchange hop *between* two networks' hops counts
        prev = asn
    return hops


def placed_path(hops):
    """{path: [[lon, lat], ...], hops: [[hop, ...], ...], tail: n} for the hops we could place, or None.

    Country-level fixes are centroids, not router locations, so they are skipped. Hops in one place share a
    point. `tail` counts the hops after the last placed one: few means the target is close to that point.
    """
    pts, info, last_placed = [], [], -1
    for n, h in enumerate(hops):
        refine_hop_geo(h)  # traces saved before hints existed get them too
        g = h.get("geo") or {}
        if g.get("lat") is None or (g.get("radius") or 0) >= 500 or g.get("anycast"):
            continue
        p = [round(g["lon"], 3), round(g["lat"], 3)]
        hop = {"ttl": h.get("ttl"), "ip": h.get("ip"), "name": h.get("name", ""), "rtt": h.get("rtt"),
               "asn": h.get("asn"), "as_name": h.get("as_name") or h.get("owner", ""),
               "city": g.get("city", ""), "cc": g.get("cc", ""), "geo_src": h.get("geo_src", "geoip"),
               "ix": (h.get("ix") or {}).get("name")}
        last_placed = n
        if pts and abs(pts[-1][0] - p[0]) < 0.3 and abs(pts[-1][1] - p[1]) < 0.3:
            info[-1].append(hop)  # same place as the previous hop: one dot, several routers
            continue
        pts.append(p)
        info.append([hop])
    if not pts:
        return None
    return {"path": pts, "hops": info, "tail": len(hops) - 1 - last_placed}
