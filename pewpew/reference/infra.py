"""Internet infrastructure overlay: submarine cables, cable landing areas, IXPs and big interconnection facilities.

Sources (fetched at runtime by refresh.py, raw rows cached in SQLite, never bundled with pewpew):
  TeleGeography Submarine Cable Map   https://www.submarinecablemap.com  (terms: see docs/privacy.md; attribution shown in the UI)
    "cables" source, refreshed yearly (cables change rarely): cable-geo and landing-point-geo, two requests.
    "cable-details" source, OPT-IN (--cable-details): one request per cable, for exact landing links, RFS year, length,
    owners. A slow, resumable, polite crawl; see crawl().
  PeeringDB                           https://www.peeringdb.com          (IXPs, facilities, member counts), weekly

The result is compacted for the browser:
  cables:       [{id, ci, name, color, lines: [[[lon, lat], ...], ...]}]   coordinates rounded to 0.01 degrees; ci indexes cable_info
  cable_info:   [{id, name, (rfs, len, owners, planned, exact)}]           one per cable id; the optional keys need --cable-details
  landings:     [{id, name, lon, lat, cables: [ci, ...]}]                  landing AREAS (a town, not a station)
  ixps:         [{name, city, cc, lon, lat, nets, url}]                    exchanges with >= MIN_IX_NETS members
  facilities:   [{name, city, cc, lon, lat, nets, ixs, url}]               the TOP_FACILITIES busiest carrier hotels (by networks present)

Which cables land where is, by default, APPROXIMATE: a cable is linked to the landing point nearest each end of its
route, when one lies within MATCH_KM. The public cable-geo file carries no landing ids. With --cable-details the exact
list from TeleGeography replaces the guess for every cable that was fetched.
"""
import json
import math
import random
import time
import urllib.error
import urllib.request

from ..lookup import lookups
from . import refresh

UA = "pewpew (+https://github.com/worldwise001/pewpew-map)"
MIN_IX_NETS = 25
TOP_FACILITIES = 2000
MATCH_KM = 5.0                 # a cable end this close to a landing point counts as landing there (approximate link)
CABLES_TTL = 365 * 86400       # the cable network changes a few times a year; the data is refreshed once a year
CRAWL_CHUNK = 40               # cables per scheduler run: 714 cables take ~18 runs, spread over about a day
CRAWL_PAUSE = (1.0, 2.0)       # seconds between two requests (never faster than 1 per second)
CRAWL_DELAY = (1800, 5400)     # seconds between runs
API = "https://www.submarinecablemap.com/api/v3/"
SITE = "https://www.submarinecablemap.com/"

URLS_CABLES = {
    "cables": API + "cable/cable-geo.json",
    "landings": API + "landing-point/landing-point-geo.json",
}
URLS_PEERING = {
    "fac": "peeringdb:fac?fields=id,name,city,country,latitude,longitude,net_count,ix_count",
    "ix": "peeringdb:ix?fields=id,name,city,country,net_count",
    "ixfac": "peeringdb:ixfac?fields=ix_id,fac_id",
}
URLS = {**URLS_CABLES, **URLS_PEERING}
ATTRIBUTION = ("Submarine cables and landing areas: TeleGeography Submarine Cable Map (submarinecablemap.com). "
               "IXPs and facilities: PeeringDB.")


def _get(url, timeout=60):
    if url.startswith("peeringdb:"):  # shared, rate-limit-aware client
        return lookups.PeeringDB.get(url.split(":", 1)[1], timeout)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def _fetch_all(urls):
    raw = {}
    for k, url in urls.items():
        try:
            raw[k] = _get(url)
        except (urllib.error.URLError, OSError, ValueError, lookups.LookupError_) as e:
            raise ValueError(f"{k}: {getattr(e, 'reason', e)}") from e
    return raw


def fetch_cables():
    """Raw {cables, landings}. Any failure raises: half an overlay is not worth a year."""
    return _fetch_all(URLS_CABLES)


def fetch_peering():
    """Raw {fac, ix, ixfac}."""
    return _fetch_all(URLS_PEERING)


def fetch():
    """Everything the combined overlay needs (cables, landings, fac, ix, ixfac) in one raw payload."""
    return {**fetch_cables(), **fetch_peering()}


def _line(coords):
    out = []
    for lon, lat, *_ in coords:
        p = [round(lon, 2), round(lat, 2)]
        if not out or out[-1] != p:
            out.append(p)
    return out


