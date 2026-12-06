"""Suggestions: what the map saw but could not identify well, grouped so a person can tell the project what it is.

Pure. `build` takes candidates (remote public addresses with the facts the map holds) and returns a short list of
groups, one per (network, hostname pattern). Nothing leaves the machine: the browser shows the list, the user edits and
sends it themselves. What a group may contain is deliberately small: a network (ASN and name), a hostname pattern,
a few public names, a count of distinct addresses and the generic reasons. Never an IP address, a count of packets or
bytes, a time, a port, a MAC, a process, a LAN or own name, or anything about which services were used.
"""
import ipaddress
import re
import time

import pewpath

MAX_GROUPS = 50
MAX_SAMPLES = 4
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


def reasons_for(place, facts, name):
    """Short generic reasons an address is unidentified, from pewpath's verdicts."""
    out = []
    pv = (place or {}).get("value") or {}
    if pv.get("unplaced") or pv.get("coarse"):
        out.append("not placed (country only)" if pv.get("cc") else "not placed")
    elif pv.get("anycast") and not pv.get("pop"):
        out.append("anycast address with no place")
    elif pv.get("edge") and not pv.get("pop"):
        out.append("edge network with no place")
    elif (place or {}).get("confidence") == "low" and pv.get("via") not in ("name", "pop"):
        out.append("place from GeoIP only")
    if name and pv.get("via") != "name" and (pv.get("unplaced") or pv.get("coarse") or pv.get("approx")):
        out.append("name did not place it")
    if not (facts.get("provider") or facts.get("cloud") or facts.get("exchange")):
        nt = facts.get("network_type")
        if not nt or nt.get("value") in (None, "", "unknown"):
            out.append("network type unknown")
    return out


def build(cands, hints=None, data=None, own=(), now=None, limit=MAX_GROUPS):
    """cands: iterable of {"ip", "name", "asn", "as_name", "evidence"} where evidence is pewpath.place's input
    ({geo, asn, name}). `own` lists this machine's addresses (LAN and public) so no name carrying one is shown.
    Returns [{asn, network, pattern, count, samples, reasons}] most-seen first, at most `limit`."""
    groups = {}
    own = {o for o in own if o}
    seen_ips = set()
    for c in sorted(cands, key=lambda c: not c.get("name")):   # a named record of an address wins over an unnamed one
        ip = c.get("ip") or ""
        try:
            a = ipaddress.ip_address(ip)
        except ValueError:
            continue
        if not a.is_global or ip in own or ip in seen_ips:
            continue
        seen_ips.add(ip)
        name = public_name(c.get("name"), ip, own)
        place = pewpath.place(c.get("evidence") or {"geo": {}, "asn": c.get("asn"), "name": c.get("name")}, hints)
        facts = pewpath.describe_ip(ip, asn=c.get("asn") or None, as_name=c.get("as_name") or None,
                                    name=c.get("name") or None, data=data, hints=hints, now=now or time.time())
        why = reasons_for(place, facts, name)
        if not why:
            continue
        asn = c.get("asn") or 0
        pat = pattern_of(name) if name else ""
        if not asn and not pat:
            continue   # nothing to tell the project: no network and no name pattern
        g = groups.setdefault((asn, pat), {"asn": asn, "network": (c.get("as_name") or "")[:80], "pattern": pat,
                                           "count": 0, "samples": [], "reasons": {}})
        g["count"] += 1
        if name and name not in g["samples"] and len(g["samples"]) < MAX_SAMPLES:
            g["samples"].append(name)
        for r in why:
            g["reasons"][r] = g["reasons"].get(r, 0) + 1
    out = sorted(groups.values(), key=lambda g: (-g["count"], g["asn"], g["pattern"]))[:limit]
    for g in out:
        g["reasons"] = sorted(g["reasons"], key=lambda r: -g["reasons"][r])
        g["samples"].sort()
    return out


def gather(state, lookups, evidence, max_age=7 * 86400):
    """Candidates from live remote hosts and the router hops of saved traces. Memory and the store are read; nothing else."""
    cands = []
    with state.lock:
        for h in state.hosts.values():
            if h.kind != "remote":
                continue
            m = h.meta()
            ev = evidence(h.geo, (h.asn or {}).get("asn"))
            # a live host's names mix reverse DNS with names read from traffic (SNI, DNS answers), which would say
            # which services are used: only a cached reverse-DNS name is used, never those
            ptr = (lookups.store.get("rdns", h.ip, 7 * 86400) or {}).get("name", "")
            cands.append({"ip": h.ip, "name": ptr, "asn": (m["asn"] or {}).get("asn"), "as_name": (m["asn"] or {}).get("name"), "evidence": ev})
    for _ip, _at, hops in lookups.store.latest_traces(time.time() - max_age):
        for h in pewpath.place_path(hops, hints=lookups.hints)["hops"]:
            if h.get("ip") and not h.get("private"):
                cands.append({"ip": h["ip"], "name": h.get("name") or "", "asn": h.get("asn"), "as_name": h.get("as_name"),
                              "evidence": {"geo": h.get("geo") or {}, "asn": h.get("asn"), "name": h.get("name") or None}})
    return cands

