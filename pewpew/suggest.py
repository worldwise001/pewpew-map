"""Suggestions: the few things the map could not identify that are worth telling the project about.

Two kinds only, both high signal; everything ordinary (a generic unplaced host, one low-traffic address, anything that
already resolves) is left out:

* **name**: a hyperspecific reverse-DNS name that carries a location- or site-looking token (a glued airport or CLLI
  style code like `fra1` or `sttlwa01`, a city glued to a role like `ashburnbk`, `site-12`) which pewpath's rules and
  hints do not place. Ranked by the traffic of the hosts whose saved routes pass through it.
* **entity**: a network (ASN) with a real share of the traffic or many hosts that pewpath's tables do not know (no
  provider, cloud, exchange, edge/anycast or network type), shown with its share and how long it has been seen.

Pure. Nothing leaves the machine: the browser shows the list and the user reviews, edits and sends it themselves.
An item holds a network (ASN and name) or a public reverse-DNS name, the token that made it interesting, a coarse
traffic bucket and a count of paths or hosts. Never an IP address, an exact byte or packet count, a port, a MAC, a
process, a local or own name, or a name read from traffic (SNI, DNS answers), which would say which services are used.
"""
import ipaddress
import re
import time

import pewpath

LOCAL_SUFFIXES = (".local", ".lan", ".home", ".internal", ".localdomain", ".home.arpa", ".intranet", ".corp", ".private",
                  ".fritz.box", ".in-addr.arpa", ".ip6.arpa")
SLD = {"co", "com", "net", "org", "ac", "gov", "edu", "ne", "or"}   # second-level labels under a country code
NAME_RE = re.compile(r"^(?=.{4,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z]{2,}$")


def public_name(name, ip, own=()):
    """The hostname made safe to show, or "" when it must not appear: a local name, a name that is not a plain
    hostname, or one that spells one of our own addresses. The host's own address, spelled in its name, is masked."""
    n = (name or "").strip().rstrip(".").lower()
    if not NAME_RE.match(n) or n.endswith(LOCAL_SUFFIXES) or n in ("localhost",):
        return ""
    for mine in own:
        if mine and (mine in n or mine.replace(".", "-") in n):
            return ""
    try:
        octets = ip.split(".") if ipaddress.ip_address(ip).version == 4 else []
    except ValueError:
        return ""
    if octets:   # a peer's address spelled out in its own name (either order): show the shape, not the address
        for seq in (octets, octets[::-1]):
            n = re.sub(r"(?<![0-9])" + r"[-._]".join(seq) + r"(?![0-9])", "n-n-n-n", n)
    return n


def pattern_of(name):
    """`*.example.net` for a hostname (the registered domain, with country second levels like .co.uk kept whole)."""
    labels = name.split(".")
    if len(labels) < 3:
        return ""
    keep = 3 if len(labels[-1]) == 2 and labels[-2] in SLD else 2
    return "*." + ".".join(labels[-keep:])


MAX_NAMES = 30
MAX_ENTITIES = 20
ENTITY_MIN_SHARE = 0.02   # an unknown network is listed from this share of the remote traffic (bytes)...
ENTITY_MIN_HOSTS = 10     # ...or from this many distinct hosts
SHARE_BUCKETS = ((0.10, "10%+"), (0.05, "5-10%"), (0.02, "2-5%"), (0.01, "1-2%"), (0.001, "0.1-1%"))
# interface, role and access-network words: a label made of these is not a place or a site
ROLE = frozenset("""ae xe et ge te be fe gi po lo lag vlan bond bundle ethernet eth ten tengig gig hu fa vl irb ip
core edge border agg access dist gw rtr router switch sw fw lb pe ce cr br ar bb dr er mx srv server host node pool
dyn dynamic cust customer static dsl adsl ppp pppoe cable cpe dhcp hsd vps cloud web mail ns dns cdn api ntp
ipv ptr rev gateway ccr owr rcr xcr ier spine leaf tor ether port channel vip fx fh hundredgige
tengige ten gigabit pc ve irb juniper arista cisco""".split())
ROLE_END = ("core", "gw", "cr", "br", "sw", "rtr", "ar", "er", "ir")   # a role glued to a letter or two: ibr, ecore, jungw
SITE_RE = re.compile(r"^(site|pop|dc|colo|pod|metro)-?\d{1,3}$")
CODE_RE = re.compile(r"^([a-z]{3,8})\d{1,3}$")