def _km(a, b):
    """Great-circle km between two [lon, lat] points."""
    la1, la2 = math.radians(a[1]), math.radians(b[1])
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(math.radians(b[0] - a[0]) / 2) ** 2
    return 12742 * math.asin(min(1.0, math.sqrt(h)))


def _geo_lines(g):
    lines = g.get("coordinates") or []
    return [lines] if g.get("type") == "LineString" else lines


def _landing_grid(landings):
    """1-degree grid of the landing points, for nearest-landing lookups: {(ilon, ilat): [landing, ...]}."""
    grid = {}
    for L in landings:
        grid.setdefault((math.floor(L["lon"]), math.floor(L["lat"])), []).append(L)
    return grid


def _nearest_landing(grid, p, max_km):
    best, bd = None, max_km
    cx, cy = math.floor(p[0]), math.floor(p[1])
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for L in grid.get((((cx + dx + 180) % 360) - 180, cy + dy), ()):
                d = _km(p, [L["lon"], L["lat"]])
                if d <= bd:
                    best, bd = L, d
    return best


def compact_cables(raw):
    """Cable lines, per-cable info and landing areas, with the APPROXIMATE cable-to-landing links (see module doc)."""
    cables, info, index = [], [], {}
    ends = {}   # cable id -> [[lon, lat], ...] route ends
    for n, f in enumerate((raw.get("cables") or {}).get("features") or []):
        g, p = f.get("geometry") or {}, f.get("properties") or {}
        lines = [x for x in (_line(c) for c in _geo_lines(g)) if len(x) >= 2]
        if not lines:
            continue
        cid = p.get("id") or p.get("name") or f"cable-{n}"
        if cid not in index:
            index[cid] = len(info)
            info.append({"id": cid, "name": p.get("name", "")})
        cables.append({"id": cid, "ci": index[cid], "name": p.get("name", ""), "color": p.get("color") or "#38bdf8", "lines": lines})
        for c in _geo_lines(g):
            if len(c) >= 2:
                ends.setdefault(cid, []).extend([c[0][:2], c[-1][:2]])
    landings = []
    for f in (raw.get("landings") or {}).get("features") or []:
        c, p = (f.get("geometry") or {}).get("coordinates"), f.get("properties") or {}
        if c and not p.get("is_tbd"):
            landings.append({"id": p.get("id") or p.get("name", ""), "name": p.get("name", ""),
                             "lon": round(c[0], 2), "lat": round(c[1], 2), "cables": []})
    grid = _landing_grid(landings)
    for cid, pts in ends.items():
        for pt in pts:
            L = _nearest_landing(grid, pt, MATCH_KM)
            if L is not None and index[cid] not in L["cables"]:
                L["cables"].append(index[cid])
    for L in landings:
        L["cables"].sort()
    return {"cables": cables, "cable_info": info, "landings": landings}


def compact_peering(raw):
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
    return {"ixps": sorted(ixps, key=lambda x: -x["nets"]), "facilities": facilities}


def compact(raw):
    """The whole overlay from one raw payload {cables, landings, fac, ix, ixfac} (what payload() assembles from the sources)."""
    return {**compact_cables(raw), **compact_peering(raw), "attribution": ATTRIBUTION}


# ---- opt-in exact details: one request per cable, slow and resumable
def _length_km(s):
    digits = "".join(ch for ch in str(s or "").split("km")[0] if ch.isdigit() or ch == ".")
    try:
        return int(float(digits)) if digits else None
    except ValueError:
        return None


def _trim(c):
    """What we keep of one cable/{id}.json: only the fields the panel shows and the landing ids."""
    return {"len": _length_km(c.get("length")), "rfs": c.get("rfs_year"), "planned": bool(c.get("is_planned")),
            "owners": str(c.get("owners") or "")[:160],
            "landings": [x["id"] for x in c.get("landing_points") or [] if isinstance(x, dict) and x.get("id") and not x.get("is_tbd")]}


