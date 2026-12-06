"""Where big compute, service and CDN providers have a presence: which datacenters could their hosts be in.

Source (fetched at runtime, cached in SQLite for a month, never bundled with pewpew):
  PeeringDB  https://www.peeringdb.com  `netfac` (a network is present in a facility) joined to `fac`
             (name, city, country, coordinates), through the shared rate-limited `lookups.PeeringDB` client.

This is a *candidate list*, not a location. PeeringDB lists the facilities where a network has chosen to peer, which
is not every site it runs hosts in (hyperscalers also run private campuses that never appear), and nothing here says
which facility a given IP is in. Treat it as "these are places this provider is known to be", e.g. to bound an
RTT-limited guess or to explain a GeoIP hint, never as a precise placement.

The result is compacted for the browser (and for pewpath-style inference later):
  {asn: {name, facilities: [{name, city, cc, lat, lon, url}]}}   facilities sorted by name, coordinates rounded to 0.001

PROVIDERS below is the curated list. Add an ASN there (name is how pewpew shows it) to cover another provider.
"""
import threading
import time
import urllib.error

from . import lookups

WEEK = 7 * 86400
TTL = 30 * 86400  # facility presence changes slowly; a month keeps the PeeringDB load negligible
KEY = "v1"
CHUNK = 500  # facility ids per `fac` request: few calls (anonymous PeeringDB throttles hard), URLs under ~4 KB
ATTRIBUTION = "Provider facilities: PeeringDB."

PROVIDERS = {
    16509: "Amazon (AWS)",
    14618: "Amazon (AWS, us-east-1)",
    15169: "Google",
    396982: "Google Cloud",
    8075: "Microsoft",
    8068: "Microsoft (Azure)",
    31898: "Oracle Cloud",
    13335: "Cloudflare",
    54113: "Fastly",
    20940: "Akamai",
    16625: "Akamai",
    63949: "Akamai Connected Cloud (Linode)",
    14061: "DigitalOcean",
    16276: "OVHcloud",
    24940: "Hetzner",
}


def _data(resp):
    return (resp or {}).get("data") or []


def compact(netfac, fac, providers=None):
    """netfac rows [{local_asn, fac_id}] + fac rows -> {asn: {name, facilities}} (asn keys are strings, like JSON)."""
    providers = PROVIDERS if providers is None else providers
    facs = {f["id"]: f for f in fac if f.get("latitude") is not None and f.get("longitude") is not None}
    seen = {}
    for r in netfac:
        asn, fid = r.get("local_asn"), r.get("fac_id")
        if asn in providers and fid in facs:
            seen.setdefault(asn, set()).add(fid)
    out = {}
    for asn, ids in seen.items():
        rows = []
        for i in ids:
            f = facs[i]
            rows.append({"name": f.get("name", ""), "city": f.get("city", ""), "cc": f.get("country", ""),
                         "lat": round(f["latitude"], 3), "lon": round(f["longitude"], 3),
                         "url": f"https://www.peeringdb.com/fac/{i}"})
        out[str(asn)] = {"name": providers[asn], "facilities": sorted(rows, key=lambda x: (x["name"], x["url"]))}
    return out


def fetch(providers=None):
    """Two kinds of PeeringDB call: one batched `netfac`, then `fac` in id chunks. Raises on any failure."""
    asns = sorted(PROVIDERS if providers is None else providers)
    netfac = _data(lookups.PeeringDB.get("netfac?local_asn__in=" + ",".join(map(str, asns)) + "&fields=local_asn,fac_id"))
    ids = sorted({r["fac_id"] for r in netfac if r.get("fac_id") is not None})
    fac = []
    for i in range(0, len(ids), CHUNK):
        part = ",".join(map(str, ids[i:i + CHUNK]))
        fac += _data(lookups.PeeringDB.get(f"fac?id__in={part}&fields=id,name,city,country,latitude,longitude"))
    return compact(netfac, fac, providers)


class Providers:
    def __init__(self, store=None, offline=False):
        self.store, self.offline = store, offline
        self.data, self.errors = None, {}
        self.lock = threading.Lock()

    def load(self):
        if self.offline:
            return None
        cached = self.store.get("providers", KEY, TTL) if self.store else None
        if cached is None:
            self.errors = {}
            try:
                cached = fetch()
            except (urllib.error.URLError, OSError, ValueError, KeyError, lookups.LookupError_) as e:
                self.errors["peeringdb"] = str(getattr(e, "reason", e))
                return None
            if not cached:  # an empty answer is more likely a hiccup than the truth; don't cache it for a month
                self.errors["peeringdb"] = "no facilities returned"
                return None
            if self.store:
                self.store.put("providers", KEY, cached)
        with self.lock:
            self.data = cached
        return cached

    def get(self):
        with self.lock:
            data = self.data
        return {"providers": data or {}, "attribution": ATTRIBUTION,
                **({} if data is not None else {"loading": not self.offline, "errors": self.errors})}

    def run(self, every=WEEK, retry=3600):
        """Background refresh: re-checks weekly (a no-op while the cache is fresh), retries hourly after a failure."""
        while True:
            try:
                self.load()
            except Exception as e:  # an overlay must never take the server down
                self.errors["load"] = str(e)
            time.sleep(retry if self.errors else every)
