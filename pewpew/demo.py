"""Demo traffic: packets that look like a live capture does in aggregate, from the made-up world in demoworld.py.

The mix follows what a real capture looks like, not any real host: nearly all traffic is encrypted and on port 443, bare TCP
(acknowledgements) is the largest protocol label, then TLS, with QUIC, DNS, mDNS, ARP, SSH, STUN, NTP and WireGuard small; half the
packets are the minimum size and a tenth are full-size; about one TCP packet in a hundred is a retransmission and a few DNS answers
fail; and a handful of destinations carry nearly all of the bytes while a long tail of small ones appears now and then. Inbound
packets carry the TTL a real sender would have started with less the hops to it, so the page's passive hop estimate works.

`Traffic` is deterministic for a seed (the same records in the same order) and does no sleeping or clock reading of its own;
`run` paces it in real time."""
import bisect
import random
import time

from . import demoworld, tcptrace
from .geo import Geo
from .lookups import Lookups

ME = "192.168.1.23"
LAN = [("192.168.1.10", "demo-speaker", "Sonos"), ("192.168.1.31", "demo-tv", "Google"), ("192.168.1.44", "demo-phone", "Apple, Inc."),
       ("192.168.1.52", "demo-hub", "Espressif"), ("192.168.1.77", "demo-nas", "Raspberry Pi"), ("192.168.1.120", "demo-printer", "Ubiquiti")]
SCANNERS = [f"198.51.100.{n}" for n in range(240, 255)]   # unsolicited inbound probes, from addresses outside the world's routers
RATE = 60.0         # packets per second, on average
DRIFT_EVERY = 45.0  # seconds between small changes in who is busiest

# (kind, weight): what a packet is. Weights follow the protocol mix of live traffic.
KINDS = [("tcp", 55.0), ("tls", 27.0), ("quic", 2.4), ("udp", 2.0), ("wireguard", 1.0), ("mdns", 0.9), ("dns", 0.8), ("arp", 0.5),
         ("ssh", 0.5), ("ssl", 0.4), ("icmp6", 0.3), ("stun", 0.3), ("ntp", 0.2), ("icmp", 0.2), ("lan", 0.7)]


def size(rng):
    """A packet length: half are minimum size acknowledgements, a few in ten are full."""
    u = rng.random()
    if u < 0.30:
        return 54
    if u < 0.52:
        return rng.randint(55, 76)
    if u < 0.76:
        return rng.randint(77, 189)
    if u < 0.90:
        return int(190 + rng.random() ** 2 * 1050)
    return rng.choice((1514, 1514, 1514, 1294, 1242, 1448 + 66))


