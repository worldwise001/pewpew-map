"""What an address probably is: pewpath.describe_ip fed with the datasets that pewpew/reference/refresh.py keeps current.

Sources registered here (all off with --offline and --demo; weekly unless noted):
  peeringdb-exchanges  PeeringDB ix, ixlan, ixpfx and netixlan: which exchange's peering LAN an address is on
  peeringdb-networks   PeeringDB net: each ASN's self-declared type (residential-ish access, content, enterprise, ...)
  cloud-ranges         the AWS, Google Cloud, Oracle, DigitalOcean and Linode published range lists
  tor-exit, tor-relays, mullvad, vpn-ranges   Tor and VPN address lists, refreshed every few hours (Tor, Mullvad) or daily,
                       and dropped from lookups when they fail to refresh for a few times their TTL (--no-anonymizer-lists)
  firehol-level1..3    FireHOL blocklist netsets, daily (--no-reputation-lists)

BULK LISTS ONLY: every source downloads a whole published list. No address pewpew sees is ever sent to a third party
(no per-address reputation API, no DNS blocklist query), and the lists are matched here.

Provider facilities come from providers.py. Everything here is read-only and a hint: each fact carries a confidence
and its evidence (see pewpath's docs/usage.md), and GeoIP stays a weak hint.
"""
import json
import time
import urllib.error
import urllib.request

import pewpath
from pewpath import cloud as pp_cloud
from pewpath import datasets

from ..reference import providers, refresh
from . import badges, lookups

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


HOUR = 3600
MAX_DOWNLOAD = 32 * 1024 * 1024   # a list bigger than this is refused


def _download(url, timeout=60):
    """One GET of a published list, as text. Generic User-Agent; size bounded."""
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read(MAX_DOWNLOAD + 1)
    except (urllib.error.URLError, OSError) as e:
        raise ValueError(f"{url.split('/')[2]}: {getattr(e, 'reason', e)}") from e
    if len(body) > MAX_DOWNLOAD:
        raise ValueError(f"{url.split('/')[2]}: list too large")
    return body.decode("utf-8", "replace")


TOR_EXIT_URL = "https://check.torproject.org/torbulkexitlist"
ONIONOO_URL = "https://onionoo.torproject.org/details?type=relay&running=true&fields=or_addresses"
MULLVAD_URL = "https://api.mullvad.net/public/relays/wireguard/v1/"
VPN_URLS = ("https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/vpn/ipv4.txt",
            "https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/vpn/ipv6.txt")
FIREHOL_URL = "https://raw.githubusercontent.com/firehol/blocklist-ipsets/master/firehol_level{n}.netset"
LEVELS = (1, 2, 3)


def fetch_tor_exit():
    return {"text": _download(TOR_EXIT_URL)}


def fetch_onionoo():
    """Only the OR addresses are kept: the rest of the 1.5 MB reply is not needed."""
    d = json.loads(_download(ONIONOO_URL, 120))
    return {"relays": [{"or_addresses": r.get("or_addresses") or []} for r in d.get("relays") or []]}


def fetch_mullvad():
    d = json.loads(_download(MULLVAD_URL))
    return {"countries": [{"cities": [{"relays": [{"ipv4_addr_in": r.get("ipv4_addr_in"), "ipv6_addr_in": r.get("ipv6_addr_in")}
                                                  for r in c.get("relays") or []]} for c in co.get("cities") or []]}
                          for co in d.get("countries") or []]}


def fetch_vpn_ranges():
    """X4BNet's VPN list (MIT; built from IPLocate ASN data, CC BY-SA 4.0): IPv4 required, IPv6 best effort."""
    raw = {"ipv4": _download(VPN_URLS[0])}
    try:
        raw["ipv6"] = _download(VPN_URLS[1])
    except ValueError:
        raw["ipv6"] = ""
    return raw


def fetch_firehol(n):
    return lambda: {"text": _download(FIREHOL_URL.format(n=n))}


def _nonempty(raw, name):
    if not (raw.get("text") or raw.get("ipv4")):
        raise ValueError(f"{name}: empty list")
    return raw


def _anon(kind, name, key="text"):
    return lambda raw, at: datasets.from_cidr_list(kind, name, _nonempty(raw, name)[key].splitlines(), fetched_at=at)


def build_tor_relays(raw, at):
    return datasets.from_onionoo(raw, at)


def build_mullvad(raw, at):
    return datasets.from_mullvad_relays(raw, at)


def build_vpn_ranges(raw, at):
    return datasets.from_cidr_list("vpn", "VPN ranges (X4BNet)", (_nonempty(raw, "vpn-ranges")["ipv4"] + "\n" + raw.get("ipv6", "")).splitlines(),
                                   fetched_at=at)


def _firehol(n):
    return lambda raw, at: datasets.from_cidr_list("blocklist", f"FireHOL level {n}", _nonempty(raw, f"firehol-level{n}")["text"].splitlines(),
                                                   level=n, fetched_at=at)


