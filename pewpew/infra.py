"""Internet infrastructure overlay: submarine cables, IXPs and big interconnection facilities.

Sources (fetched at runtime by refresh.py, raw rows cached in SQLite for a week, never bundled with pewpew):
  TeleGeography Submarine Cable Map   https://www.submarinecablemap.com  (CC BY-NC-SA 3.0; attribution shown in the UI)
  PeeringDB                           https://www.peeringdb.com          (IXPs, facilities, member counts)

The result is compacted for the browser:
  cables:     [{name, color, lines: [[[lon, lat], ...], ...]}]   coordinates rounded to 0.01 degrees
  landings:   [[lon, lat, name], ...]
  ixps:       [{name, city, cc, lon, lat, nets, url}]             exchanges with >= MIN_IX_NETS members
  facilities: [{name, city, cc, lon, lat, nets, ixs, url}]        the TOP_FACILITIES busiest carrier hotels (by networks present)
"""
import json
import urllib.error
import urllib.request

from . import lookups, refresh

UA = "pewpew (+https://github.com/worldwise001/pewpew-map)"
WEEK = 7 * 86400
MIN_IX_NETS = 25
TOP_FACILITIES = 2000

URLS = {
    "cables": "https://www.submarinecablemap.com/api/v3/cable/cable-geo.json",
    "landings": "https://www.submarinecablemap.com/api/v3/landing-point/landing-point-geo.json",
    "fac": "peeringdb:fac?fields=id,name,city,country,latitude,longitude,net_count,ix_count",
    "ix": "peeringdb:ix?fields=id,name,city,country,net_count",
    "ixfac": "peeringdb:ixfac?fields=ix_id,fac_id",
}
ATTRIBUTION = ("Submarine cables: TeleGeography Submarine Cable Map (CC BY-NC-SA 3.0). "
               "IXPs and facilities: PeeringDB.")


def _get(url, timeout=60):
    if url.startswith("peeringdb:"):  # shared, rate-limit-aware client
        return lookups.PeeringDB.get(url.split(":", 1)[1], timeout)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def _line(coords):
    out = []
    for lon, lat, *_ in coords:
        p = [round(lon, 2), round(lat, 2)]
        if not out or out[-1] != p:
            out.append(p)
    return out


def compact(raw):
    cables = []
    for f in (raw.get("cables") or {}).get("features") or []:
        g, p = f.get("geometry") or {}, f.get("properties") or {}
        lines = g.get("coordinates") or []
        if g.get("type") == "LineString":
            lines = [lines]
        lines = [x for x in (_line(c) for c in lines) if len(x) >= 2]
        if lines:
            cables.append({"name": p.get("name", ""), "color": p.get("color") or "#38bdf8", "lines": lines})
    landings = []
    for f in (raw.get("landings") or {}).get("features") or []:
        c = (f.get("geometry") or {}).get("coordinates")
        if c:
            landings.append([round(c[0], 2), round(c[1], 2), (f.get("properties") or {}).get("name", "")])
    facs = {f["id"]: f for f in (raw.get("fac") or {}).get("data") or [] if f.get("latitude") is not None}
    ix_facs = {}
    for x in (raw.get("ixfac") or {}).get("data") or []:
        if x.get("fac_id") in facs:
            ix_facs.setdefault(x["ix_id"], []).append(facs[x["fac_id"]])
    ixps = []
    for ix in (raw.get("ix") or {}).get("data") or []:
        where = ix_facs.get(ix["id"])
        if not where or (ix.get("net_count") or 0) < MIN_IX_NETS:
            continue
        main = max(where, key=lambda f: f.get("net_count") or 0)  # the exchange's busiest site
        ixps.append({"name": ix["name"], "city": ix.get("city", ""), "cc": ix.get("country", ""),
                     "lon": round(main["longitude"], 3), "lat": round(main["latitude"], 3), "nets": ix["net_count"],
                     "url": f"https://www.peeringdb.com/ix/{ix['id']}"})
    top = sorted(facs.values(), key=lambda f: -(f.get("net_count") or 0))[:TOP_FACILITIES]
    facilities = [{"name": f["name"], "city": f.get("city", ""), "cc": f.get("country", ""),
                   "lon": round(f["longitude"], 3), "lat": round(f["latitude"], 3), "nets": f.get("net_count") or 0,
                   "ixs": f.get("ix_count") or 0, "url": f"https://www.peeringdb.com/fac/{f['id']}"} for f in top]
    return {"cables": cables, "landings": landings, "ixps": sorted(ixps, key=lambda x: -x["nets"]),
            "facilities": facilities, "attribution": ATTRIBUTION}


def fetch():
    """Raw payload {cables, landings, fac, ix, ixfac}. Any failure raises: half an overlay is not worth a week."""
    raw = {}
    for k, url in URLS.items():
        try:
            raw[k] = _get(url)
        except (urllib.error.URLError, OSError, ValueError, lookups.LookupError_) as e:
            raise ValueError(f"{k}: {getattr(e, 'reason', e)}") from e
    return raw


SOURCE = refresh.Source("infra", WEEK, fetch, compact, version=3,
                        note="TeleGeography Submarine Cable Map and PeeringDB (fac, ix, ixfac)")


def payload(refresher):
    built = refresher.get(SOURCE.name) if refresher else None
    if built is not None:
        return built
    st = next((x for x in refresher.status() if x["name"] == SOURCE.name), None) if refresher else None
    return {"cables": [], "landings": [], "ixps": [], "facilities": [], "attribution": ATTRIBUTION,
            **({"loading": not refresher.offline, "errors": {"infra": st["error"]} if st and st["error"] else {}} if refresher else {})}
