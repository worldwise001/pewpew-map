"""Which CDN / anycast PoP serves *you*? (stdlib only)

Anycast addresses (Cloudflare, Fastly, public resolvers, ...) have no single location: you reach
the PoP nearest you. Several CDNs say which PoP answered, as an airport code:

  Cloudflare   GET  https://1.1.1.1/cdn-cgi/trace      -> "colo=YYZ"
  Fastly       HEAD https://www.fastly.com/            -> "x-served-by: cache-yyz4521-YYZ"
  CloudFront   HEAD https://aws.amazon.com/            -> "x-amz-cf-pop: YTO50-P1"

The code is mapped to a city via geohint's gazetteer. Probes run in the background every
hour and never when pewpew is --offline.
"""
import re
import threading
import time
import urllib.error
import urllib.request

from pewpath import geohint

UA = "pewpew (+https://github.com/worldwise001/pewpew-map)"

# provider -> how to probe it
PROBES = {
    "cloudflare": ("GET", "https://1.1.1.1/cdn-cgi/trace", lambda body, hdr: _m(r"^colo=([A-Z]{3})", body)),
    "fastly": ("HEAD", "https://www.fastly.com/", lambda body, hdr: _m(r"-([A-Z]{3})$", (hdr.get("x-served-by") or "").split(",")[-1].strip())),
    "cloudfront": ("HEAD", "https://aws.amazon.com/", lambda body, hdr: _m(r"^([A-Z]{3})", hdr.get("x-amz-cf-pop") or "")),
}

# ASN -> provider, for hosts whose ASN we know but whose address isn't in geo.ANYCAST_NETS
ASN_PROVIDER = {13335: "cloudflare", 209242: "cloudflare", 54113: "fastly"}  # CloudFront: by range (cloud.py)


def _m(pat, text):
    m = re.search(pat, text or "", re.M)
    return m.group(1) if m else None


def probe(provider, timeout=6):
    method, url, parse = PROBES[provider]
    req = urllib.request.Request(url, method=method, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read(4096).decode("utf-8", "replace") if method == "GET" else ""
            hdr = {k.lower(): v for k, v in r.headers.items()}
    except urllib.error.HTTPError as e:  # a 403/404 still carries the PoP header
        body, hdr = "", {k.lower(): v for k, v in (e.headers or {}).items()}
    except (urllib.error.URLError, OSError, ValueError) as e:
        return {"provider": provider, "error": str(getattr(e, "reason", e))}
    code = parse(body, hdr)
    out = {"provider": provider, "code": code, "at": time.time()}
    my_ip = _m(r"^ip=(\S+)", body)
    if my_ip:
        out["my_ip"] = my_ip  # used to geolocate home; /api/pops never sends it (the home panel shows it through wan_ip)
    place = geohint.IATA.get((code or "").lower())
    if place:
        out.update(city=place["city"], cc=place["cc"], lat=place["lat"], lon=place["lon"])
    return out


class PopFinder:
    def __init__(self, every=3600, geo=None):
        self.every = every
        self.geo = geo
        self.pops = {}
        self.me = None
        self.lock = threading.Lock()

    def poll_once(self):
        for p in PROBES:
            r = probe(p)
            with self.lock:
                if r.get("code") or p not in self.pops:
                    self.pops[p] = r
        self._locate_me()

    def _locate_me(self):
        """Rough home location for the map: GeoIP of our public IP if it knows the city,
        else the city of the nearest CDN PoP (which is usually within a few hundred km)."""
        with self.lock:
            pops = dict(self.pops)
        ip = next((r["my_ip"] for r in pops.values() if r.get("my_ip")), None)
        if ip and self.geo:
            g = self.geo.lookup(ip)
            if not geohint.is_coarse(g) and not g.get("anycast"):
                me = {"lat": g["lat"], "lon": g["lon"], "city": g.get("city", ""), "src": "public IP"}
                with self.lock:
                    self.me = me
                return
        pop = next((r for r in pops.values() if r.get("lat") is not None), None)
        if pop:
            with self.lock:
                self.me = {"lat": pop["lat"], "lon": pop["lon"], "city": pop["city"],
                           "src": f"{pop['provider']} PoP"}

    def run(self):
        while True:
            self.poll_once()
            time.sleep(self.every)

    def get(self):
        with self.lock:
            return {k: {f: x for f, x in v.items() if f != "my_ip"} for k, v in self.pops.items()}

    def wan_ip(self):
        """Our public (internet-facing) address as a CDN's trace page saw it, or None. Shown only in the home panel, never in /api/pops."""
        with self.lock:
            return next((r["my_ip"] for r in self.pops.values() if r.get("my_ip")), None)

    def whereami(self):
        with self.lock:
            return dict(self.me) if self.me else None
