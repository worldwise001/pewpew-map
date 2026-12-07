"""Minimal pure-Python MaxMind DB (.mmdb) reader + pewpew's Geo resolver (stdlib only).

Implements the MaxMind DB format spec (https://maxmind.github.io/MaxMind-DB/):
binary search tree with 24/28/32-bit records, then a typed data section.
Used for GeoLite2-City (location) and GeoLite2-ASN (network owner), and for IPinfo's MMDB files, whose flat
records `ipinfo_city` / `ipinfo_asn` turn into the same shape (https://ipinfo.io/developers/database-types).
"""
import glob
import ipaddress
import mmap
import os
import struct
import threading

import pewpath
from pewpath.geohint import distance_km

from . import cloud as cloud_mod

META_MARKER = b"\xab\xcd\xefMaxMind.com"


# Well-known anycast ranges (public resolvers and big CDN edges). GeoIP has no city for
# these, only the registry's country, which says nothing about which PoP answers you.
ANYCAST = {
    "cloudflare": ("1.1.1.0/24", "1.0.0.0/24", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13",
                   "162.158.0.0/15", "188.114.96.0/20", "141.101.64.0/18", "108.162.192.0/18",
                   "173.245.48.0/20", "198.41.128.0/17", "190.93.240.0/20", "197.234.240.0/22",
                   "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "131.0.72.0/22", "2606:4700::/32",
                   "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"),
    "google-dns": ("8.8.8.0/24", "8.8.4.0/24", "2001:4860:4860::/48"),
    "quad9": ("9.9.9.0/24", "149.112.112.0/24", "2620:fe::/48"),
    "opendns": ("208.67.222.0/24", "208.67.220.0/24"),
    "fastly": ("151.101.0.0/16", "199.232.0.0/16", "2a04:4e40::/32"),
    "root-dns": ("192.5.5.0/24", "199.7.83.0/24", "192.33.4.0/24", "198.41.0.0/24"),
}
ANYCAST_NETS = [(ipaddress.ip_network(n), prov) for prov, nets in ANYCAST.items() for n in nets]


