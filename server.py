#!/usr/bin/env python3
"""pewpew — live packet-capture "pew pew" map.

Runs tshark (libpcap) on an interface, aggregates packets into host/flow state,
geolocates remote IPs offline via Wireshark's mmdbresolve + a MaxMind .mmdb,
and streams batched events to the browser over Server-Sent Events.

Stdlib only. Usage:  python3 server.py [-i en0] [--port 8765] [--demo]
"""
import argparse
import collections
import ipaddress
import json
import os
import queue
import random
import re
import shutil
import socket
from concurrent.futures import ThreadPoolExecutor
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
WS_BIN = "/Applications/Wireshark.app/Contents/MacOS"

FIELDS = [
    "frame.time_epoch", "frame.len",
    "eth.src", "eth.dst", "eth.src.oui_resolved",
    "ip.src", "ip.dst", "ipv6.src", "ipv6.dst",
    "arp.src.proto_ipv4", "arp.dst.proto_ipv4",
    "tcp.srcport", "tcp.dstport", "udp.srcport", "udp.dstport",
    "_ws.col.protocol", "_ws.col.info",
    "dns.flags.response", "dns.qry.name", "dns.a", "dns.aaaa",
    "tls.handshake.extensions_server_name", "http.host", "dhcp.option.hostname",
]
F = {name: i for i, name in enumerate(FIELDS)}

# ---------------------------------------------------------------- helpers


def find_tool(name):
    p = shutil.which(name)
    if p:
        return p
    p = os.path.join(WS_BIN, name)
    return p if os.path.exists(p) else None


def find_mmdb(explicit):
    cands = [explicit, os.environ.get("PEWPEW_MMDB"),
             os.path.join(HERE, "GeoLite2-City.mmdb"),
             "/usr/local/share/GeoIP/GeoLite2-City.mmdb",
             "/opt/homebrew/share/GeoIP/GeoLite2-City.mmdb",
             "/usr/share/GeoIP/GeoLite2-City.mmdb"]
    for c in cands:
        if c and os.path.exists(c):
            return c
    return None


def classify(ip):
    """-> 'local' | 'multicast' | 'remote'"""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return "remote"
    if a.is_multicast or ip == "255.255.255.255" or ip.endswith(".255"):
        return "multicast"
    if a.is_private or a.is_link_local or a.is_loopback or a.is_unspecified:
        return "local"
    return "remote"


def category(proto, sport, dport):
    p = (proto or "").upper()
    ports = {sport, dport}
    if p in ("DNS", "MDNS", "LLMNR", "NBNS") or 53 in ports:
        return "dns"
    if p == "QUIC" or (443 in ports and p == "UDP"):
        return "quic"
    if p.startswith("TLS") or p == "SSL" or p.startswith("HTTP2") or (443 in ports and p == "TCP"):
        return "tls"
    if p.startswith("HTTP") or 80 in ports:
        return "http"
    if p == "SSH" or 22 in ports:
        return "ssh"
    if p.startswith("ICMP") and p != "ICMPV6":
        return "icmp"
    if p in ("ARP", "DHCP", "DHCPV6", "SSDP", "ICMPV6") or p.startswith("IGMP"):
        return "lan"
    if p == "TCP":
        return "tcp"
    return "udp"


def local_addrs(iface):
    ips, gw = set(), None
    try:
        out = subprocess.run(["ifconfig", iface], capture_output=True, text=True, timeout=3).stdout
        for m in re.finditer(r"inet6? ([0-9a-f:.]+)", out):
            ips.add(m.group(1).split("%")[0])
    except Exception:
        pass
    try:
        out = subprocess.run(["route", "-n", "get", "default"], capture_output=True, text=True, timeout=3).stdout
        m = re.search(r"gateway: (\S+)", out)
        gw = m.group(1) if m else None
    except Exception:
        pass
    return ips, gw

# ---------------------------------------------------------------- geo


