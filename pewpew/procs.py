"""Which local program owns a connection: a best guess for this machine's own traffic.

A timer polls the operating system's socket table (`lsof` on macOS, `ss` on Linux) and keeps a map from
(protocol, local port, remote address, remote port) to the program's name. `State.ingest` asks it about every packet
this machine sends or receives, and each remote host collects a tally of the names it saw.

It is a guess, and says so in the UI. Connections shorter than the poll interval are never seen, unconnected UDP
sockets (DNS, QUIC listeners, mDNS) have no remote end to match, and a process that has exited by the next poll
leaves nothing behind. Only this machine's own connections can be attributed: nothing here says what another
machine on the LAN is running.

Privacy: process names live in memory and are served only to the page that asks for a host. They are never written
to the SQLite store and never appear in snapshots. Standard library only; if the tool is missing or not permitted
the poll finds nothing and the feature stays quiet.
"""
import ipaddress
import re
import shutil
import subprocess
import threading
import time

POLL_EVERY = 3.0        # seconds between socket-table reads
KEEP = 20               # program names kept per host
TIMEOUT = 8


def norm_ip(s):
    """Canonical text of an address: brackets and zone id dropped, IPv6 compressed and lowercase."""
    s = s.strip("[]").split("%", 1)[0]
    if ":" in s:
        try:
            return ipaddress.ip_address(s).compressed
        except ValueError:
            return s.lower()
    return s


def _split_endpoint(ep):
    """'1.2.3.4:80' or '[::1]:80' or '*:80' -> (address, port) or None."""
    host, sep, port = ep.rpartition(":")
    if not sep or not port.isdigit():
        return None
    return norm_ip(host), int(port)


def parse_lsof(text):
    """Parse `lsof -F pcPn` output into {(proto, lport, rip, rport): (name, pid)}. Listening and unconnected
    sockets (no '->') are skipped: they have no remote end to match."""
    out = {}
    pid = name = proto = None
    for line in text.splitlines():
        if not line:
            continue
        tag, val = line[0], line[1:]
        if tag == "p":
            pid, name, proto = (int(val) if val.isdigit() else None), None, None
        elif tag == "c":
            name = val
        elif tag == "P":
            proto = val.lower()
        elif tag == "n" and "->" in val and name and proto in ("tcp", "udp"):
            a, _, b = val.partition("->")
            l, r = _split_endpoint(a), _split_endpoint(b.split(" ", 1)[0])
            if l and r:
                out[(proto, l[1], r[0], r[1])] = (name, pid)
    return out


_SS_PROC = re.compile(r'\("([^"]*)",pid=(\d+)')


def parse_ss(text):
    """Parse `ss -H -tunp` output (netid state recv-q send-q local peer users:(...))."""
    out = {}
    for line in text.splitlines():
        f = line.split()
        if len(f) < 7 or f[0] not in ("tcp", "udp"):
            continue
        m = _SS_PROC.search(line)
        l, r = _split_endpoint(f[4]), _split_endpoint(f[5])
        if m and l and r and r[1]:
            out[(f[0], l[1], r[0], r[1])] = (m.group(1), int(m.group(2)))
    return out


def lsof_name(name):
    """lsof escapes spaces and other bytes in command names as \\xNN; undo that."""
    return re.sub(r"\\x([0-9a-fA-F]{2})", lambda m: chr(int(m.group(1), 16)), name)


def read_table(run=subprocess.run, which=shutil.which):
    """One snapshot of the socket table, or {} when the tool is missing, not permitted or slow."""
    if which("lsof"):
        cmd, parse = ["lsof", "-nP", "+c", "0", "-iTCP", "-iUDP", "-F", "pcPn"], parse_lsof   # +c 0: whole names, not nine letters
    elif which("ss"):
        cmd, parse = ["ss", "-H", "-tunp"], parse_ss
    else:
        return {}
    try:
        p = run(cmd, capture_output=True, text=True, timeout=TIMEOUT, errors="replace")
    except (OSError, subprocess.SubprocessError):
        return {}
    table = parse(p.stdout or "")
    return {k: (lsof_name(n), pid) for k, (n, pid) in table.items()}


class Attribution:
    """The latest socket table plus a short memory, so a connection that closed a moment ago still matches the
    packets that trail it (a FIN, a last ACK)."""

    GRACE = 15.0   # seconds an entry outlives its last sighting

    def __init__(self, reader=read_table, clock=time.time):
        self.reader, self.clock = reader, clock
        self.table = {}      # key -> (name, pid, last seen)
        self.lock = threading.Lock()
        self.enabled = True

    def refresh(self):
        now = self.clock()
        fresh = self.reader()
        with self.lock:
            for k, (n, pid) in fresh.items():
                self.table[k] = (n, pid, now)
            for k in [k for k, v in self.table.items() if now - v[2] > self.GRACE]:
                del self.table[k]

    def lookup(self, proto, lport, rip, rport):
        with self.lock:
            v = self.table.get((proto, lport, rip, rport))
        return (v[0], v[1]) if v else None

    def run(self, every=POLL_EVERY):
        while True:
            try:
                self.refresh()
            except Exception:   # a poll must never take the server down
                pass
            time.sleep(every)


def tally(apps, name, ts):
    """Count one packet for `name` in a host's {name: [packets, last]} dict, keeping at most KEEP names."""
    e = apps.get(name)
    if e is None:
        if len(apps) >= KEEP:
            del apps[min(apps, key=lambda k: apps[k][1])]
        apps[name] = [1, ts]
    else:
        e[0] += 1
        e[1] = ts


def ranked(apps, limit=5):
    """[{name, count, last}] busiest first, for the API."""
    top = sorted(apps.items(), key=lambda kv: (-kv[1][0], -kv[1][1]))[:limit]
    return [{"name": n, "count": c, "last": last} for n, (c, last) in top]