def crawl(store, get=_get, sleep=time.sleep, rng=random, chunk=CRAWL_CHUNK):
    """One scheduler run of the exact-details crawl. Fetches up to `chunk` cables, at most one request per second
    (jittered 1-2 s), saves progress in SQLite after every cable (a kill loses at most the one in flight), stops at the
    first error (a 429 or 5xx included: the scheduler backs off) and raises refresh.Partial until every cable is done."""
    prog = (store.get("cable-crawl", "progress", float("inf")) if store else None) or {}
    prog.pop("_fetched", None)
    done, ids = prog.get("done") or {}, prog.get("ids") or []
    try:
        if not ids:
            ids = [c["id"] for c in get(API + "cable/all.json") if isinstance(c, dict) and c.get("id")]
            sleep(rng.uniform(*CRAWL_PAUSE))
        todo = [i for i in ids if i not in done][:chunk]
        for i in todo:
            done[i] = _trim(get(API + f"cable/{i}.json"))
            if store:
                store.put("cable-crawl", "progress", {"ids": ids, "done": done})
            sleep(rng.uniform(*CRAWL_PAUSE))
    except (urllib.error.URLError, OSError, ValueError, TypeError, KeyError) as e:
        if store and ids:
            store.put("cable-crawl", "progress", {"ids": ids, "done": done})
        raise ValueError(f"cable details: {getattr(e, 'reason', e)} ({len(done)}/{len(ids)} done)") from e
    if len(done) < len(ids):
        raise refresh.Partial(f"crawling cable details: {len(done)}/{len(ids)}", rng.uniform(*CRAWL_DELAY))
    if store:
        store.put("cable-crawl", "progress", {})
    return {"cables": done}


def build_details(raw):
    return dict((raw or {}).get("cables") or {})


def merge(base, details):
    """The overlay with exact cable details applied: for every cable in `details` the approximate landing links are
    replaced by TeleGeography's list, and cable_info gains rfs, len, owners, planned and exact. Returns a new dict."""
    if not details:
        return base
    info = [dict(i) for i in base["cable_info"]]
    by_id = {i["id"]: n for n, i in enumerate(info)}
    exact = {}
    for cid, d in details.items():
        n = by_id.get(cid)
        if n is None:
            continue
        info[n].update({k: d[k] for k in ("rfs", "len", "owners") if d.get(k) not in (None, "")}, planned=d.get("planned", False), exact=True)
        exact[n] = set(d.get("landings") or [])
    landings = []
    for L in base["landings"]:
        keep = [c for c in L["cables"] if c not in exact]
        add = [n for n, ids in exact.items() if L["id"] in ids]
        landings.append({**L, "cables": sorted(set(keep + add))})
    return {**base, "cable_info": info, "landings": landings}


SOURCE_CABLES = refresh.Source("cables", fetch_cables, compact_cables, ttl=CABLES_TTL, version=1,
                               note="TeleGeography Submarine Cable Map: cable routes and landing points (2 requests, yearly)")
SOURCE = refresh.Source("infra", fetch_peering, compact_peering, version=4,
                        note="PeeringDB (fac, ix, ixfac)")


def details_source(store):
    """The opt-in exact-details source (--cable-details): needs the store for its crawl checkpoint."""
    return refresh.Source("cable-details", lambda: crawl(store), build_details, ttl=CABLES_TTL, version=1,
                          note="TeleGeography Submarine Cable Map: one request per cable, 1-2 s apart, spread over about a day, yearly")


SOURCES = [SOURCE_CABLES, SOURCE]
_merged = {}


def payload(refresher):
    if not refresher:
        return _empty()
    cab, peer = refresher.get(SOURCE_CABLES.name), refresher.get(SOURCE.name)
    if cab is None and peer is None:
        errs = {s["name"]: s["error"] for s in refresher.status() if s["name"] in (SOURCE_CABLES.name, SOURCE.name) and s["error"]}
        return {**_empty(), "loading": not refresher.offline, "errors": errs}
    det = refresher.get("cable-details")
    base = {**_empty(), **(cab or {}), **(peer or {})}
    key = (id(cab), id(peer), id(det))
    if _merged.get("key") != key:
        out = merge(base, det)
        out["landings"] = [L for L in out["landings"] if L["cables"]]   # a landing area no cable reaches isn't worth drawing
        _merged.update(key=key, ref=(cab, peer, det), out=out)   # ref keeps the objects alive so ids stay unique
    out = dict(_merged["out"])
    st = {s["name"]: s for s in refresher.status()}
    out["fetched_at"] = {n: st[n]["fetched_at"] for n in (SOURCE_CABLES.name, SOURCE.name, "cable-details") if n in st}
    out["partial"] = [n for n in (SOURCE_CABLES.name, SOURCE.name) if refresher.get(n) is None]
    return out


def _empty():
    return {"cables": [], "cable_info": [], "landings": [], "ixps": [], "facilities": [], "attribution": ATTRIBUTION}