class Geo:
    """Offline GeoIP via Wireshark's mmdbresolve (stdin/stdout protocol)."""

    def __init__(self, mmdb):
        self.cache, self.lock = {}, threading.Lock()
        self.q = queue.Queue()
        self.on_result = lambda ip, g: None
        self.proc = None
        tool = find_tool("mmdbresolve")
        if mmdb and tool:
            self.proc = subprocess.Popen([tool, "-f", mmdb], stdin=subprocess.PIPE,
                                         stdout=subprocess.PIPE, text=True, bufsize=1)
            threading.Thread(target=self._reader, daemon=True).start()
            threading.Thread(target=self._writer, daemon=True).start()

    def lookup(self, ip):
        with self.lock:
            if ip in self.cache:
                return self.cache[ip]
            self.cache[ip] = None  # pending
        if self.proc:
            self.q.put(ip)
        return None

    def _writer(self):
        while True:
            ip = self.q.get()
            try:
                self.proc.stdin.write(ip + "\n")
                self.proc.stdin.flush()
            except Exception:
                return

    def _reader(self):
        cur, rec = None, {}
        for line in self.proc.stdout:
            line = line.rstrip("\n")
            if line.startswith("[") and line.endswith("]"):
                cur, rec = line[1:-1], {}
            elif line.startswith("# End"):
                if cur and cur != "init":
                    g = {}
                    if "location.latitude" in rec:
                        g = {"lat": float(rec["location.latitude"]),
                             "lon": float(rec["location.longitude"]),
                             "radius": rec.get("location.accuracy_radius", "")}
                    for k, src in (("country", "country.names.en"), ("cc", "country.iso_code"),
                                   ("city", "city.names.en")):
                        if rec.get(src):
                            g[k] = rec[src]
                    with self.lock:
                        self.cache[cur] = g
                    self.on_result(cur, g)
                cur = None
            elif cur and ": " in line:
                k, v = line.split(": ", 1)
                rec[k.strip()] = v.strip()

# ---------------------------------------------------------------- state


class Host:
    __slots__ = ("ip", "kind", "mac", "vendor", "names", "geo", "bytes_in", "bytes_out",
                 "pkts", "protos", "ports", "peers", "first", "last", "recent", "rate")

    def __init__(self, ip, kind, ts):
        self.ip, self.kind = ip, kind
        self.mac = self.vendor = ""
        self.names = collections.OrderedDict()
        self.geo = None
        self.bytes_in = self.bytes_out = self.pkts = 0
        self.protos, self.ports, self.peers = collections.Counter(), collections.Counter(), collections.Counter()
        self.first = self.last = ts
        self.recent = collections.deque(maxlen=100)
        self.rate = collections.deque(maxlen=120)  # [sec, bytes, pkts]

    def add_name(self, n):
        if n and n not in self.names:
            self.names[n] = True
            while len(self.names) > 12:
                self.names.popitem(last=False)
            return True
        return False

    def meta(self):
        return {"ip": self.ip, "kind": self.kind, "mac": self.mac, "vendor": self.vendor,
                "names": list(self.names)[-3:], "geo": self.geo}

    def detail(self):
        d = self.meta()
        d.update(names=list(self.names), bytes_in=self.bytes_in, bytes_out=self.bytes_out,
                 pkts=self.pkts, first=self.first, last=self.last,
                 protos=self.protos.most_common(10), ports=self.ports.most_common(10),
                 peers=self.peers.most_common(15), recent=list(self.recent)[::-1],
                 rate=list(self.rate))
        return d