def is_anycast(ip):
    """Provider name if ip is in a well-known anycast range, else None."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return None
    for n, prov in ANYCAST_NETS:
        if n.version == a.version and a in n:
            return prov
    return None


# Rough population-weighted centres, used only when GeoIP knows the country but not where in
# it (better than an ocean placeholder; drawn as a hollow "uncertain" dot by the UI).
COUNTRY_CENTER = {
    "US": (39.5, -98.4), "CA": (45.6, -76.0), "MX": (20.5, -100.5), "BR": (-20.0, -46.0), "AR": (-34.0, -60.0),
    "CL": (-34.0, -71.0), "CO": (5.0, -74.5), "PE": (-11.0, -76.5), "GB": (52.5, -1.5), "IE": (53.3, -7.0),
    "FR": (47.0, 2.5), "DE": (51.0, 10.0), "NL": (52.2, 5.3), "BE": (50.7, 4.5), "LU": (49.7, 6.1),
    "CH": (47.0, 8.0), "AT": (47.8, 14.5), "IT": (43.0, 12.0), "ES": (40.2, -3.7), "PT": (39.5, -8.5),
    "DK": (55.8, 11.0), "SE": (59.0, 16.0), "NO": (60.5, 9.0), "FI": (61.5, 25.0), "IS": (64.1, -21.9),
    "PL": (52.0, 19.5), "CZ": (49.8, 15.5), "SK": (48.7, 19.5), "HU": (47.3, 19.3), "RO": (45.5, 25.0),
    "BG": (42.7, 25.0), "GR": (38.5, 23.0), "TR": (40.0, 31.0), "UA": (49.5, 31.0), "RU": (55.5, 40.0),
    "BY": (53.7, 27.9), "LT": (55.2, 24.0), "LV": (56.9, 24.6), "EE": (59.0, 25.0), "RS": (44.3, 20.7),
    "HR": (45.5, 16.0), "SI": (46.1, 14.8), "IL": (32.0, 34.9), "AE": (24.8, 55.0), "SA": (24.0, 45.0),
    "QA": (25.3, 51.2), "IR": (34.0, 52.0), "IN": (22.0, 78.0), "PK": (30.0, 70.0), "BD": (23.7, 90.4),
    "SG": (1.35, 103.82), "MY": (3.5, 102.0), "ID": (-6.5, 107.0), "TH": (14.5, 100.8), "VN": (16.0, 106.0),
    "PH": (14.0, 121.0), "HK": (22.32, 114.17), "TW": (24.0, 121.0), "CN": (32.0, 114.0), "JP": (35.5, 137.0),
    "KR": (36.8, 127.6), "AU": (-33.0, 147.0), "NZ": (-38.5, 175.5), "ZA": (-27.5, 27.5), "NG": (8.0, 6.0),
    "KE": (-0.5, 37.0), "EG": (29.5, 31.0), "MA": (33.0, -6.5), "SC": (-4.68, 55.49), "PA": (8.98, -79.52),
}


def _num(x):
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if v == v and abs(v) != float("inf") else None


def ipinfo_city(rec):
    """An IPinfo location record as a MaxMind City one. IPinfo's records are flat: latitude/longitude (or lat/lng in
    its mmcompat layout), country_code (or a two-letter `country`), country or country_name, city, and in the
    paid bundles `radius` (km); some layouts nest them under `geo`. Keys are matched without regard to case.
    Fields that are missing or unreadable are left out."""
    r = {str(k).lower(): v for k, v in (rec or {}).items()}
    if isinstance(r.get("geo"), dict):
        r = {**r, **{str(k).lower(): v for k, v in r["geo"].items()}}
    out = {}
    lat, lon = _num(r.get("latitude", r.get("lat"))), _num(r.get("longitude", r.get("lng")))
    if lat is not None and lon is not None and -90 <= lat <= 90 and -180 <= lon <= 180:
        out["location"] = {"latitude": lat, "longitude": lon}
        rad = _num(r.get("radius"))
        if rad is not None and rad >= 0:
            out["location"]["accuracy_radius"] = int(rad)
    country = r.get("country")
    cc = r.get("country_code") or (country if isinstance(country, str) and len(country) == 2 else "")
    name = r.get("country_name") or (country if isinstance(country, str) and len(country) > 2 else "")
    if cc or name:
        out["country"] = {"iso_code": str(cc).upper(), "names": {"en": str(name)}}
    if r.get("city"):
        out["city"] = {"names": {"en": str(r["city"])}}
    return out


def ipinfo_asn(rec):
    """An IPinfo ASN record (asn "AS7552", name, domain) as a MaxMind ASN one."""
    r = {str(k).lower(): v for k, v in (rec or {}).items()}
    a = str(r.get("asn") or "").upper().removeprefix("AS")
    if not a.isdigit():
        return {}
    return {"autonomous_system_number": int(a), "autonomous_system_organization": str(r.get("name") or r.get("as_name") or "")}


class MMDB:
    def __init__(self, path):
        self.path = path
        with open(path, "rb") as fh:
            self.buf = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
        m = self.buf.rfind(META_MARKER, max(0, len(self.buf) - 128 * 1024))
        if m < 0:
            raise ValueError(f"{path}: not a MaxMind DB")
        self.meta, _ = self._decode(m + len(META_MARKER), base=0)
        self.node_count = self.meta["node_count"]
        self.record_size = self.meta["record_size"]
        self.ip_version = self.meta["ip_version"]
        self.node_bytes = self.record_size * 2 // 8
        self.tree_size = self.node_bytes * self.node_count
        self.data_base = self.tree_size + 16
        self.db_type = self.meta.get("database_type", "")
        self._v4_start = None
        self._kind, self._flavour = None, "maxmind"

    @property
    def kind(self):
        """What this file holds: "city", "asn", "privacy" or None. IPinfo's database_type strings are not published,
        so an IPinfo file is recognised by "ipinfo" in its type or file name, else by the shape of its first record;
        MaxMind files by the words in their type. Set `flavour` ("ipinfo" or "maxmind") as a side effect."""
        return self._classified()[0]

    @property
    def flavour(self):
        return self._classified()[1]

    def _classified(self):
        if self._kind is None:
            self._kind = (self._classify(), self._flavour)
        return self._kind

    def _classify(self):
        t, name = self.db_type.lower(), os.path.basename(self.path).lower()
        self._flavour = "maxmind"
        if "ipinfo" in t or "ipinfo" in name:
            self._flavour = "ipinfo"
            if "privacy" in t or "privacy" in name or "anonym" in t:
                return "privacy"
            return "asn" if "asn" in t or "asn" in name else "city"
        if "asn" in t or "isp" in t:
            return "asn"
        if "city" in t:
            return "city"
        if any(w in t for w in ("country", "anonymous", "connection", "domain")):
            return None
        rec = {str(k).lower() for k in (self._sample() or {})}   # an unfamiliar type: look at a record
        if rec & {"latitude", "lat"} and "location" not in rec:
            self._flavour = "ipinfo"
            return "city"
        if "asn" in rec and "autonomous_system_number" not in rec:
            self._flavour = "ipinfo"
            return "asn"
        return None

    def _sample(self, limit=20000):
        """The first data record found walking the tree depth first, or None."""
        stack, seen = [0], 0
        while stack and seen < limit:
            node = stack.pop()
            seen += 1
            for bit in (1, 0):
                n = self._read_node(node, bit)
                if n > self.node_count:
                    try:
                        return self._decode(n - self.node_count - 16 + self.data_base, base=self.data_base)[0]
                    except (ValueError, IndexError, struct.error, RecursionError):
                        return None
                if n < self.node_count:
                    stack.append(n)
        return None

    def get(self, ip):
        """The record for ip, or None; an IPinfo record comes back in the MaxMind shape Geo reads. `raw` is the file's own."""
        r = self.raw(ip)
        if r and self.flavour == "ipinfo":
            return (ipinfo_asn if self.kind == "asn" else ipinfo_city)(r)
        return r

    # ---- search tree
    def _read_node(self, node, bit):
        o = node * self.node_bytes
        b = self.buf
        if self.record_size == 24:
            o += bit * 3
            return (b[o] << 16) | (b[o + 1] << 8) | b[o + 2]
        if self.record_size == 28:
            if bit == 0:
                return ((b[o + 3] & 0xF0) << 20) | (b[o] << 16) | (b[o + 1] << 8) | b[o + 2]
            return ((b[o + 3] & 0x0F) << 24) | (b[o + 4] << 16) | (b[o + 5] << 8) | b[o + 6]
        if self.record_size == 32:
            return struct.unpack_from("!I", b, o + bit * 4)[0]
        raise ValueError(f"unsupported record size {self.record_size}")

    def _ipv4_start(self):
        if self._v4_start is None:
            node = 0
            if self.ip_version == 6:
                for _ in range(96):
                    if node >= self.node_count:
                        break
                    node = self._read_node(node, 0)
            self._v4_start = node
        return self._v4_start

    def raw(self, ip):
        a = ipaddress.ip_address(ip)
        if a.version == 6 and self.ip_version == 4:
            return None
        packed, bits = a.packed, a.max_prefixlen
        node = self._ipv4_start() if a.version == 4 else 0
        for i in range(bits):
            if node >= self.node_count:
                break
            node = self._read_node(node, (packed[i >> 3] >> (7 - (i & 7))) & 1)
        if node <= self.node_count:  # == node_count means "no data"
            return None
        off = node - self.node_count - 16 + self.data_base
        return self._decode(off, base=self.data_base)[0]

    # ---- data section decoder
    def _decode(self, off, base):
        b = self.buf
        ctrl = b[off]
        off += 1
        typ = ctrl >> 5
        if typ == 1:  # pointer
            ss, vvv = (ctrl >> 3) & 3, ctrl & 7
            if ss == 0:
                p = (vvv << 8) | b[off]
                off += 1
            elif ss == 1:
                p = ((vvv << 16) | (b[off] << 8) | b[off + 1]) + 2048
                off += 2
            elif ss == 2:
                p = ((vvv << 24) | (b[off] << 16) | (b[off + 1] << 8) | b[off + 2]) + 526336
                off += 3
            else:
                p = struct.unpack_from("!I", b, off)[0]
                off += 4
            return self._decode(base + p, base)[0], off
        if typ == 0:  # extended type
            typ = 7 + b[off]
            off += 1
        size = ctrl & 0x1F
        if size == 29:
            size = 29 + b[off]
            off += 1
        elif size == 30:
            size = 285 + ((b[off] << 8) | b[off + 1])
            off += 2
        elif size == 31:
            size = 65821 + ((b[off] << 16) | (b[off + 1] << 8) | b[off + 2])
            off += 3
        if typ == 2:
            return b[off:off + size].decode("utf-8", "replace"), off + size
        if typ == 7:
            d = {}
            for _ in range(size):
                k, off = self._decode(off, base)
                v, off = self._decode(off, base)
                d[k] = v
            return d, off
        if typ == 11:
            arr = []
            for _ in range(size):
                v, off = self._decode(off, base)
                arr.append(v)
            return arr, off
        if typ in (5, 6, 9, 10):
            return int.from_bytes(b[off:off + size], "big"), off + size
        if typ == 8:
            return int.from_bytes(b[off:off + size].rjust(4, b"\0"), "big", signed=True), off + size
        if typ == 3:
            return struct.unpack_from("!d", b, off)[0], off + 8
        if typ == 15:
            return struct.unpack_from("!f", b, off)[0], off + 4
        if typ == 14:
            return bool(size), off
        if typ == 4:
            return bytes(b[off:off + size]), off + size
        return None, off  # 12 container / 13 end marker: not used in GeoLite2