class Traffic:
    def __init__(self, seed=7, world=None, watch=None, gateway="192.168.1.1", me=ME):
        self.rng = random.Random(seed)
        self.w = world or demoworld.world()
        self.me, self.gw, self.watch = me, gateway, watch   # watch: an address the scanners aim at, or None
        self.dests = self.w.dests
        self.weights = [d.share ** 1.8 for d in self.dests]   # a few carry nearly everything
        self.drift_at = None
        self._rebuild()
        self.kinds, self.cum_kinds = [k for k, _ in KINDS], []
        t = 0.0
        for _, wgt in KINDS:
            t += wgt
            self.cum_kinds.append(t)
        self.ports = {}   # destination address -> the local port its current connection uses
        self.last = {}    # kind -> the previous destination, so a conversation has a few packets in a row

    def _rebuild(self):
        t, self.cum = 0.0, []
        for x in self.weights:
            t += x
            self.cum.append(t)

    def _drift(self, ts):
        if self.drift_at is None:
            self.drift_at = ts + DRIFT_EVERY
        elif ts >= self.drift_at:
            self.drift_at = ts + DRIFT_EVERY
            self.weights = [max(0.05, w * self.rng.lognormvariate(0, 0.35)) if w > 1 else max(0.05, w * self.rng.lognormvariate(0, 0.2))
                            for w in self.weights]
            self._rebuild()

    def dest(self, only=None):
        if only:
            pool = [d for d in self.dests if only(d)]
            return self.rng.choice(pool)
        return self.dests[min(bisect.bisect_left(self.cum, self.rng.random() * self.cum[-1]), len(self.dests) - 1)]

    def local_port(self, ip):
        p = self.ports.get(ip)
        if p is None or self.rng.random() < 0.004:
            p = self.ports[ip] = self.rng.randint(49152, 65000)
            if len(self.ports) > 4000:
                self.ports.clear()
        return p

    # ------------------------------------------------------------------ one packet
    def next(self, ts):
        """(seconds to wait before this packet, the record) for the packet at `ts`."""
        self._drift(ts)
        rng = self.rng
        delay = rng.expovariate(RATE)
        kind = self.kinds[min(bisect.bisect_left(self.cum_kinds, rng.random() * self.cum_kinds[-1]), len(self.kinds) - 1)]
        if kind == "lan":
            kind = rng.choice(("lan", "lan", "scan" if self.watch else "lan"))
        r = getattr(self, "_" + kind)(ts)
        return delay, r

    def base(self, ts, **kw):
        r = {"ts": ts, "len": 60, "n": 1, "src": "", "dst": "", "smac": "", "vendor": "", "proto": "", "info": "", "sport": 0, "dport": 0,
             "sni": "", "dhcp_name": "", "answers": (), "qname": "", "tr": "tcp"}
        r.update(kw)
        return r

    def _ends(self, d, sport_remote, inbound=None):
        """(src, dst, sport, dport, smac) for a packet between this machine and `d`, in a random direction unless given."""
        inbound = self.rng.random() < 0.52 if inbound is None else inbound
        lp = self.local_port(d.ip)
        if inbound:
            return d.ip, self.me, sport_remote, lp, ""
        return self.me, d.ip, lp, sport_remote, "02:00:00:00:00:01"

    def _flags(self, r, info_core):
        rng = self.rng
        u = rng.random()
        info = info_core
        if u < 0.010:
            info = "[TCP Retransmission] " + info
        elif u < 0.0125:
            info = "[TCP Spurious Retransmission] " + info
        elif u < 0.0128:
            info = "[TCP Fast Retransmission] " + info
        r["info"] = info
        r["rst"] = rng.random() < 0.003
        r["fin"] = rng.random() < 0.01
        return r

    def _remote_tcp(self, ts, proto, port, only=None):
        d = self.dest(only)
        src, dst, sp, dp, smac = self._ends(d, port)
        inbound = src == d.ip
        ln = size(self.rng)
        if proto in ("TCP",) and self.rng.random() < 0.55:
            ln = 54 if not inbound else min(ln, 66)   # bare TCP is mostly acknowledgements and window updates
        r = self.base(ts, len=ln, src=src, dst=dst, tr="tcp", proto=proto, sport=sp, dport=dp, smac=smac,
                      tlen=max(0, ln - 66), ack=True)
        if inbound:
            r["ttl"] = self.w.passive_ttl(d.ip, self.rng)
        if proto.startswith("TLS") and not inbound and self.rng.random() < 0.025:
            r["sni"] = d.name
        return self._flags(r, f"{sp} → {dp} [ACK] Len={r['tlen']}")

    def _tcp(self, ts):
        return self._remote_tcp(ts, "TCP", 443)

    def _tls(self, ts):
        return self._remote_tcp(ts, self.rng.choice(("TLSv1.2", "TLSv1.2", "TLSv1.3")), 443)

    def _ssl(self, ts):
        return self._remote_tcp(ts, "SSL", 993, only=lambda d: d.org == "hosting")

    def _ssh(self, ts):
        return self._remote_tcp(ts, "SSHv2", 22, only=lambda d: d.org == "code")

    def _udp_to(self, ts, proto, port, only=None, length=None):
        d = self.dest(only)
        src, dst, sp, dp, smac = self._ends(d, port)
        r = self.base(ts, len=length or size(self.rng), src=src, dst=dst, tr="udp", proto=proto, sport=sp, dport=dp, smac=smac,
                      info=f"{sp} → {dp} Len={max(0, (length or 100) - 42)}")
        if src == d.ip:
            r["ttl"] = self.w.passive_ttl(d.ip, self.rng)
        return r

    def _quic(self, ts):
        return self._udp_to(ts, "QUIC", 443, only=lambda d: d.org in ("search", "video", "cdn", "social"))

    def _udp(self, ts):
        return self._udp_to(ts, "UDP", 443, only=lambda d: d.org in ("cdn", "cloud"))

    def _wireguard(self, ts):
        return self._udp_to(ts, "WireGuard", 41641, only=lambda d: d.org == "hosting", length=self.rng.choice((74, 148, 1426)))

    def _stun(self, ts):
        return self._udp_to(ts, "STUN", 3478, only=lambda d: d.name.startswith("stun."), length=self.rng.choice((62, 90)))

    def _ntp(self, ts):
        return self._udp_to(ts, "NTP", 123, only=lambda d: d.name.startswith("ntp."), length=90)

    def _icmp(self, ts):
        d = self.dest(lambda d: not d.v6)
        inbound = self.rng.random() < 0.5
        if self.rng.random() < 0.15:   # an error from the path: unreachable or time exceeded
            r = self.base(ts, len=70, src=d.ip, dst=self.me, tr="icmp", proto="ICMP", info="Destination unreachable (Port unreachable)",
                          icmp_type=3, ttl=self.w.passive_ttl(d.ip, self.rng))
            return r
        src, dst = (d.ip, self.me) if inbound else (self.me, d.ip)
        return self.base(ts, len=98, src=src, dst=dst, tr="icmp", proto="ICMP", icmp_type=0 if inbound else 8,
                         info="Echo (ping) " + ("reply" if inbound else "request"), ttl=self.w.passive_ttl(d.ip, self.rng) if inbound else 0)

    def _icmp6(self, ts):
        return self.base(ts, len=86, src="fe80::1", dst="ff02::1", tr="icmp", proto="ICMPv6", info="Router Advertisement", icmp6=True,
                         icmp_type=134)

    def _dns(self, ts):
        rng = self.rng
        d = self.dest(lambda d: bool(d.name))
        if rng.random() < 0.5:   # the question
            return self.base(ts, len=rng.randint(70, 90), src=self.me, dst=self.gw, tr="udp", proto="DNS", sport=53001 + rng.randint(0, 9),
                             dport=53, smac="02:00:00:00:00:01", info=f"Standard query A {d.name}")
        u = rng.random()
        rcode = 3 if u < 0.08 else 2 if u < 0.09 else 0   # a few answers fail
        answers = [d.ip] if rcode == 0 else ()
        why = "No such name" if rcode == 3 else "Server failure"
        return self.base(ts, len=rng.randint(90, 140), src=self.gw, dst=self.me, tr="udp", proto="DNS", sport=53, dport=53001,
                         info=f"Standard query response {d.name}" if rcode == 0 else "Standard query response, " + why,
                         answers=answers, qname=d.name if rcode == 0 else "", rcode=rcode)

    def _mdns(self, ts):
        rng = self.rng
        ip, name, vend = rng.choice(LAN)
        i = [x[0] for x in LAN].index(ip)
        announce = rng.random() < 0.3
        return self.base(ts, len=rng.randint(80, 220), src=ip, dst="224.0.0.251", tr="udp", proto="MDNS", sport=5353, dport=5353,
                         smac="02:00:00:00:01:%02x" % i, vendor=vend, info="Standard query response" if announce else "Standard query",
                         answers=[ip] if announce else (), qname=f"{name}.local" if announce else "")

    def _arp(self, ts):
        rng = self.rng
        ip, _, vend = rng.choice(LAN)
        i = [x[0] for x in LAN].index(ip)
        return self.base(ts, len=60, src=ip, dst=rng.choice((self.me, self.gw)), tr="l2", proto="ARP", smac="02:00:00:00:01:%02x" % i,
                         vendor=vend, info="Who has 192.168.1.1? Tell " + ip)

    def _lan(self, ts):
        rng = self.rng
        i = rng.randrange(len(LAN))
        ip, _, vend = LAN[i]
        dst = rng.choice((self.me, self.gw, "255.255.255.255", rng.choice(LAN)[0]))
        proto, port = rng.choice((("SSDP", 1900), ("UDP", 5678), ("UDP", 41641)))
        return self.base(ts, len=rng.randint(60, 400), src=ip, dst=dst, tr="udp", proto=proto, sport=port, dport=port,
                         smac="02:00:00:00:01:%02x" % i, vendor=vend, info="lan chatter")

    def _scan(self, ts):
        rng = self.rng
        ip = rng.choice(SCANNERS)
        port = rng.choice((22, 22, 23, 80, 443, 445, 3389, 5900, 8080, 6379))
        sp = rng.randint(1025, 65535)
        return self.base(ts, len=60, src=ip, dst=self.watch, tr="tcp", proto="TCP", info=f"{sp} → {port} [SYN]", sport=sp, dport=port,
                         syn=True, ack=False)


