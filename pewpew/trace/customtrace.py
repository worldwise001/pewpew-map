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

from ..packets import netaddr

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
    if netaddr.is_public(a):
        return True, ""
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


# ------------------------------------------------------------------ showing a run
# A custom run is shown to the page on a schedule: each hop is looked up first (name, network, owner, GeoIP), then revealed, one every
# REVEAL_GAP seconds but never more than MAX_LAG after it was found, and then pinged a few times, spaced out. The page only draws the hops
# the server has revealed, so a hop never shows up unplaced and then moves.
REVEAL_GAP = 0.7    # seconds between two hops appearing
MAX_LAG = 4.0       # a hop is never shown later than this after it answered
PREP_WAIT = 6.0     # longest wait for one hop's lookups
PINGS = 4           # echo requests per hop
PING_SPACE = 1.0    # seconds between two of them
PING_TIMEOUT = 3    # seconds one echo request may take
PING_CAP = 160      # echo requests per trace
PING_SLOTS = threading.BoundedSemaphore(6)   # at most this many echo requests at once, over every custom trace


def reveal_at(arrival, prev_reveal, gap=None, max_lag=None):
    """When a hop that answered at `arrival` is shown, the one before it having been shown at `prev_reveal`: a gap after the
    previous one, never before it answered and never more than max_lag after."""
    gap, max_lag = REVEAL_GAP if gap is None else gap, MAX_LAG if max_lag is None else max_lag
    return min(max(arrival, prev_reveal + gap), arrival + max_lag)


def schedule(arrivals, gap=None, max_lag=None):
    """The reveal time of every hop, given when each answered (in order)."""
    out, prev = [], float("-inf")
    for a in arrivals:
        prev = reveal_at(a, prev, gap, max_lag)
        out.append(prev)
    return out


def _prep(lk, hop):
    """Everything the page shows for one hop, before it is shown: its name, network, owner and a fresh GeoIP fix."""
    ip = hop.get("ip")
    if not ip or hop.get("private"):
        return
    name = lk.rdns_cached(ip)
    asn = lk.asn_for([ip]).get(ip)
    owner = "" if asn else lk._owner(ip)
    with lk.lock:
        hop["name"] = name
        if asn:
            hop.update(asn=asn["asn"], as_name=asn.get("name", ""), prefix=asn.get("prefix", ""))
        elif owner:
            hop["owner"] = owner
    lk._fresh_geo([hop])


def _ping_hop(lk, t, hop, version, sleep=time.sleep):
    """PINGS echo requests to one hop, PING_SPACE apart; each result (ms, or None for no reply) lands in hop['pings'] as it arrives."""
    try:
        for k in range(PINGS):
            with lk.lock:
                if t.get("cancel") or t["ping_n"] >= PING_CAP:
                    return
                t["ping_n"] += 1
            started = time.time()
            with PING_SLOTS:
                with lk.lock:
                    lk.ended[hop["ip"]] = time.time()   # our echo and its reply stay out of the map (Lookups.tracing_targets)
                rtt = lk._ping_once(hop["ip"], version, count=1, timeout=PING_TIMEOUT)
            with lk.lock:
                lk.ended[hop["ip"]] = time.time()
                hop["pings"].append(rtt)
            if k < PINGS - 1:
                sleep(max(0.0, PING_SPACE - (time.time() - started)))
    finally:
        with lk.lock:
            t["pinging"] -= 1


def present(lk, t, version, sleep=time.sleep):
    """Runs beside a custom trace: prepares each hop as it answers, shows it on schedule and starts its pings. Ends when the trace is
    over and every hop has been shown (or the run was cancelled); the pings go on a little longer (t['pinging'] counts them)."""
    with lk.lock:
        t.update(presenting=True, pinging=0, ping_n=0)
    seen, preps, objs, i, prev = [], [], [], 0, float("-inf")
    try:
        while True:
            with lk.lock:
                hops, over, cancel = list(t["hops"]), t["status"] != "running", t.get("cancel")
            n = len(hops)
            if cancel:
                return
            for j in range(min(len(objs), n)):   # a TCP retry replaced some hops (in place): they get their lookups, and are shown again
                cur = hops[j]
                if cur is not objs[j]:
                    objs[j] = cur
                    with lk.lock:
                        cur["pings"] = []
                    preps[j] = threading.Thread(target=_prep, args=(lk, cur), daemon=True)
                    preps[j].start()
                    seen[j] = time.time()
                    i = min(i, j)
            del preps[n:], objs[n:], seen[n:]   # the retry reached the destination sooner: the rows past it are gone
            i = min(i, n)
            while len(preps) < n:   # each hop's lookups start as soon as it answers, side by side
                hop = hops[len(preps)]
                with lk.lock:
                    hop["pings"] = []
                th = threading.Thread(target=_prep, args=(lk, hop), daemon=True)
                th.start()
                preps.append(th)
                objs.append(hop)
                seen.append(time.time())
            if i < n and hops[i].get("ready"):   # kept from before a retry: already shown and pinged
                i += 1
                continue
            if i < n:
                preps[i].join(max(0.0, seen[i] + PREP_WAIT - time.time()))
                wait = reveal_at(seen[i], prev) - time.time()
                if wait > 0:
                    sleep(min(wait, 0.25))
                    continue   # looks again: the run may have been cancelled meanwhile
                hop = hops[i]
                prev = time.time()
                with lk.lock:
                    hop["ready"] = True
                    ping = bool(hop.get("ip")) and not hop.get("private") and classify(hop["ip"])[0] and not t.get("cancel")
                    if ping:
                        t["pinging"] += 1
                if ping:
                    threading.Thread(target=_ping_hop, args=(lk, t, hop, version), daemon=True).start()
                i += 1
            elif over:
                return
            else:
                sleep(0.1)
    finally:
        with lk.lock:
            t["presenting"] = False
