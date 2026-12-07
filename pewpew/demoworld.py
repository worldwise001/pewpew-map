"""The made-up world the demo draws: fictional operators, well-known public cities, documentation addresses only.

Nothing here comes from a real machine, network or capture. Every address is from RFC 5737 (192.0.2.0/24, 198.51.100.0/24,
203.0.113.0/24) or RFC 3849 (2001:db8::/32), every host name is under example.com / example.net / example.org, every operator is
"Example ..." and every AS number is from the documentation block (64496-64511). Home is downtown Toronto, rounded to two decimals
and no more precise. The shapes are what matters: they follow what a live capture looks like in aggregate (heavy-tailed
destinations, home access chain then transit then the destination's own network, round-trip time that grows with distance, routers
that never answer, destinations behind filters that only a TCP probe gets through) without reproducing any real host.

The world is built once and is the same every time. Only the traffic and the round-trip jitter use a seeded generator."""
import hashlib
import math
import random

HOME = (43.65, -79.38)   # downtown Toronto (lat, lon): the demo's home, and nothing more precise
HOME_CITY = "Toronto"
GATEWAY = "192.168.1.1"
GATEWAY6 = "fd00:192:168:1::1"   # the same router, for an IPv6 trace
MAX_TTL = 30
KM_PER_MS = 100.0        # one way, in fibre, about 200 km per ms: a round trip is 0.01 ms per km

# name: (lat, lon, country code, country, airport/city code that router names carry)
CITIES = {
    "Toronto": (43.65, -79.38, "CA", "Canada", "tor"), "Montreal": (45.50, -73.57, "CA", "Canada", "mtl"),
    "Halifax": (44.65, -63.57, "CA", "Canada", "hfx"), "Ottawa": (45.42, -75.70, "CA", "Canada", "ott"),
    "New York": (40.71, -74.01, "US", "United States", "nyc"), "Ashburn": (39.04, -77.49, "US", "United States", "ash"),
    "Chicago": (41.88, -87.63, "US", "United States", "chi"), "Dallas": (32.78, -96.80, "US", "United States", "dal"),
    "Seattle": (47.61, -122.33, "US", "United States", "sea"), "San Jose": (37.34, -121.89, "US", "United States", "sjc"),
    "Miami": (25.76, -80.19, "US", "United States", "mia"),
    "London": (51.51, -0.13, "GB", "United Kingdom", "lon"), "Cork": (51.90, -8.47, "IE", "Ireland", "ork"),
    "Dublin": (53.35, -6.26, "IE", "Ireland", "dub"), "Frankfurt": (50.11, 8.68, "DE", "Germany", "fra"),
    "Amsterdam": (52.37, 4.90, "NL", "Netherlands", "ams"), "Paris": (48.86, 2.35, "FR", "France", "par"),
    "Tokyo": (35.68, 139.65, "JP", "Japan", "tyo"), "Singapore": (1.35, 103.82, "SG", "Singapore", "sin"),
    "Sydney": (-33.87, 151.21, "AU", "Australia", "syd"), "Sao Paulo": (-23.55, -46.63, "BR", "Brazil", "sao"),
}

# key: (AS number, name, domain, the city its address registry record points to)
ORGS = {
    "transit": (64500, "Example Transit", "example-transit.net", "Ashburn"),
    "isp": (64501, "Example Telecom", "example-telecom.net", "Ottawa"),
    "cloud": (64502, "Example Cloud", "example-cloud.net", "Seattle"),
    "cdn": (64503, "Example CDN", "example-cdn.net", "San Jose"),
    "search": (64504, "Example Search", "example.com", "San Jose"),
    "social": (64505, "Example Social", "example.net", "San Jose"),
    "video": (64506, "Example Video", "example.org", "San Jose"),
    "office": (64507, "Example Office", "example.com", "Seattle"),
    "code": (64508, "Example Code Hosting", "example.org", "San Jose"),
    "media": (64509, "Example Media", "example.net", "London"),
    "hosting": (64510, "Example Hosting", "example.net", "Dallas"),
}