def site_tokens(name, hints=None):
    """Location- or site-looking tokens in the host part of a reverse-DNS name (not its registered domain):
    `fra1`-style code+number, a city name with a role glued on (`ashburnbk`), `site-12`. [] for an ordinary name.
    A code pewpath already knows (an airport code, say) is not a token: if such a name stays unplaced the cause is not a
    missing rule (a ping or a country contradicted it)."""
    labels = name.lower().split(".")
    pat = pattern_of(name)
    host = labels[:len(labels) - (len(pat.split(".")) - 1)] if pat else labels[:-2]
    out = []
    for label in host:
        for part in re.split(r"[-_]", label):
            if not part or part in ROLE or part.isdigit():
                continue
            m = CODE_RE.match(part)
            if m and m.group(1) not in ROLE and not m.group(1).endswith(ROLE_END) and part not in out \
                    and not pewpath.from_hostname(f"x.{part}.example.net", None, hints)[0]:
                out.append(part)
            elif part.isalpha() and len(part) >= 7 and not pewpath.city_lookup(part) \
                    and any(pewpath.city_lookup(part[:k]) for k in range(len(part) - 2, 4, -1)):
                out.append(part)   # a city glued to a role: its longer prefix is a place, the whole is not
    for label in host:
        if SITE_RE.match(label) and label not in out:
            out.append(label)
    return out[:3]


def share_bucket(share):
    """A traffic share as a coarse label ("" below 0.1%): the page never shows exact amounts."""
    return next((label for floor, label in SHARE_BUCKETS if share >= floor), "")


def entity_wanted(share, hosts):
    return share >= ENTITY_MIN_SHARE or hosts >= ENTITY_MIN_HOSTS


def resolved(place):
    """True when pewpath placed the thing from its name (or a PoP): nothing to suggest."""
    pv = (place or {}).get("value") or {}
    return pv.get("via") in ("name", "pop") or bool(pv.get("pop"))


def known_network(asn, facts, hints):
    """True when pewpath's tables say something about this network (a provider, cloud, exchange, network type,
    edge, anycast, mobile or place hint)."""
    if any(facts.get(k) for k in ("provider", "cloud", "exchange", "network_type")):
        return True
    return bool(hints) and any(asn in getattr(hints, k, ()) for k in
                               ("provider_asns", "edge_asns", "anycast_asns", "asn_places", "mobile_asns", "own_datacenter_asns"))


def name_items(hops, hints=None, own=(), limit=MAX_NAMES):
    """hops: [{"ip", "name", "asn", "as_name", "evidence", "weight", "path"}] (weight: bytes of the traffic whose route
    passes it, path: an opaque id of that route). Returns the unresolved site-looking names, heaviest first."""
    own = {o for o in own if o}
    by = {}
    for h in hops:
        ip = h.get("ip") or ""
        try:
            if not ipaddress.ip_address(ip).is_global or ip in own:
                continue
        except ValueError:
            continue
        name = public_name(h.get("name"), ip, own)
        if not name or "n-n-n-n" in name:
            continue   # no name, a local one, or a peer's address spelled in it (residential style): not hyperspecific
        e = by.get(name)
        if e is None:
            toks = site_tokens(name, hints)
            if not toks or resolved(pewpath.place(h.get("evidence") or {"geo": {}, "asn": h.get("asn"), "name": h.get("name")}, hints)):
                by[name] = False
                continue
            e = by[name] = {"name": name, "pattern": pattern_of(name), "asn": h.get("asn") or 0,
                            "network": (h.get("as_name") or "")[:80], "tokens": toks, "weight": 0.0, "paths": set()}
        if e is False:
            continue
        e["weight"] += h.get("weight") or 0
        e["paths"].add(h.get("path"))
    items = [e for e in by.values() if e]
    items.sort(key=lambda e: (-e["weight"], -len(e["paths"]), e["name"]))
    return items[:limit]