class State:
    def __init__(self, geo, self_ips, gateway):
        self.lock = threading.Lock()
        self.hosts = {}
        self.flows = {}
        self.geo = geo
        self.self_ips, self.gateway = self_ips, gateway
        self.pending = collections.Counter()
        self.pending_bytes = collections.Counter()
        self.dirty_meta = set()
        self.clients = []
        self.total_pkts = self.total_bytes = 0
        self.dns_map = {}
        self.rdns = None  # ThreadPoolExecutor when reverse DNS is enabled
        geo.on_result = self._geo_done

    def _ptr(self, ip):
        try:
            name = socket.gethostbyaddr(ip)[0]
        except (OSError, UnicodeError):
            return
        with self.lock:
            h = self.hosts.get(ip)
            if h is not None and not h.names:
                h.add_name(name)
                self.dirty_meta.add(ip)

    def _geo_done(self, ip, g):
        with self.lock:
            h = self.hosts.get(ip)
            if h:
                h.geo = g
                self.dirty_meta.add(ip)

    def _host(self, ip, ts):
        h = self.hosts.get(ip)
        if h is None:
            kind = classify(ip)
            if ip in self.self_ips:
                kind = "self"
            elif ip == self.gateway:
                kind = "gateway"
            h = Host(ip, kind, ts)
            if ip in self.dns_map:
                h.add_name(self.dns_map[ip])
            if kind == "remote":
                h.geo = self.geo.lookup(ip)
                if self.rdns and not h.names:
                    self.rdns.submit(self._ptr, ip)
            self.hosts[ip] = h
            self.dirty_meta.add(ip)
        return h

    def ingest(self, r):
        ts, ln, src, dst = r["ts"], r["len"], r["src"], r["dst"]
        cat = category(r["proto"], r["sport"], r["dport"])
        with self.lock:
            self.total_pkts += 1
            self.total_bytes += ln
            for ip in r["answers"]:  # DNS answer: IP -> queried name
                if len(self.dns_map) > 50000:
                    self.dns_map.clear()
                self.dns_map[ip] = r["qname"]
                if ip in self.hosts and self.hosts[ip].add_name(r["qname"]):
                    self.dirty_meta.add(ip)
            hs, hd = self._host(src, ts), self._host(dst, ts)
            if r["smac"] and hs.kind in ("local", "self", "gateway") and not hs.mac:
                hs.mac, hs.vendor = r["smac"], r["vendor"]
                self.dirty_meta.add(src)
            if r["sni"] and hd.add_name(r["sni"]):
                self.dirty_meta.add(dst)
            if r["dhcp_name"] and hs.add_name(r["dhcp_name"]):
                self.dirty_meta.add(src)
            sec = int(ts)
            pkt = [round(ts, 3), src, dst, r["proto"], ln, r["sport"], r["dport"], r["info"][:160]]
            sp, dp = r["sport"], r["dport"]
            port = min(sp, dp) if sp and dp else (sp or dp)
            for h, out in ((hs, True), (hd, False)):
                h.pkts += 1
                h.last = ts
                if out:
                    h.bytes_out += ln
                    h.peers[dst] += ln
                else:
                    h.bytes_in += ln
                    h.peers[src] += ln
                h.protos[r["proto"]] += 1
                if port:
                    h.ports[port] += 1
                h.recent.append(pkt)
                if h.rate and h.rate[-1][0] == sec:
                    h.rate[-1][1] += ln
                    h.rate[-1][2] += 1
                else:
                    h.rate.append([sec, ln, 1])
            key = (src, dst) if src < dst else (dst, src)
            f = self.flows.get(key)
            if f is None:
                f = self.flows[key] = {"ab": 0, "ba": 0, "pkts": 0, "protos": collections.Counter(),
                                       "recent": collections.deque(maxlen=100), "first": ts, "last": ts}
            f["pkts"] += 1
            f["last"] = ts
            f["ab" if src == key[0] else "ba"] += ln
            f["protos"][r["proto"]] += 1
            f["recent"].append(pkt)
            k = (src, dst, cat)
            self.pending[k] += 1
            self.pending_bytes[k] += ln

    def flush(self):
        with self.lock:
            ev = [[s, d, c, n, self.pending_bytes[(s, d, c)]] for (s, d, c), n in self.pending.items()]
            self.pending.clear()
            self.pending_bytes.clear()
            meta = [self.hosts[ip].meta() for ip in self.dirty_meta if ip in self.hosts]
            self.dirty_meta.clear()
            stats = {"pkts": self.total_pkts, "bytes": self.total_bytes, "hosts": len(self.hosts)}
        return ev, meta, stats

    def snapshot(self):
        with self.lock:
            return {"hosts": [h.meta() for h in self.hosts.values()],
                    "flows": [[a, b] for (a, b) in self.flows],
                    "self": sorted(self.self_ips), "gateway": self.gateway}

    def host_detail(self, ip):
        with self.lock:
            h = self.hosts.get(ip)
            return h.detail() if h else None

    def flow_detail(self, a, b):
        key = (a, b) if a < b else (b, a)
        with self.lock:
            f = self.flows.get(key)
            if not f:
                return None
            return {"a": self.hosts[key[0]].meta(), "b": self.hosts[key[1]].meta(),
                    "ab": f["ab"], "ba": f["ba"], "pkts": f["pkts"], "first": f["first"], "last": f["last"],
                    "protos": f["protos"].most_common(10), "recent": list(f["recent"])[::-1]}

    def prune(self, max_age=1800):
        cutoff = time.time() - max_age
        with self.lock:
            for k in [k for k, f in self.flows.items() if f["last"] < cutoff]:
                del self.flows[k]
            live = {ip for k in self.flows for ip in k}
            for ip in [ip for ip, h in self.hosts.items()
                       if h.last < cutoff and h.kind == "remote" and ip not in live]:
                del self.hosts[ip]