# The way out of Toronto to each destination city: the cities the traffic passes through, in order.
WAYPOINTS = {
    "Toronto": ["Toronto"], "Montreal": ["Toronto", "Montreal"], "New York": ["Toronto", "New York"],
    "Ashburn": ["Toronto", "New York", "Ashburn"], "Chicago": ["Toronto", "Chicago"],
    "Dallas": ["Toronto", "Chicago", "Dallas"], "Seattle": ["Toronto", "Chicago", "Seattle"],
    "San Jose": ["Toronto", "Chicago", "San Jose"], "Miami": ["Toronto", "New York", "Miami"],
    "London": ["Toronto", "New York", "London"], "Paris": ["Toronto", "New York", "London", "Paris"],
    "Frankfurt": ["Toronto", "New York", "London", "Frankfurt"], "Amsterdam": ["Toronto", "New York", "Amsterdam"],
    "Dublin": ["Toronto", "Montreal", "Halifax", "Dublin"], "Cork": ["Toronto", "Montreal", "Halifax", "Cork"],
    "Tokyo": ["Toronto", "Seattle", "Tokyo"], "Singapore": ["Toronto", "San Jose", "Tokyo", "Singapore"],
    "Sydney": ["Toronto", "San Jose", "Sydney"], "Sao Paulo": ["Toronto", "New York", "Miami", "Sao Paulo"],
}
# an operator whose transatlantic path leaves from Halifax and lands in Cork before London
WAYPOINTS_OFFICE_LONDON = ["Toronto", "Montreal", "Halifax", "Cork", "London"]

# (host name, operator, city, share of traffic). The share is heavy-tailed on purpose: a few big, a long tail.
MAIN = [
    ("www.example.com", "search", "Ashburn", 22), ("video.example.org", "video", "Chicago", 15),
    ("cdn.example.net", "cdn", "New York", 10), ("api.example.com", "search", "Ashburn", 6),
    ("outlook.example.com", "office", "London", 5), ("teams.example.com", "office", "Dublin", 3),
    ("social.example.net", "social", "Ashburn", 5), ("git.example.org", "code", "Ashburn", 4),
    ("objects.example-cloud.net", "cloud", "Ashburn", 4), ("compute.example-cloud.net", "cloud", "Seattle", 2),
    ("eu.example-cloud.net", "cloud", "Frankfurt", 2), ("ap.example-cloud.net", "cloud", "Singapore", 1.5),
    ("jp.example-cloud.net", "cloud", "Tokyo", 1.2), ("au.example-cloud.net", "cloud", "Sydney", 1),
    ("br.example-cloud.net", "cloud", "Sao Paulo", 1), ("news.example.net", "media", "London", 1.5),
    ("fr.example.net", "media", "Paris", 0.8), ("nl.example.net", "hosting", "Amsterdam", 0.8),
    ("mail.example.org", "hosting", "Montreal", 1), ("maps.example.com", "search", "Dallas", 1.5),
    ("static.example-cdn.net", "cdn", "San Jose", 2.5), ("images.example-cdn.net", "cdn", "Toronto", 2),
    ("ntp.example.net", "hosting", "Chicago", 0.2), ("stun.example.com", "search", "Dallas", 0.2),
    ("dns.example.net", "cdn", "Toronto", 0.5), ("update.example.com", "office", "Ashburn", 1.2),
]
EDGE_CITIES = ["Toronto", "Montreal", "New York", "Chicago", "Dallas", "Seattle", "San Jose", "Miami", "London", "Frankfurt",
               "Amsterdam", "Paris", "Tokyo", "Singapore", "Sydney", "Sao Paulo", "Ashburn", "Dublin"]
EDGES = 38   # the long tail: one small host per CDN or hosting edge


def _h01(*parts):
    """A number in [0, 1) that depends only on its arguments: the same world on every run, on every machine."""
    d = hashlib.sha256("|".join(map(str, parts)).encode()).digest()
    return int.from_bytes(d[:6], "big") / 2 ** 48


def km_between(a, b):
    (la1, lo1), (la2, lo2) = a, b
    p1, p2 = math.radians(la1), math.radians(la2)
    d = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(d)))


# the state or province a GeoIP database would give with the city
REGIONS = {"Toronto": ("Ontario", "ON"), "Ottawa": ("Ontario", "ON"), "Montreal": ("Quebec", "QC"), "Halifax": ("Nova Scotia", "NS"),
           "New York": ("New York", "NY"), "Ashburn": ("Virginia", "VA"), "Chicago": ("Illinois", "IL"), "Dallas": ("Texas", "TX"),
           "Seattle": ("Washington", "WA"), "San Jose": ("California", "CA"), "Miami": ("Florida", "FL"),
           "Sydney": ("New South Wales", "NSW"), "Sao Paulo": ("Sao Paulo", "SP")}


def city_xy(city):
    c = CITIES[city]
    return c[0], c[1]