def run(state, args, info=None):
    """Feed `state` with demo packets in real time, for ever."""
    me = next((ip for ip in sorted(state.self_ips) if "." in ip), ME)
    state.self_ips.add(me)
    state.gateway = state.gateway or "192.168.1.1"
    watch = None
    if state.watch:
        watch = str(next(state.watch[0][0].hosts(), state.watch[0][0].network_address))
    tr = Traffic(getattr(args, "demo_seed", 7), watch=watch, gateway=state.gateway, me=me)
    while True:
        delay, r = tr.next(time.time())
        state.ingest(r)
        time.sleep(delay)


# ---------------------------------------------------------------------- lookups: no network, the world answers
class DemoGeo(Geo):
    """GeoIP for the demo: the world's own records for its addresses, the real databases for anything else."""

    def lookup(self, ip):
        g = demoworld.world().geo(ip)
        return g if g is not None else super().lookup(ip)


class DemoPops:
    """Stands in for the CDN PoP finder: nothing to probe, and home is downtown Toronto whatever machine runs the demo."""

    def get(self):
        return {}

    def whereami(self):
        return {"lat": demoworld.HOME[0], "lon": demoworld.HOME[1], "city": demoworld.HOME_CITY, "src": "demo"}

    def wan_ip(self):
        return None

    def run(self):
        pass