# ---------------------------------------------------------------- capture


def _int(s):
    try:
        return int(s.split(",")[0])
    except (ValueError, AttributeError):
        return 0


def parse_line(line):
    c = line.rstrip("\n").split("\t")
    if len(c) < len(FIELDS):
        c += [""] * (len(FIELDS) - len(c))

    def first(k):
        return c[F[k]].split(",")[0]

    src = first("ip.src") or first("ipv6.src") or first("arp.src.proto_ipv4")
    dst = first("ip.dst") or first("ipv6.dst") or first("arp.dst.proto_ipv4")
    if not src or not dst:
        return None
    try:
        ts = float(c[F["frame.time_epoch"]])
    except ValueError:
        ts = time.time()
    r = {"ts": ts, "len": _int(c[F["frame.len"]]), "src": src, "dst": dst,
         "smac": c[F["eth.src"]], "vendor": c[F["eth.src.oui_resolved"]],
         "proto": c[F["_ws.col.protocol"]] or "?", "info": c[F["_ws.col.info"]],
         "sport": _int(c[F["tcp.srcport"]]) or _int(c[F["udp.srcport"]]),
         "dport": _int(c[F["tcp.dstport"]]) or _int(c[F["udp.dstport"]]),
         "sni": first("tls.handshake.extensions_server_name") or first("http.host"),
         "dhcp_name": first("dhcp.option.hostname"), "answers": (), "qname": ""}
    if c[F["dns.flags.response"]].startswith(("1", "True")):
        qn = first("dns.qry.name")
        ans = [a for a in (c[F["dns.a"]] + "," + c[F["dns.aaaa"]]).split(",") if a]
        if qn and ans:
            r["answers"], r["qname"] = ans, qn
    return r


def run_tshark(state, args):
    tshark = find_tool("tshark")
    if not tshark:
        sys.exit("tshark not found (install Wireshark, or `brew install wireshark`)")
    cmd = [tshark, "-l", "-n", "-N", "m", "-Q", "-T", "fields",
           "-E", "separator=/t", "-E", "occurrence=a", "-E", "aggregator=,"]
    for f in FIELDS:
        cmd += ["-e", f]
    if args.pcap:
        cmd += ["-r", args.pcap]
    else:
        cmd += ["-i", args.iface]
        if args.filter:
            cmd += ["-f", args.filter]
    while True:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                             errors="replace", bufsize=1)
        threading.Thread(target=lambda: [print("tshark:", l.rstrip(), file=sys.stderr) for l in p.stderr],
                         daemon=True).start()
        last = None
        for line in p.stdout:
            r = parse_line(line)
            if not r:
                continue
            if args.pcap:  # replay at (scaled) original pacing
                if last is not None and r["ts"] > last:
                    time.sleep(min((r["ts"] - last) / args.speed, 1.0))
                last = r["ts"]
                r["ts"] = time.time()
            state.ingest(r)
        p.wait()
        if args.pcap:
            print("pcap replay finished; looping", flush=True)
            continue
        print(f"tshark exited ({p.returncode}); restarting in 3s", file=sys.stderr, flush=True)
        time.sleep(3)


