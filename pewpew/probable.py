"""What an address probably is: pewpath.describe_ip fed with the datasets that pewpew/refresh.py keeps current.

Sources registered here (both off with --offline and --demo, refreshed weekly by default):
  peeringdb-exchanges  PeeringDB ix, ixlan, ixpfx and netixlan: which exchange's peering LAN an address is on
  cloud-ranges         the AWS, Google Cloud, Oracle, DigitalOcean and Linode published range lists

Provider facilities come from providers.py. Everything here is read-only and a hint: each fact carries a confidence
and its evidence (see pewpath's docs/usage.md), and GeoIP stays a weak hint.
"""
import json
import urllib.error
import urllib.request

import pewpath
from pewpath import cloud as pp_cloud
from pewpath import datasets

from . import lookups, providers, refresh

UA = "pewpew (+https://github.com/worldwise001/pewpew-map)"
CLOUD_URLS = {
    "aws": "https://ip-ranges.amazonaws.com/ip-ranges.json",
    "gcp": "https://www.gstatic.com/ipranges/cloud.json",
    "oracle": "https://docs.oracle.com/en-us/iaas/tools/public_ip_ranges.json",
    "digitalocean": "https://digitalocean.com/geo/google.csv",
    "linode": "https://geoip.linode.com/",
}
PEERINGDB = {
    "ix": "ix?fields=id,name,city,country",
    "ixlan": "ixlan?fields=id,ix_id",
    "ixpfx": "ixpfx?fields=ixlan_id,prefix",
    "netixlan": "netixlan?fields=asn,ix_id,ipaddr4,ipaddr6",
}


def fetch_exchanges():
    """Raw rows {ix, ixlan, ixpfx, netixlan}: four PeeringDB calls through the shared gate. Any failure raises."""
    raw = {k: ((lookups.PeeringDB.get(path, 120) or {}).get("data") or []) for k, path in PEERINGDB.items()}
    if not raw["ix"] or not raw["ixpfx"]:
        raise ValueError("PeeringDB returned no exchange prefixes")
    return raw


def build_exchanges(raw):
    return datasets.exchanges_from_peeringdb(raw["ix"], raw["ixlan"], raw["ixpfx"], raw["netixlan"])


def fetch_cloud():
    """Raw lists {provider: parsed JSON or geofeed text}. Any failed list raises: a part-empty table is misleading."""
    raw = {}
    for name, url in CLOUD_URLS.items():
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                text = r.read().decode("utf-8", "replace")
        except (urllib.error.URLError, OSError) as e:
            raise ValueError(f"{name}: {getattr(e, 'reason', e)}") from e
        raw[name] = json.loads(text) if name in ("aws", "gcp", "oracle") else text
    return raw


def build_cloud(raw):
    return tuple(datasets.from_cloud_ranges(k, v) for k, v in raw.items() if k in pp_cloud.PARSERS)


EXCHANGES = refresh.Source("peeringdb-exchanges", fetch_exchanges, build_exchanges,
                           note="PeeringDB API (ix, ixlan, ixpfx, netixlan)")
CLOUD = refresh.Source("cloud-ranges", fetch_cloud, build_cloud,
                       note="AWS, Google Cloud, Oracle, DigitalOcean and Linode published IP range lists")
SOURCES = (EXCHANGES, CLOUD)


def bundle(refresher):
    """A pewpath Bundle of whatever has loaded so far; parts that have not are simply missing."""
    if not refresher:
        return datasets.Bundle()
    prov = refresher.get(providers.SOURCE.name)
    return datasets.Bundle(facilities=prov["facilities"] if prov else None,
                           exchanges=refresher.get(EXCHANGES.name), cloud=refresher.get(CLOUD.name) or ())


def describe_host(host, refresher, hints=None, origin=None):
    """describe_ip facts for a remote host's detail dict (as /api/host builds it), or None for local/private ones."""
    if not host or host.get("kind") != "remote":
        return None
    asn = host.get("asn") or {}
    names = host.get("names") or []
    return pewpath.describe_ip(host["ip"], asn=asn.get("asn") or None, as_name=asn.get("name") or None,
                               geo=host.get("geo"), name=host.get("hostname") or (names[-1] if names else None),
                               data=bundle(refresher), hints=hints, origin=origin)


def annotate_hops(hops, refresher, hints=None):
    """Add `provider` ({value, confidence}) to each public hop dict of a trace, in place; nothing else changes."""
    data = bundle(refresher)
    for h in hops or ():
        if not h.get("ip") or h.get("private"):
            continue
        p = pewpath.describe_ip(h["ip"], asn=h.get("asn") or None, as_name=h.get("as_name") or None,
                                name=h.get("name") or None, data=data, hints=hints).get("provider")
        if p:
            h["provider"] = {"value": p["value"], "confidence": p["confidence"]}
    return hops


def annotate_trace(trace, refresher, hints=None):
    """annotate_hops for a /api/trace payload; returns it."""
    annotate_hops((trace or {}).get("hops"), refresher, hints)
    return trace


def annotate_routes(routes, refresher, hints=None):
    """annotate_hops for a /api/routes payload ({ip: {path, hops: [[hop, ...], ...], ...}}); returns it."""
    for r in routes.values():
        for group in r.get("hops") or ():
            annotate_hops(group, refresher, hints)
    return routes