def hop_dict(w, ttl, ip, rtt, method):
    """One hop as a saved trace holds it, with the name, network and place the lookups would have found."""
    h = {"ttl": ttl, "ip": ip, "rtt": rtt, "geo": None, "name": "", "private": False, "method": method}
    if ip in (demoworld.GATEWAY, demoworld.GATEWAY6):
        h["private"] = True
    elif ip:
        h["geo"], h["name"] = w.geo(ip), w.rdns(ip)
        a = w.asn(ip)
        if a:
            h.update(asn=a["asn"], as_name=a["name"], prefix=a["prefix"])
        elif w.owner(ip):
            h["owner"] = w.owner(ip)
    return h


def mark_boundaries(hops):
    """as_change on each hop whose AS number differs from the last one seen (what Lookups._enrich does)."""
    prev = None
    for h in hops:
        if h.get("asn"):
            h["as_change"] = prev is not None and h["asn"] != prev
            prev = h["asn"]


def run_trace(w, ip, rng, probe=None):
    """A finished trace's hops, the way Lookups makes one: a UDP run, then TCP probes when it did not get there, keeping whichever got
    further. Returns (hops, tried), tried being the TCP runs made."""
    hops = [hop_dict(w, ttl, hip, rtt, "udp") for ttl, hip, rtt in w.trace(ip, rng, "udp")]
    tried = []
    if tcptrace.needs_retry(hops, ip):
        for port in tcptrace.PORTS:
            cand = [hop_dict(w, ttl, hip, rtt, "tcp") for ttl, hip, rtt in w.trace(ip, rng, "tcp")]
            tried.append({"method": "tcp", "port": port, "reached": tcptrace.reached(cand, ip), "last_ttl": tcptrace.last_ttl(cand)})
            if tcptrace.further(cand, hops, ip):
                hops = tcptrace.combine(cand, hops, ip)
                tried[-1]["kept"] = True
                break
    mark_boundaries(hops)
    return hops, tried