DEMO_REMOTE = [("142.250.72.14", "www.google.com"), ("140.82.112.4", "github.com"),
               ("151.101.1.140", "reddit.com"), ("104.16.132.229", "cloudflare.com"),
               ("13.107.42.14", "outlook.office.com"), ("31.13.71.36", "facebook.com"),
               ("52.84.150.11", "d1.cloudfront.net"), ("160.79.104.10", "api.anthropic.com"),
               ("185.199.108.153", "github.io"), ("17.253.144.10", "apple.com"),
               ("95.101.10.5", "akamai.net"), ("8.8.8.8", None),
               ("103.102.166.224", "wikipedia.org"), ("210.140.92.183", "pixiv.net"),
               ("2.16.186.11", "bbc.co.uk"), ("200.147.67.142", "uol.com.br"),
               ("41.191.232.5", "example.co.za"), ("203.13.161.80", "example.com.au")]


def run_demo(state):
    me = next((ip for ip in sorted(state.self_ips) if "." in ip), "192.168.1.23")
    state.self_ips.add(me)
    gw = state.gateway or "192.168.1.1"
    state.gateway = gw
    lan = ["192.168.1.%d" % i for i in (10, 31, 44, 52, 77, 120)]
    vend = ["Sonos", "Google", "Apple, Inc.", "Raspberry Pi", "Espressif", "Ubiquiti"]
    base = {"smac": "", "vendor": "", "sni": "", "dhcp_name": "", "answers": (), "qname": ""}
    while True:
        r = random.random()
        ts = time.time()
        if r < 0.7:
            ip, name = random.choice(DEMO_REMOTE)
            proto, port = random.choice([("TLSv1.3", 443), ("TLSv1.3", 443), ("QUIC", 443), ("HTTP", 80), ("SSH", 22)])
            out = random.random() < 0.5
            src, dst = (me, ip) if out else (ip, me)
            state.ingest({**base, "ts": ts, "len": random.randint(60, 1500), "src": src, "dst": dst,
                          "smac": "02:00:00:00:00:01" if out else "", "vendor": "Apple, Inc." if out else "",
                          "proto": proto, "info": f"{50000 if out else port} → {port if out else 50000} demo",
                          "sport": 50000 if out else port, "dport": port if out else 50000,
                          "sni": (name or "") if out else ""})
        elif r < 0.8:
            ip, name = random.choice(DEMO_REMOTE)
            state.ingest({**base, "ts": ts, "len": 90, "src": gw, "dst": me, "proto": "DNS",
                          "info": f"Standard query response A {name}", "sport": 53, "dport": 53001,
                          "answers": [ip] if name else (), "qname": name or ""})
        else:
            i = random.randrange(len(lan))
            dst = random.choice([me, gw, "224.0.0.251", "255.255.255.255", random.choice(lan)])
            state.ingest({**base, "ts": ts, "len": random.randint(60, 400), "src": lan[i], "dst": dst,
                          "smac": "02:00:00:00:01:%02x" % i, "vendor": vend[i],
                          "proto": random.choice(["MDNS", "ARP", "SSDP", "UDP"]), "info": "demo lan chatter",
                          "sport": 5353, "dport": 5353})
        time.sleep(random.expovariate(60))

# ---------------------------------------------------------------- http