def find_dbs(explicit=(), here=".", ipinfo_first=True):
    """Locate City and ASN databases: ([City MMDB, ...], ASN MMDB or None). explicit: paths from --mmdb or
    PEWPEW_MMDB (any order, any type). Every City database found is kept, in that order: Geo looks an
    address up in each and uses their agreement as a confidence signal. None is bundled; you supply them.
    The first City database that knows an address sets its place and the rest only vote, so IPinfo's (a paid,
    more precise source) go first unless `ipinfo_first` is False; the order within each make is as given."""
    dirs = [here, os.environ.get("PEWPEW_GEOIP_DIR", ""), "/usr/local/share/GeoIP",
            "/opt/homebrew/share/GeoIP", "/usr/share/GeoIP", "/var/lib/GeoIP"]
    paths = [p for p in explicit if p]
    if os.environ.get("PEWPEW_MMDB"):
        paths += os.environ["PEWPEW_MMDB"].split(os.pathsep)
    for d in dirs:
        for name in ("GeoLite2-City.mmdb", "GeoIP2-City.mmdb", "GeoLite2-ASN.mmdb", "GeoIP2-ISP.mmdb",
                     "ipinfo_location.mmdb", "ipinfo_asn.mmdb"):
            if d and os.path.exists(os.path.join(d, name)):
                paths.append(os.path.join(d, name))
        if d and os.path.isdir(d):
            paths += sorted(glob.glob(os.path.join(glob.escape(d), "ipinfo*.mmdb")))
    cities, asn, seen = [], None, set()
    for p in paths:
        real = os.path.realpath(p)
        if real in seen:
            continue
        seen.add(real)
        try:
            db = MMDB(p)
        except (OSError, ValueError) as e:
            print(f"geo: skipping {p}: {e}")
            continue
        if db.kind == "asn":
            if asn is None:
                asn = db
        elif db.kind == "city":
            cities.append(db)
    if ipinfo_first:
        cities.sort(key=lambda d: d.flavour != "ipinfo")   # stable: the given order is kept within each make
    return cities, asn