def seed_traces(store, now, seed=7, w=None):
    """Saved traces for every demo destination, one to three runs each, so the routes and their history are there from the start."""
    w = w or demoworld.world()
    rng = random.Random(seed ^ 0xBEEF)
    for i, d in enumerate(w.dests):
        for k in range(i % 3, -1, -1):   # oldest first
            started = now - (k * 5400 + 300 + rng.random() * 3000)
            hops, _ = run_trace(w, d.ip, rng)
            store.save_trace({"ip": d.ip, "started": started, "finished": started + rng.uniform(5, 25), "status": "done", "hops": hops})


class DemoLookups(Lookups):
    """Lookups with the network taken out: traces, pings, names and networks come from the world, so the Trace tool and the
    background tracer work offline and reveal nothing about the machine that runs them."""

    HOP_DELAY = 0.08   # seconds between two hops appearing, as the real tool prints them

    def __init__(self, *a, seed=7, **kw):
        super().__init__(*a, **kw)
        self.world = demoworld.world()
        self.rng = random.Random(seed ^ 0x51ED)
        self.resolver = self.world.resolve   # the Trace tool resolves demo names, never the real DNS

    def capabilities(self):
        return {**super().capabilities(), "trace": True}

    def _probe(self, t, into, version, max_hops, namers, method="udp", extra=(), wait=90):
        for ttl, ip, rtt in self.world.trace(t["ip"], self.rng, method):
            if t.get("cancel") or (into and into[-1]["ttl"] >= t.get("end_ttl", max_hops + 1)):
                break
            time.sleep(self.HOP_DELAY)
            with self.lock:
                into.append(hop_dict(self.world, ttl, ip, rtt, method))
        return 0, ""

    def _probe_args(self, method, version, port):
        return []   # the world answers every method, whatever this system's traceroute can send

    def _tcp_fallback(self, t, version, max_hops, namers):
        for port in tcptrace.PORTS:
            cand = []
            self._probe(t, cand, version, max_hops, namers, "tcp")
            if t.get("cancel"):
                return
            with self.lock:
                t.setdefault("tried", []).append({"method": "tcp", "port": port, "reached": tcptrace.reached(cand, t["ip"]),
                                                  "last_ttl": tcptrace.last_ttl(cand)})
                if tcptrace.further(cand, t["hops"], t["ip"]):
                    t["hops"][:] = tcptrace.combine(cand, t["hops"], t["ip"])
                    t["method"], t["tcp_port"] = "tcp", port
                    return

    def _enrich(self, t, namers):
        with self.lock:
            mark_boundaries(t["hops"])

    def _annotate_bgp(self, t):
        prev = None
        for h in t["hops"]:
            if h.get("asn"):
                if prev and h["asn"] != prev:
                    h["rel"] = "upstream" if h["asn"] == demoworld.ORGS["transit"][0] or prev == demoworld.ORGS["isp"][0] else "downstream"
                prev = h["asn"]

    def rdns_cached(self, ip):
        return self.world.rdns(ip)

    def asn_for(self, ips):
        out = {ip: a for ip in dict.fromkeys(ips) if (a := self.world.asn(ip))}
        for v in out.values():
            self.as_names.setdefault(v["asn"], v["name"])
        return out

    def _owner(self, ip):
        return self.world.owner(ip)

    def _rdap(self, ip):
        return {"found": False}

    def asn_details(self, asn):
        return {"asn": asn, "name": self.as_names.get(asn, ""), "peeringdb": None, "neighbours": None, "errors": []}

    def ix_prefixes(self):
        return {4: [], 6: []}

    def _ix_names(self, asn):
        return set()

    def registry_place(self, ip, cc=None):
        return None

    def _ping_once(self, ip, version, count=3, timeout=12):
        time.sleep(0.05)
        return self.world.ping(ip, self.rng)