def geo_record(city, radius, asn=None, as_name=""):
    """What a GeoIP database says about an address, the way Geo.lookup shapes it."""
    lat, lon, cc, country, _ = CITIES[city]
    g = {"lat": lat, "lon": lon, "city": city, "cc": cc, "country": country, "radius": radius, "geo_fix": "Demo geography",
         **(dict(zip(("region", "region_code"), REGIONS[city], strict=True)) if city in REGIONS else {}),
         "geo_src_name": "Demo geography", "geo_src_kind": "file", "geo_src_age": 0,
         "geo_votes": [{"source": "Demo geography", "kind": "file", "age": 0, "lat": lat, "lon": lon, "city": city, "radius": radius,
                        "chosen": True, "db": "demo", "cc": cc, "label": "Demo geography", "weight": 1.0}]}
    if asn:
        g.update(asn=asn, as_name=as_name)
    return g


class Router:
    __slots__ = ("announced", "city", "geo_city", "ip", "name", "org", "role", "silent", "true_city")

    def __init__(self, ip, name, org, city, silent, geo_city, announced=True, role="core"):
        self.ip, self.name, self.org, self.city, self.silent = ip, name, org, city, silent
        self.true_city, self.geo_city, self.announced, self.role = city, geo_city, announced, role


class Dest:
    __slots__ = ("city", "ip", "name", "org", "outcome", "path", "share", "ttl_init", "v6")

    def __init__(self, ip, name, org, city, share, outcome, ttl_init, v6):
        self.ip, self.name, self.org, self.city, self.share = ip, name, org, city, share
        self.outcome, self.ttl_init, self.v6 = outcome, ttl_init, v6
        self.path = []

    @property
    def hops(self):
        """How many hops away it is, counting itself (the TTL it would be reached at)."""
        return len(self.path)


