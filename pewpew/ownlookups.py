"""Keep pewpew's own lookup traffic off its own map.

The optional lookups (PeeringDB, RIPEstat, RDAP, Team Cymru, Shodan, range and cable downloads) are
outbound connections from the machine being watched, so left alone they would show up as shots to
peeringdb.com and friends. The address a lookup really connects to comes from the resolver, so
`install()` wraps `socket.getaddrinfo` and records every address it returns. The registry is bounded
and short-lived: an address is only matched for a few seconds after it was resolved, and only on the
ports the lookups use. Shared CDN addresses could hide real traffic for that window; that is the
price, and `--show-own-lookups` turns the whole thing off.
"""
import socket
import threading
import time

TTL = 20            # seconds an address stays registered after the last time it was resolved
MAX = 512           # most addresses held
PORTS = frozenset({80, 443, 43})   # remote ports the lookups use (HTTP, HTTPS, whois)


class Registry:
    def __init__(self, ttl=TTL, maxsize=MAX, clock=time.time):
        self.ttl, self.maxsize, self.clock = ttl, maxsize, clock
        self._seen = {}
        self._lock = threading.Lock()

    def add(self, ip):
        now = self.clock()
        with self._lock:
            self._seen[ip] = now
            if len(self._seen) > self.maxsize:
                for k in [k for k, t in self._seen.items() if now - t > self.ttl]:
                    del self._seen[k]
                while len(self._seen) > self.maxsize:
                    del self._seen[min(self._seen, key=self._seen.get)]

    def __contains__(self, ip):
        with self._lock:
            t = self._seen.get(ip)
        return t is not None and self.clock() - t <= self.ttl

    def __len__(self):
        return len(self._seen)

    def matches(self, r, self_ips):
        """True for a TCP packet between this machine and a registered address on a lookup port."""
        if r.get("tr") != "tcp":
            return False
        if r["src"] in self_ips:
            return r["dport"] in PORTS and r["dst"] in self
        if r["dst"] in self_ips:
            return r["sport"] in PORTS and r["src"] in self
        return False


registry = Registry()
_orig = None


def install(reg=None):
    """Wrap socket.getaddrinfo so each resolved address lands in the registry."""
    global _orig
    uninstall()
    reg = registry if reg is None else reg
    _orig = socket.getaddrinfo

    def getaddrinfo(*a, **kw):
        res = _orig(*a, **kw)
        for fam, _t, _p, _c, sa in res:
            if fam in (socket.AF_INET, socket.AF_INET6):
                reg.add(sa[0].split("%")[0])
        return res
    socket.getaddrinfo = getaddrinfo


def uninstall():
    global _orig
    if _orig is not None:
        socket.getaddrinfo, _orig = _orig, None