ANONYMIZER_SOURCES = (
    refresh.Source("tor-exit", fetch_tor_exit, _anon("tor-exit", "Tor exit list"), ttl=3 * HOUR, max_age=9 * HOUR, jitter=0.1, timed=True,
                   note="Tor Project bulk exit list (check.torproject.org/torbulkexitlist)", attribution="The Tor Project"),
    refresh.Source("tor-relays", fetch_onionoo, build_tor_relays, ttl=3 * HOUR, max_age=9 * HOUR, jitter=0.1, timed=True,
                   note="Onionoo relay details (onionoo.torproject.org), CC0", attribution="The Tor Project (Onionoo, CC0)"),
    refresh.Source("mullvad", fetch_mullvad, build_mullvad, ttl=8 * HOUR, max_age=24 * HOUR, jitter=0.1, timed=True,
                   note="Mullvad public relay list (api.mullvad.net)", attribution="Mullvad VPN public relay list"),
    refresh.Source("vpn-ranges", fetch_vpn_ranges, build_vpn_ranges, ttl=refresh.DEFAULT_TTL // 7, max_age=3 * 86400, jitter=0.1, timed=True,
                   note="X4BNet/lists_vpn on GitHub (MIT)", attribution="X4BNet lists_vpn (MIT; derived from IPLocate ASN data, CC BY-SA 4.0)"),
)
REPUTATION_SOURCES = tuple(
    refresh.Source(f"firehol-level{n}", fetch_firehol(n), _firehol(n), ttl=86400, max_age=3 * 86400, jitter=0.1, timed=True,
                   note=f"FireHOL firehol_level{n}.netset from github.com/firehol/blocklist-ipsets",
                   attribution="FireHOL IP lists; each list's own upstream licence applies (iplists.firehol.org)")
    for n in LEVELS)
LIST_NAMES = tuple(s.name for s in (*ANONYMIZER_SOURCES, *REPUTATION_SOURCES))


def fetch_networks():
    return {"net": (lookups.PeeringDB.get("net?fields=asn,name,info_type", 120) or {}).get("data") or []}


NETWORKS = refresh.Source("peeringdb-networks", fetch_networks, lambda raw: datasets.networks_from_peeringdb(raw["net"]),
                          note="PeeringDB API (net)")
SOURCES = (EXCHANGES, CLOUD, NETWORKS)


def sources(anonymizer=True, reputation=True):
    """Every source this module registers; the two list groups can be switched off (--no-anonymizer-lists, --no-reputation-lists)."""
    return [*SOURCES, *(ANONYMIZER_SOURCES if anonymizer else ()), *(REPUTATION_SOURCES if reputation else ())]


def bundle(refresher):
    """A pewpath Bundle of whatever has loaded so far; parts that have not (or have expired) are simply missing."""
    if not refresher:
        return datasets.Bundle()
    prov = refresher.get(providers.SOURCE.name)
    return datasets.Bundle(facilities=prov["facilities"] if prov else None,
                           exchanges=refresher.get(EXCHANGES.name), cloud=refresher.get(CLOUD.name) or (),
                           lists=tuple(x for x in (refresher.get(n) for n in LIST_NAMES if n in refresher.sources) if x),
                           networks=refresher.get(NETWORKS.name))


def describe_host(host, refresher, hints=None, origin=None):
    """describe_ip facts for a remote host's detail dict (as /api/host builds it), or None for local/private ones."""
    if not host or host.get("kind") != "remote":
        return None
    asn = host.get("asn") or {}
    names = host.get("names") or []
    return pewpath.describe_ip(host["ip"], asn=asn.get("asn") or None, as_name=asn.get("name") or None,
                               geo=host.get("geo"), name=host.get("hostname") or (names[-1] if names else None),
                               data=bundle(refresher), hints=hints, origin=origin, now=time.time())


_hop_cache = {}


def _stamp(refresher):
    return tuple((x["name"], x["fetched_at"], x["expired"]) for x in refresher.status()) if refresher else ()


def annotate_hops(hops, refresher, hints=None):
    """Add `provider` ({value, confidence}) and `badges` to each public hop dict of a trace, in place; nothing else changes.
    Results are cached per address and per data version so a polled /api/routes stays cheap."""
    stamp = _stamp(refresher)
    if _hop_cache.get("stamp") != stamp or len(_hop_cache) > 20000:
        _hop_cache.clear()
        _hop_cache["stamp"] = stamp
    data = None
    for h in hops or ():
        if not h.get("ip") or h.get("private"):
            continue
        key = (h["ip"], h.get("asn"), h.get("as_name"), h.get("name"))
        if key not in _hop_cache:
            data = data or bundle(refresher)
            f = pewpath.describe_ip(h["ip"], asn=h.get("asn") or None, as_name=h.get("as_name") or None,
                                    name=h.get("name") or None, data=data, hints=hints, now=time.time())
            p = f.get("provider")
            _hop_cache[key] = ({"value": p["value"], "confidence": p["confidence"]} if p else None, badges.from_facts(f, placement=False))
        prov, bl = _hop_cache[key]
        if prov:
            h["provider"] = prov
        if bl:
            h["badges"] = bl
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