class World:
    def __init__(self):
        self.routers, self.by_ip, self.by_name, self.dests = {}, {}, {}, []
        self._v4 = iter(range(20, 255))   # 198.51.100.x: transit and operator routers
        self._v6 = iter(range(1, 65535))  # 2001:db8:f::x: their IPv6 twins
        self._dv4 = iter(range(10, 255))  # 203.0.113.x: destinations
        self._dv6 = iter(range(1, 65535))  # 2001:db8:d::x
        self.access = self._build_access(False)
        self.access6 = self._build_access(True)
        for i, (name, org, city, share) in enumerate(MAIN):
            self._add_dest(name, org, city, share, i, v6=i in (0, 1, 7, 10))
        for i in range(EDGES):
            org = ("cdn", "cdn", "hosting", "cdn", "media")[i % 5]
            city = EDGE_CITIES[i % len(EDGE_CITIES)]
            dom = ORGS[org][2]
            self._add_dest(f"edge{i + 1}.{CITIES[city][4]}.{dom}", org, city, 0.45 / (1 + i / 6), len(MAIN) + i, v6=i % 11 == 5)

    # ------------------------------------------------------------------ building
    def _router(self, key, ip, name, org, city, **kw):
        if key in self.routers:
            return self.routers[key]
        r = Router(ip, name, org, city, **kw)
        self.routers[key] = r
        self.by_ip[ip] = r
        return r

    def _build_access(self, v6):
        """The way out of the home network: two access routers in the metro whose blocks are not announced (no AS number, a registry
        record that points to the ISP's head office city), and a named border router. IPv6 has its own addresses for them."""
        dom, hq = ORGS["isp"][2:]
        ip = (lambda n: f"2001:db8:a::{n:x}") if v6 else (lambda n: f"192.0.2.{n}")
        a1 = self._router(("acc", 1, v6), ip(10), "", "isp", HOME_CITY, silent=False, geo_city=hq, announced=False, role="access")
        a2 = self._router(("acc", 2, v6), ip(11), "", "isp", HOME_CITY, silent=False, geo_city=hq, announced=False, role="access")
        bd = self._router(("acc", 3, v6), ip(12), f"bdr1.tor.{dom}", "isp", HOME_CITY, silent=False, geo_city=hq, role="border")
        return [a1, a2, bd]

    def _transit(self, city, idx, v6):
        dom, hq = ORGS["transit"][2:]
        key = ("transit", city, idx, v6)
        if key in self.routers:
            return self.routers[key]
        code = CITIES[city][4]
        role = "cr" if idx == 0 else "br"
        ip = f"2001:db8:f::{next(self._v6):x}" if v6 else f"198.51.100.{next(self._v4)}"
        misleading = _h01("geo", key) < 0.25   # its records say head office, its name says where it really is
        return self._router(key, ip, f"ae-{idx + 1}.{role}1.{code}.{dom}", "transit", city,
                            silent=_h01("silent", key) < 0.16, geo_city=hq if misleading else city)

    def _edge(self, org, city, idx, v6):
        dom, hq = ORGS[org][2:]
        key = (org, city, idx, v6)
        if key in self.routers:
            return self.routers[key]
        code = CITIES[city][4]
        ip = f"2001:db8:f::{next(self._v6):x}" if v6 else f"198.51.100.{next(self._v4)}"
        return self._router(key, ip, f"edge{idx + 1}.{code}.{dom}" if _h01("named", key) < 0.8 else "", org, city,
                            silent=idx == 0 and _h01("esilent", key) < 0.2, geo_city=city if _h01("geo", key) < 0.8 else hq, role="edge")

    def _add_dest(self, name, org, city, share, i, v6=False):
        outcome = ("ok", "ok", "ok", "ok", "tcp", "tcp", "fog", "fog")[i % 8]
        ip = f"2001:db8:d::{next(self._dv6):x}" if v6 else f"203.0.113.{next(self._dv4)}"
        ttl_init = 128 if org == "office" and i % 2 == 0 else 64
        d = Dest(ip, name, org, city, share, outcome, ttl_init, v6)
        if org == "office" and city in ("London", "Dublin"):
            waypoints = WAYPOINTS_OFFICE_LONDON if city == "London" else ["Toronto", "Montreal", "Halifax", "Cork", "Dublin"]
        else:
            waypoints = WAYPOINTS[city]
        path = list(self.access6 if v6 else self.access)
        for n, c in enumerate(waypoints):
            for k in range(1 if c in ("Halifax", "Montreal") and n else 2):
                path.append(self._transit(c, k, v6))
        for k in range(2 if i % 3 else 1):
            path.append(self._edge(org, city, k, v6))
        d.path = path
        self.dests.append(d)
        self.by_ip[ip] = d
        self.by_name[name] = d

    # ------------------------------------------------------------------ what the lookups say
    def _owner_of(self, ip):
        x = self.by_ip.get(ip)
        return x.org if x is not None else ""

    def asn(self, ip):
        """{asn, name, prefix, cc} for an announced address, else None (the access blocks, unknown addresses)."""
        x = self.by_ip.get(ip)
        if x is None or (isinstance(x, Router) and not x.announced) or not x.org:
            return None
        asn, name, _, _ = ORGS[x.org]
        pfx = ("2001:db8:" + ("f" if isinstance(x, Router) else "d") + "::/48") if ":" in ip else \
            ("198.51.100.0/24" if isinstance(x, Router) else "203.0.113.0/24")
        return {"asn": asn, "name": name, "prefix": pfx, "cc": CITIES[x.city][2]}

    def owner(self, ip):
        """The registrant for an address without an AS number: the ISP, for its unannounced access blocks."""
        x = self.by_ip.get(ip)
        return "EXAMPLE-TELECOM-ACCESS" if isinstance(x, Router) and not x.announced else ""

    def rdns(self, ip):
        x = self.by_ip.get(ip)
        return (x.name or "") if x is not None else ""

    def geo(self, ip):
        """The GeoIP-style record for a demo address, or None when the address is not part of the world."""
        x = self.by_ip.get(ip)
        if x is None:
            return None
        a = self.asn(ip)
        if isinstance(x, Router):   # infrastructure is rarely where its record says: the record can be head office
            return geo_record(x.geo_city, 50 if x.geo_city == x.true_city else 200,
                              a and a["asn"], a["name"] if a else "")
        return geo_record(x.city, 25, a and a["asn"], a["name"] if a else "")

    def resolve(self, host):
        """Addresses for a demo host name (the Trace tool's resolver): the world's own names, nothing from the real DNS."""
        d = self.by_name.get(host.lower().rstrip("."))
        return [d.ip] if d else []

    def seed_geo(self, geo):
        """Pre-fill a Geo's cache, so every demo address is placed without a database."""
        with geo.lock:
            for ip in self.by_ip:
                geo.cache[ip] = self.geo(ip)

    # ------------------------------------------------------------------ traces
    def dest_for(self, ip):
        """The destination at `ip`; an address the world has no host at gets a stand-in, always the same one."""
        d = self.by_ip.get(ip)
        if isinstance(d, Dest):
            return d
        n = int(_h01("stand-in", ip) * 1e6)
        city = EDGE_CITIES[n % len(EDGE_CITIES)]
        d = Dest(ip, "", "hosting", city, 0.1, "ok", 64, ":" in ip)
        d.path = list(self.access6 if d.v6 else self.access) + [self._transit(c, 0, d.v6) for c in WAYPOINTS[city]]
        d.path.append(self._edge("hosting", city, 0, d.v6))
        self.by_ip[ip] = d
        return d

    def trace(self, ip, rng, method="udp"):
        """One traceroute as [(ttl, ip or "", rtt ms or None)], from home to `ip`, as the system tool would print it."""
        d = self.dest_for(ip)
        gw = GATEWAY6 if d.v6 else GATEWAY
        path = [gw] + [r for r in d.path] + [d]
        infl = 1.3 + 0.7 * _h01("infl", d.ip)
        pos = [HOME]
        km = 0.0
        legs = []
        for x in path:
            c = x if isinstance(x, str) else x.true_city if isinstance(x, Router) else x.city
            xy = HOME if isinstance(x, str) else city_xy(c)
            km += km_between(pos[-1], xy)
            pos.append(xy)
            legs.append(km)
        n = len(path)
        # where the answers stop for a destination behind a filter, and a run of silent routers in the middle of some paths
        cut = None
        if d.outcome == "tcp" and method != "tcp":
            cut = max(5, n - 3)   # the destination network's own routers and the host answer TCP probes only
        if d.outcome == "fog":
            span = max(6, int(n * (0.45 + 0.35 * _h01("fog", d.ip))))
            cut = span + (rng.randint(1, 3) if method == "tcp" else 0)
        gap = None
        if _h01("gap", d.ip) < 0.35 and n > 9:
            start = 5 + int(_h01("gapat", d.ip) * (n - 9))
            gap = (start, start + 1 + int(_h01("gaplen", d.ip) * 5))
        # load balancing on some paths: ICMP probes are answered by another router of the same network in one city
        twin = None
        if method == "icmp" and _h01("lb", d.ip) < 0.5:
            for i, x in enumerate(path[2:-1], 2):
                others = [r for r in self.by_ip.values() if isinstance(r, Router) and r is not x and not r.silent
                          and (r.org, r.true_city, r.ip.count(":")) == (x.org, x.true_city, x.ip.count(":"))] if isinstance(x, Router) else []
                if others:
                    twin = (i, others[0])
                    break
        out, within = [], {}
        for i, x in enumerate(path):
            ttl = i + 1
            silent = x.silent if isinstance(x, Router) else False
            if gap and gap[0] <= i < gap[1] and i < n - 1:
                silent = True
            if cut is not None and i >= cut:
                silent = True
            if isinstance(x, Dest) and d.outcome == "ok" and _h01("destfilter", d.ip) < 0.1 and method == "udp":
                silent = True
            if silent:
                out.append((ttl, "", None))
                continue
            if twin and twin[0] == i:
                x = twin[1]
            ip_s = x if isinstance(x, str) else x.ip
            city = HOME_CITY if isinstance(x, str) else (x.true_city if isinstance(x, Router) else x.city)
            within[city] = within.get(city, 0) + 1
            access = 0.5 if i == 0 else 1.0 + 0.6 * i   # the last mile: a couple of ms to the first routers
            rtt = access + 0.01 * legs[i] * infl + 0.12 * within[city] + rng.lognormvariate(-1.2, 0.5)
            if isinstance(x, Router) and rng.random() < 0.07:
                rtt += rng.uniform(15, 90)   # a router that answers slowly: ICMP is rate limited, the path is not
            out.append((ttl, ip_s, round(rtt, 3)))
        out = out[:MAX_TTL]
        if cut is not None:   # keep probing to the hop limit, as traceroute does while nothing answers
            for ttl in range(out[-1][0] + 1, MAX_TTL + 1):
                out.append((ttl, "", None))
        return out

    def ping(self, ip, rng):
        """The fastest of a few echo replies from `ip`, in ms, or None for an address that does not answer (a silent router, a stranger)."""
        x = self.by_ip.get(ip)
        if x is None or (isinstance(x, Router) and x.silent):
            return None
        d = x if isinstance(x, Dest) else next((d for d in self.dests if x in d.path), None)
        if d is None:
            return None
        return next((rtt for _, hip, rtt in self.trace(d.ip, rng, "tcp") if hip == ip), None)

    def passive_ttl(self, ip, rng):
        """The TTL a packet from `ip` arrives with: the start value less the hops it has been through (the way back may differ)."""
        d = self.dest_for(ip)
        return max(1, d.ttl_init - max(1, d.hops + 1 + rng.choice((-1, 0, 0, 0, 1))))


_world = None


def world():
    global _world
    if _world is None:
        _world = World()
    return _world


def rng_for(seed):
    return random.Random(seed)
