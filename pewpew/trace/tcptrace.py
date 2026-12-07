"""The TCP-SYN fallback for traceroute: when the usual UDP probes get nowhere, the same tracer is run again with TCP probes at a
service port (443, then 80), which firewalls usually let through. The pure parts live here: what counts as reaching the destination,
when to retry, which of two runs reached further and how they are combined, and which arguments the system traceroute takes.

No raw sockets of our own and no sudo: the system traceroute does the sending (setuid on macOS). Where it cannot send TCP probes
(Linux without root, a build without the option) the first attempt finds out, one line says so, and traces go on as UDP only."""
import ipaddress
import sys

from ..packets import netaddr

PORTS = (443, 80)
RETRY_GAP = 3600     # one fallback per prefix per this many seconds for the automatic traces
TCP_WAIT = 45        # longest one TCP run may take, seconds


def _same(a, b):
    try:
        return ipaddress.ip_address(a) == ipaddress.ip_address(b)
    except ValueError:
        return False


def reached(hops, ip):
    """True when a hop is the destination itself."""
    return any(h.get("ip") and _same(h["ip"], ip) for h in hops)


def upto(hops, ip):
    """The hops up to and including the first one that is the destination (all of them when none is). Nothing past it is part of
    the path: a run of silent rows there only means that run did not hear the destination answer."""
    for i, h in enumerate(hops):
        a = h.get("ip") if isinstance(h, dict) else None
        if a and (a == ip or _same(a, ip)):
            return hops[:i + 1]
    return hops


def last_ttl(hops):
    """The highest ttl that answered (0 when none did)."""
    return max((h["ttl"] for h in hops if h.get("ip")), default=0)


def needs_retry(hops, ip):
    """A global destination that the trace did not reach (the usual reason is probes filtered somewhere along the way)."""
    try:
        if not netaddr.is_public(ipaddress.ip_address(ip)):
            return False
    except ValueError:
        return False
    return not reached(hops, ip)


def further(new, old, ip):
    """True when the `new` run got further than `old`: it reached the destination and the other did not, or, with neither having
    reached it, its last answer is at a higher ttl."""
    rn, ro = reached(new, ip), reached(old, ip)
    if rn != ro:
        return rn
    return last_ttl(new) > last_ttl(old)


def combine(new, old, ip):
    """The hops of a TCP run that replaces a UDP one: every TCP hop, except where TCP got no answer at a ttl that UDP did, which
    keeps its UDP answer (each hop says which method found it). A hop both found at that ttl stays the UDP one, the object the
    page may already have shown. The list is as long as the longer of the two, but ends at the destination (upto)."""
    by_old = {h["ttl"]: h for h in old}
    out = []
    for h in new:
        o = by_old.get(h["ttl"])
        if o and o.get("ip") and (not h.get("ip") or _same(h["ip"], o["ip"])):
            out.append(o)
        else:
            out.append(h)
    seen = {h["ttl"] for h in new}
    out += [h for h in old if h["ttl"] not in seen]
    return upto(sorted(out, key=lambda h: h["ttl"]), ip)


def args(version, port, platform=None):
    """Extra traceroute arguments for TCP probes at `port`, or None when this system's traceroute has no way to send them (the IPv6
    tracer on macOS). macOS adds the probe's number to the port unless -e holds it, so without it a "443" run probes 444, 445, ..."""
    plat = platform or sys.platform
    if plat == "darwin":
        return None if version == 6 else ["-P", "tcp", "-p", str(port), "-e"]
    return ["-T", "-p", str(port)]


def unusable(hops, returncode, stderr=""):
    """Why a TCP run cannot be used on this system, or '' when it can. A run that was refused leaves no hop at all and a failing
    exit (no privileges for raw packets, an option the build lacks)."""
    if hops or returncode in (0, None, -9, -15):
        return ""
    text = " ".join((stderr or "").split())[:120]
    return text or f"traceroute exited with status {returncode}"