def entity_items(hosts, total, hints=None, data=None, now=None, limit=MAX_ENTITIES):
    """hosts: [{"ip", "asn", "as_name", "bytes", "first"}]; total: bytes over all remote hosts. Networks pewpath does not
    know that carry real traffic or many hosts, biggest first."""
    nets = {}
    for h in hosts:
        if h.get("asn"):
            n = nets.setdefault(h["asn"], {"asn": h["asn"], "network": (h.get("as_name") or "")[:80], "hosts": 0,
                                           "bytes": 0.0, "first": None, "ip": h["ip"]})
            n["hosts"] += 1
            n["bytes"] += h.get("bytes") or 0
            f = h.get("first")
            n["first"] = f if n["first"] is None or (f is not None and f < n["first"]) else n["first"]
    out = []
    now = now or time.time()
    for n in nets.values():
        share = n["bytes"] / total if total else 0
        if not entity_wanted(share, n["hosts"]):
            continue
        facts = pewpath.describe_ip(n["ip"], asn=n["asn"], as_name=n["network"] or None, data=data, hints=hints, now=now)
        if known_network(n["asn"], facts, hints):
            continue
        out.append({"asn": n["asn"], "network": n["network"], "hosts": n["hosts"], "share": share,
                    "size": share_bucket(share), "seen_days": max(0, int((now - n["first"]) // 86400)) if n["first"] else 0})
    out.sort(key=lambda e: (-e["share"], -e["hosts"], e["asn"]))
    return out[:limit]


def build(data, hints=None, bundle=None, own=(), now=None):
    """data: gather()'s result. Returns {"names": [...], "entities": [...]}: each item has `kind` and only coarse facts."""
    total = data.get("total") or 0
    names = []
    for e in name_items(data.get("hops") or (), hints, own):
        share = e["weight"] / total if total else 0
        names.append({"kind": "name", "name": e["name"], "pattern": e["pattern"], "asn": e["asn"], "network": e["network"],
                      "tokens": e["tokens"], "size": share_bucket(share), "paths": len(e["paths"]),
                      "reasons": ["name carries " + ", ".join(e["tokens"]) + " but is not placed by pewpath's rules or hints"]})
    ents = [{"kind": "entity", "asn": e["asn"], "network": e["network"], "hosts": e["hosts"], "size": e["size"],
             "seen_days": e["seen_days"], "reasons": ["no provider, network type, edge or place known for this network"]}
            for e in entity_items(data.get("hosts") or (), total, hints, bundle, now)]
    return {"names": names, "entities": ents}


def gather(state, lookups, evidence, max_age=7 * 86400):
    """What build needs, read from live memory and the saved traces: {"hosts", "hops", "total"}.
    `evidence(geo, asn)` is the server's place_evidence. Names are reverse-DNS names only (saved traces): a live host's
    names also include ones read from traffic (SNI, DNS answers), which would say which services are used."""
    hosts, hops, bytes_of, total = [], [], {}, 0.0
    with state.lock:
        for h in state.hosts.values():
            if h.kind != "remote":
                continue
            b = h.bytes_in + h.bytes_out
            bytes_of[h.ip] = b
            total += b
            asn = h.asn or ({"asn": h.geo.get("asn"), "name": h.geo.get("as_name", "")} if h.geo and h.geo.get("asn") else {})
            hosts.append({"ip": h.ip, "asn": asn.get("asn"), "as_name": asn.get("name"), "bytes": b, "first": h.first})
    for dst, _at, trace in lookups.store.latest_traces(time.time() - max_age):
        placed = lookups.place_path(trace)
        for hop in placed["hops"] if placed else trace:
            if hop.get("ip") and not hop.get("private") and hop.get("name"):
                hops.append({"ip": hop["ip"], "name": hop["name"], "asn": hop.get("asn"), "as_name": hop.get("as_name"),
                             "evidence": {"geo": hop.get("geo") or {}, "asn": hop.get("asn"), "name": hop["name"]},
                             "weight": bytes_of.get(dst, 0), "path": dst})
    return {"hosts": hosts, "hops": hops, "total": total}
