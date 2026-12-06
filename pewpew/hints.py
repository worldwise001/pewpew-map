"""Location hints / corrections, loaded at startup from JSON (stdlib only).

Files, merged in order (later wins):
  hints.json          shipped with pewpew: general, public facts about networks (CDN/edge
                      ASNs, router/host naming schemes). Contributions welcome.
  --hints PATH        extra files of your own, same schema (e.g. where your VPS really is)

Schema (all sections optional):
  {
    "asn":      {"36183": {"kind": "edge", "name": "Akamai"},              # served from a PoP near you
                 "393220": {"city": "San Jose", "cc": "US"}},              # this ASN lives in one place
    "prefix":   {"203.0.113.0/24": {"city": "Toronto", "cc": "CA"},        # or "lat"/"lon" instead of city
                 "198.51.100.7/32": {"lat": 43.7, "lon": -79.4, "label": "my VPS"}},
    "hostname": [{"pattern": "^derp(\\\\d+)[a-z]?\\\\.tailscale\\\\.com$", "map": {"21": "Toronto"}},
                 {"pattern": "^[a-z]{2}([a-z]{3})\\\\d+-vip-", "iata": 1}]   # capture group 1 is an airport code
  }
"""
import json
import os
import re

from . import geohint

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_FILES = [os.path.join(HERE, "hints.json")]


def _place(spec):
    """{"city": ..., "cc": ...} or {"lat": ..., "lon": ...} -> place dict, or None."""
    if spec.get("lat") is not None and spec.get("lon") is not None:
        return {"city": spec.get("city") or spec.get("label") or "", "cc": spec.get("cc", ""),
                "lat": float(spec["lat"]), "lon": float(spec["lon"])}
    p = geohint.city_lookup(spec.get("city", ""), spec.get("cc") or None)
    return dict(p) if p else None


class Hints:
    def __init__(self):
        self.edge_asns, self.anycast_asns, self.asn_places = set(), set(), {}
        self.prefixes = []        # [(cidr, place, label)]
        self.rules = []           # [(compiled, spec)]
        self.files, self.errors = [], []
        self.ranges = None        # cloud.CloudRanges-style table of the prefix hints, built lazily

    def load(self, paths):
        for path in paths:
            if not path or not os.path.exists(path):
                continue
            try:
                with open(path, encoding="utf-8") as fh:
                    self.merge(json.load(fh))
                self.files.append(path)
            except (OSError, ValueError) as e:
                self.errors.append(f"{path}: {e}")
        return self

    def merge(self, d):
        for asn, spec in (d.get("asn") or {}).items():
            try:
                n = int(str(asn).upper().removeprefix("AS"))
            except ValueError:
                self.errors.append(f"bad asn {asn!r}")
                continue
            kind = spec.get("kind")
            if kind == "edge":
                self.edge_asns.add(n)
            elif kind == "anycast":
                self.anycast_asns.add(n)
            p = _place(spec)
            if p:
                self.asn_places[n] = p
        for cidr, spec in (d.get("prefix") or {}).items():
            p = _place(spec)
            if p:
                self.prefixes.append((cidr, p, spec.get("label", "")))
            else:
                self.errors.append(f"prefix {cidr}: unknown city {spec.get('city')!r} (give lat/lon)")
        for spec in d.get("hostname") or []:
            try:
                self.rules.append((re.compile(spec["pattern"], re.I), spec))
            except (KeyError, re.error) as e:
                self.errors.append(f"hostname rule {spec!r}: {e}")

    def place_for_name(self, name):
        """(place, how) from the hostname rules, or (None, None)."""
        for rx, spec in self.rules:
            m = rx.search(name or "")
            if not m:
                continue
            if "map" in spec:
                city = spec["map"].get(m.group(1))
                p = geohint.city_lookup(city) if city else None
            elif "iata" in spec:
                p = geohint.IATA.get(m.group(int(spec["iata"])).lower())
            else:
                p = _place(spec)
            if p:
                return dict(p), "hint: " + spec.get("note", spec["pattern"])[:60]
        return None, None


    def prefix_table(self):
        if self.ranges is None:
            from . import cloud
            self.ranges = cloud.CloudRanges(offline=True)
            self.ranges.add([(c, {"provider": "hint", "service": label, "region": label or c, "cdn": None, "place": p})
                             for c, p, label in self.prefixes])
        return self.ranges


def load(extra=()):
    h = Hints().load([*DEFAULT_FILES, *extra])
    geohint.RULES = h  # from_hostname consults these first
    return h
