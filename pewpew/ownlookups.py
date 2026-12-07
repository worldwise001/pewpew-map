"""Tell pewpew's own traffic apart from everything else, by connection.

The optional lookups and downloads (PeeringDB, RIPEstat, RDAP, Team Cymru, Shodan, IPinfo, range, geofeed and cable
downloads, PoP probes, the router poller) are connections from the machine being watched, so left alone they would show
up as shots to those services. `install()` wraps `socket.socket.connect`, which every connection this process opens goes
through, and records the exact connection: protocol, local port, remote address and remote port. Another program talking
to the same service uses another local port, so it stays on the map.

Not covered: name lookups through the system resolver (the C library or a separate daemon sends them, not this process's
Python sockets), and the traceroute and ping child processes, which `State.is_own_trace` handles by target.
"""
import collections
import ipaddress
import socket
import threading
import time

TTL = 120      # seconds a connection stays known after it was opened or last seen: covers FINs and retransmits
MAX = 4096     # most connections held


def _norm(ip):
    ip = ip.split("%", 1)[0]
    if ":" not in ip:
        return ip
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    return str(a.ipv4_mapped) if a.ipv4_mapped else a.compressed


class Registry:
    def __init__(self, ttl=TTL, maxsize=MAX, clock=time.time):
        self.ttl, self.maxsize, self.clock = ttl, maxsize, clock
        self._seen = collections.OrderedDict()   # (tr, lport, rip, rport) -> [local ip or "", last seen]; oldest first
        self._lock = threading.Lock()

    def add(self, tr, lip, lport, rip, rport):
        """Record one connection. lip "" or a wildcard: the local address is not known."""
        key = (tr, lport, _norm(rip), rport)
        lip = "" if lip in ("0.0.0.0", "::") else _norm(lip)
        with self._lock:
            self._seen[key] = [lip, self.clock()]
            self._seen.move_to_end(key)
            while len(self._seen) > self.maxsize:
                self._seen.popitem(last=False)

    def __len__(self):
        return len(self._seen)

    def _hit(self, key, lip, self_ips):
        e = self._seen.get(key)
        if e is None or not (lip == e[0] if e[0] else lip in self_ips):
            return False
        now = self.clock()
        with self._lock:
            if now - e[1] > self.ttl or key not in self._seen:
                self._seen.pop(key, None)
                return False
            e[1] = now
            self._seen.move_to_end(key)
        return True

    def matches(self, r, self_ips):
        """"out" for a packet sent on a recorded connection, "in" for one received on it, else None. Two dict
        lookups per packet."""
        tr = r.get("tr")
        if not self._seen or (tr != "tcp" and tr != "udp"):
            return None
        if self._hit((tr, r["sport"], r["dst"], r["dport"]), r["src"], self_ips):
            return "out"
        if self._hit((tr, r["dport"], r["src"], r["sport"]), r["dst"], self_ips):
            return "in"
        return None


registry = Registry()
_installed = False


def _before(sock, address, connect):
    """What to record about a connection about to be made: (tr, local ip, local port, remote ip, remote port), with the
    port fixed by binding first, so the very first packet can be matched. None when the socket is not an IP one."""
    if sock.family not in (socket.AF_INET, socket.AF_INET6):
        return None
    tr = {socket.SOCK_STREAM: "tcp", socket.SOCK_DGRAM: "udp"}.get(sock.type & 0xF)
    if tr is None:
        return None
    rip, rport = address[0], address[1]
    ipaddress.ip_address(rip.split("%", 1)[0])   # a name (resolved inside connect): recorded afterwards instead
    if sock.getsockname()[1] == 0:
        sock.bind(("::" if sock.family == socket.AF_INET6 else "0.0.0.0", 0))
    with socket.socket(sock.family, socket.SOCK_DGRAM) as probe:   # which source address the route picks; sends nothing
        connect(probe, address)
        lip = probe.getsockname()[0]
    return tr, lip, sock.getsockname()[1], rip, rport


def _wrap(reg, orig, raw_connect):
    def connect(self, address):
        try:
            conn = _before(self, address, raw_connect)
            if conn:
                reg.add(*conn)
        except (OSError, ValueError, TypeError, IndexError):
            conn = None
        try:
            return orig(self, address)
        finally:
            if conn is None:
                try:
                    tr = "tcp" if self.type & 0xF == socket.SOCK_STREAM else "udp"
                    here, there = self.getsockname(), self.getpeername()
                    if self.family in (socket.AF_INET, socket.AF_INET6):
                        reg.add(tr, here[0], here[1], there[0], there[1])
                except (OSError, ValueError, TypeError, IndexError):
                    pass
    return connect


def install(reg=None):
    """Record every connection this process opens from here on."""
    global _installed
    uninstall()
    reg = registry if reg is None else reg
    raw = socket.socket.connect   # the C method, inherited
    socket.socket.connect = _wrap(reg, raw, raw)
    socket.socket.connect_ex = _wrap(reg, socket.socket.connect_ex, raw)
    _installed = True


def uninstall():
    global _installed
    if _installed:
        del socket.socket.connect, socket.socket.connect_ex
        _installed = False