AGREE_KM = 300   # City databases whose fixes are this close agree


def vote_spread_km(votes):
    """Largest distance between any two City-database fixes (0 for fewer than two)."""
    return max((distance_km(a["lat"], a["lon"], b["lat"], b["lon"]) for i, a in enumerate(votes) for b in votes[i + 1:]), default=0)


class Geo:
    """IP -> {lat, lon, radius, country, cc, city, asn, as_name, geo_votes}. Cached, thread-safe.

    city: one City MMDB, a list of them (each is consulted; see lookup), or None."""

    def __init__(self, city=None, asn=None, cloud=None, hints=None):
        self.cities = [city] if isinstance(city, MMDB) or (city is not None and not isinstance(city, (list, tuple))) else list(city or [])
        self.city, self.asn = (self.cities[0] if self.cities else None), asn
        self.api = None                  # ipinfo.IpinfoApi: an extra vote per public address; it places a host only if no database names a city
        self.cloud = cloud               # cloud.CloudRanges: published provider ranges -> region
        self.hints = hints or pewpath.hints.default()   # pewpath.Hints: its prefix corrections have highest priority
        self.hint_ranges = cloud_mod.hint_ranges(self.hints) if self.hints.prefixes else None
        self.cache, self.lock = {}, threading.Lock()

    def forget(self, ip):
        with self.lock:
            self.cache.pop(ip, None)

    def clear_cache(self):
        with self.lock:
            self.cache.clear()

    @property
    def enabled(self):
        return bool(self.cities or self.asn)

    def describe(self):
        parts = [f"{db.db_type} ({db.path})" for db in (*self.cities, self.asn) if db]
        if self.api:
            parts.append(self.api.describe())
        return ", ".join(parts) or "none"

    def lookup(self, ip):
        with self.lock:
            if ip in self.cache:
                return self.cache[ip]
        g = {}
        try:
            votes = []
            for db in self.cities:   # the first database that knows the address sets the fix; the rest vote
                try:
                    r = db.get(ip) or {}
                except (ValueError, IndexError, struct.error, RecursionError):
                    continue   # one corrupt database must not hide the others
                loc = r.get("location") or {}
                c = r.get("country") or r.get("registered_country") or {}
                city = (r.get("city") or {}).get("names", {}).get("en")
                if "latitude" in loc:
                    votes.append({"db": os.path.basename(db.path), "lat": loc["latitude"], "lon": loc["longitude"],
                                  "radius": loc.get("accuracy_radius", ""), "cc": c.get("iso_code", ""), "city": city or ""})
                if "latitude" in loc and "lat" not in g:
                    g.update(lat=loc["latitude"], lon=loc["longitude"], radius=loc.get("accuracy_radius", ""))
                if c and "cc" not in g:
                    g.update(cc=c.get("iso_code", ""), country=(c.get("names") or {}).get("en", ""))
                if city and "city" not in g:
                    g["city"] = city
            if votes:
                g["geo_votes"] = votes
                spread = vote_spread_km(votes)
                if spread > AGREE_KM:
                    # the databases disagree: do not draw it as precise (a radius of 500 km or more is "country-level")
                    g["radius"] = max(int(spread), g.get("radius") or 0)
            if self.asn:
                r = self.asn.get(ip) or {}
                if r.get("autonomous_system_number"):
                    g.update(asn=r["autonomous_system_number"], as_name=r.get("autonomous_system_organization", ""))
        except (ValueError, IndexError, struct.error, RecursionError):
            pass   # a truncated/corrupt .mmdb reads past its end or loops through pointers: treat as "no data"
        hint = self.hint_ranges.lookup(ip) if self.hint_ranges else None
        cl = self.cloud.lookup(ip) if self.cloud else None
        prov = is_anycast(ip)
        if self.api:
            rec = self.api.fill(ip) or {}   # a cached answer now; otherwise it is asked for, and the host placed again
            loc = rec.get("location")
            if loc and not (hint or cl or prov):   # one more vote; a hint, a provider range or anycast knows better
                city = (rec.get("city") or {}).get("names", {}).get("en", "")
                c = rec.get("country") or {}
                vote = {"db": "ipinfo api", "lat": loc["latitude"], "lon": loc["longitude"],
                        "radius": loc.get("accuracy_radius", ""), "cc": c.get("iso_code", ""), "city": city}
                if not g.get("city"):          # no local database names a city: this sets the place
                    g.update(lat=vote["lat"], lon=vote["lon"], radius=vote["radius"], loc_src="ipinfo")
                    if city:
                        g["city"] = city
                    if c.get("iso_code"):
                        g.update(cc=c["iso_code"], country=(c.get("names") or {}).get("en", ""))
                g["geo_votes"] = [*g.get("geo_votes", []), vote]
                spread = vote_spread_km(g["geo_votes"])
                if spread > AGREE_KM:         # the sources disagree: not drawn as precise
                    g["radius"] = max(int(spread), g.get("radius") or 0)
        if hint:
            p = hint["place"]
            g.pop("geo_votes", None)   # a hints rule, not the databases, chose this place
            for k in ("country", "region"):   # GeoIP's country/region belong to its own (wrong) place
                g.pop(k, None)
            g.update(lat=p["lat"], lon=p["lon"], radius=25, city=p.get("city", ""), loc_src="hint")
            if p.get("cc"):
                g["cc"] = p["cc"]
        elif cl and cl.get("cdn"):
            # a CDN edge range (e.g. CloudFront): served from the PoP nearest you
            for k in ("lat", "lon", "radius", "city", "geo_votes"):
                g.pop(k, None)
            g.update(cdn=cl["cdn"], loc_src="cdn", cloud={"provider": cl["provider"], "service": cl["service"]})
        elif cl and cl.get("place"):
            # the provider says which region this prefix is in: that beats GeoIP
            p = cl["place"]
            for k in ("geo_votes", "country", "region"):   # GeoIP's country/region belong to its own (wrong) place
                g.pop(k, None)
            g.update(lat=p["lat"], lon=p["lon"], radius=50, city=p["city"], cc=p["cc"], loc_src="cloud",
                     cloud={"provider": cl["provider"], "region": cl["region"], "service": cl["service"]})
        elif prov:
            # one address, hundreds of PoPs: you reach the one nearest you, not the registry country
            for k in ("lat", "lon", "radius", "city", "geo_votes"):
                g.pop(k, None)
            g["anycast"] = prov
            g["loc_src"] = "anycast"
        elif g.get("lat") is None:
            if g.get("cc") in COUNTRY_CENTER:
                g["lat"], g["lon"] = COUNTRY_CENTER[g["cc"]]
                g["radius"] = 1000
                g["loc_src"] = "country"
        with self.lock:
            if len(self.cache) > 20000:  # each entry is a dict: keep the cache to a few MB
                self.cache.clear()
            self.cache[ip] = g
        return g

    lookup_wait = lookup  # synchronous now; kept for callers that wait on results
