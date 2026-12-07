"""Custom traces: the page's Trace tool asks for a traceroute to any public host or address.

The target is checked here, not trusted from the page: a name is resolved on the server, only global addresses are
allowed (so the tool cannot be pointed at the machine's own network), and starts are rate limited. The trace itself runs
through Lookups.start_trace with custom=True, which keeps it out of the saved traces, the automatic queue, the hosts
list and the statistics: it lives in memory only, a few at a time, and is served from its own endpoint."""
import ipaddress
import re
import socket
import threading
import time
from collections import deque

MAX_CONCURRENT = 2      # custom traces running at once
MIN_GAP = 2.0           # seconds between two starts
PER_HOUR = 30           # starts per hour
NAME_RE = re.compile(r"^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.?$", re.I)


def parse_target(text):
    """The host part of what was typed: a name, an IPv4 or an IPv6 address. A pasted URL or a host:port is cut down to
    its host. Returns '' when nothing usable is left."""
    s = str(text or "").strip()
    s = re.sub(r"^[a-z][a-z0-9+.-]*://", "", s, flags=re.I)
    s = re.split(r"[/?#]", s, maxsplit=1)[0]
    s = s.rpartition("@")[2]
    if s.startswith("["):
        return s[1:].partition("]")[0]
    if s.count(":") == 1:   # host:port (a bare IPv6 address has several colons)
        s = s.partition(":")[0]
    return s.strip().rstrip(".") if len(s) <= 253 else ""


def classify(ip):
    """(ok, why): ok when the address is global, why names the kind of address a refused one is."""
    a = ipaddress.ip_address(ip)
    if a.version == 6 and a.ipv4_mapped:
        a = a.ipv4_mapped
    if a.is_loopback:
        return False, "a loopback address"
    if a.is_link_local:
        return False, "a link-local address"
    if a.is_multicast:
        return False, "a multicast address"
    if a.is_unspecified:
        return False, "an unspecified address"
    if a.version == 4 and a in ipaddress.ip_network("100.64.0.0/10"):
        return False, "a carrier-grade NAT address"
    if a.is_private:
        return False, "a private address"
    if not a.is_global:
        return False, "a reserved address"
    return True, ""


def resolve(host, getaddrinfo=socket.getaddrinfo):
    """Addresses for a host name, first answer first, without repeats; [] when it does not resolve."""
    try:
        infos = getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        return []
    out = []
    for info in infos:
        ip = info[4][0].partition("%")[0]
        if ip not in out:
            out.append(ip)
    return out


class Gate:
    """Rate limit for starts: one per MIN_GAP seconds, PER_HOUR per hour."""

    def __init__(self, clock=time.time):
        self.clock, self.lock, self.starts = clock, threading.Lock(), deque()

    def allow(self):
        """None when a start may go ahead (and counts it), else how many seconds to wait."""
        with self.lock:
            now = self.clock()
            while self.starts and now - self.starts[0] > 3600:
                self.starts.popleft()
            if self.starts and now - self.starts[-1] < MIN_GAP:
                return MIN_GAP - (now - self.starts[-1])
            if len(self.starts) >= PER_HOUR:
                return 3600 - (now - self.starts[0])
            self.starts.append(now)
            return None


def start(lookups, gate, body, resolver=resolve):
    """(payload, http status) for a start request {target}. The trace is started when everything checks out."""
    raw = body.get("target") if isinstance(body, dict) else None
    host = parse_target(raw) if isinstance(raw, str) else ""
    if not host:
        return {"error": "type a host name or an IP address"}, 400
    try:
        ip, name = str(ipaddress.ip_address(host)), ""
        addrs = [ip]
    except ValueError:
        if not NAME_RE.match(host):
            return {"error": "that is not a host name or an IP address"}, 400
        name, addrs = host.lower(), resolver(host)
        if not addrs:
            return {"error": f"{host} does not resolve"}, 400
        ip = addrs[0]
    ok, why = classify(ip)
    if not ok:
        return {"error": f"{ip} is {why}: only public addresses can be traced here"}, 400
    running = [t for t in list(lookups.running.values()) if t.get("custom")]
    if len(running) >= MAX_CONCURRENT:
        return {"error": f"{MAX_CONCURRENT} custom traces are already running; wait for one to finish or cancel it"}, 429
    wait = gate.allow()
    if wait is not None:
        return {"error": f"too many traces started; try again in {int(wait) + 1} s", "retry_after": int(wait) + 1}, 429
    res = lookups.start_trace(ip, custom=True)
    if res.get("error"):
        return res, 400
    return {"ok": True, "ip": ip, "target": host, "name": name, "addresses": addrs[:8], "family": 6 if ":" in ip else 4}, 200