class Handler(BaseHTTPRequestHandler):
    state = None
    info = {}
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/events":
            return self._sse()
        if u.path == "/api/snapshot":
            return self._json({**self.state.snapshot(), **self.info})
        if u.path == "/api/host":
            d = self.state.host_detail(q.get("ip", ""))
            return self._json(d or {"error": "unknown host"}, 200 if d else 404)
        if u.path == "/api/flow":
            d = self.state.flow_detail(q.get("a", ""), q.get("b", ""))
            return self._json(d or {"error": "unknown flow"}, 200 if d else 404)
        path = "index.html" if u.path in ("/", "") else u.path.lstrip("/")
        full = os.path.realpath(os.path.join(STATIC, path))
        if not full.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(full):
            return self._json({"error": "not found"}, 404)
        ctype = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                 ".json": "application/json"}.get(os.path.splitext(full)[1], "application/octet-stream")
        with open(full, "rb") as fh:
            b = fh.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(b)

    def _sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        q = queue.Queue(maxsize=100)
        self.state.clients.append(q)
        try:
            while True:
                try:
                    msg = q.get(timeout=15)
                except queue.Empty:
                    msg = ": ping\n\n"
                self.wfile.write(msg.encode())
                self.wfile.flush()
        except OSError:
            pass
        finally:
            self.state.clients.remove(q)


def broadcaster(state, interval):
    n = 0
    while True:
        time.sleep(interval)
        n += 1
        ev, meta, stats = state.flush()
        if not ev and not meta and n % 10:
            continue
        msg = "data: " + json.dumps({"ev": ev, "meta": meta, "stats": stats}) + "\n\n"
        for q in list(state.clients):
            try:
                q.put_nowait(msg)
            except queue.Full:
                pass  # slow client: drop frame
        if n % 600 == 0:
            state.prune()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-i", "--iface", default=None, help="capture interface (default: default-route iface)")
    ap.add_argument("-f", "--filter", default="", help="BPF capture filter, e.g. 'not port 22'")
    ap.add_argument("-r", "--pcap", help="replay a pcap/pcapng file instead of live capture")
    ap.add_argument("--speed", type=float, default=1.0, help="pcap replay speed multiplier")
    ap.add_argument("--mmdb", help="GeoLite2-City.mmdb path (auto-detected)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--bind", default="127.0.0.1")
    ap.add_argument("--no-rdns", action="store_true", help="don't reverse-DNS remote IPs without a name")
    ap.add_argument("--demo", action="store_true", help="synthetic traffic, no capture")
    args = ap.parse_args()

    if not args.iface:
        try:
            out = subprocess.run(["route", "-n", "get", "default"], capture_output=True, text=True).stdout
            args.iface = re.search(r"interface: (\S+)", out).group(1)
        except Exception:
            args.iface = "en0"
    self_ips, gw = local_addrs(args.iface)
    mmdb = find_mmdb(args.mmdb)
    geo = Geo(mmdb)
    print(f"geo db: {mmdb or 'NONE — remote hosts will be unlocated (pass --mmdb)'}", flush=True)
    state = State(geo, self_ips, gw)
    if not args.no_rdns and not args.demo:
        state.rdns = ThreadPoolExecutor(max_workers=8)
    Handler.state = state
    Handler.info = {"iface": args.iface, "mode": "demo" if args.demo else ("pcap" if args.pcap else "live"),
                    "geo": bool(mmdb)}

    if args.demo:
        threading.Thread(target=run_demo, args=(state,), daemon=True).start()
    else:
        threading.Thread(target=run_tshark, args=(state, args), daemon=True).start()
    threading.Thread(target=broadcaster, args=(state, 0.1), daemon=True).start()

    srv = ThreadingHTTPServer((args.bind, args.port), Handler)
    srv.daemon_threads = True
    print(f"pewpew → http://{args.bind}:{args.port}   iface={args.iface} gw={gw} mode={Handler.info['mode']}",
          flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
