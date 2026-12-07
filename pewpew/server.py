#!/usr/bin/env python3
"""pewpew — live "pew pew" network map.

Sources (pick one with --source):
  tshark  live capture on an interface (default; or a mirror/SPAN port)
  pcap    replay a capture file (-r FILE)
  demo    synthetic traffic

Traffic is aggregated into host/flow state, classified (application, transport,
encryption, errors), geolocated offline from MaxMind .mmdb files, streamed to the
browser over Server-Sent Events, and rolled up into a windowed SQLite history.

Stdlib only.  python3 server.py --help
"""
import argparse
import base64
import collections
import hmac
import ipaddress
import json
import os
import queue
import random
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import pewpath
from pewpath import geohint

from . import about as about_mod
from . import (
    autotrace,
    badges,
    cloud,
    customtrace,
    frontend,
    hopest,
    infra,
    ipbackfill,
    ipinfo,
    macs,
    mikrotik,
    netaddr,
    ownlookups,
    pops,
    probable,
    procs,
    providers,
    refresh,
    replace_saved,
    sanity,
    shodan,
    suggest,
)
from . import health as health_mod
from .geo import Geo, find_dbs, rule_source
from .lookups import Lookups, valid_ip
from .store import Store, default_path

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")


def static_rev():
    """A short id of the page files and this server process: an open page compares it between polls and offers a reload after a restart."""
    try:
        files = sorted(os.path.join(d, n) for d, _, ns in os.walk(STATIC) for n in ns)
        return "%x" % hash(tuple((f, os.stat(f).st_mtime_ns) for f in files))
    except OSError:
        return ""
ROOT = os.path.dirname(HERE)  # the checkout: GeoIP files may sit next to the top-level server.py
MAC_WS_BIN = "/Applications/Wireshark.app/Contents/MacOS"
COLLECTOR_UDP_PORTS = {2055, 4739, 9995, 9996, 6343, 37008}  # NetFlow, IPFIX, sFlow, TZSP

FIELDS = [
    "frame.time_epoch", "frame.len",
    "eth.src", "eth.dst", "eth.src.oui_resolved",
    "ip.src", "ip.dst", "ipv6.src", "ipv6.dst", "ip.proto", "ipv6.nxt",
    "arp.src.proto_ipv4", "arp.dst.proto_ipv4",
    "tcp.srcport", "tcp.dstport", "udp.srcport", "udp.dstport", "tcp.flags.reset", "tcp.flags.syn", "tcp.flags.ack",
    "icmp.type", "icmpv6.type",
    "_ws.col.protocol", "_ws.col.info",
    "dns.flags.response", "dns.flags.rcode", "dns.qry.name", "dns.a", "dns.aaaa",
    "tls.handshake.extensions_server_name", "http.host", "dhcp.option.hostname",
    "tcp.flags.fin", "tcp.len",
    "ip.ttl", "ipv6.hlim",
]
F = {name: i for i, name in enumerate(FIELDS)}

# ---------------------------------------------------------------- classification

ENC_PROTOS = ("TLS", "SSL", "QUIC", "SSH", "WIREGUARD", "ESP", "DTLS", "OPENVPN", "ISAKMP", "GQUIC")
ENC_PORTS = {22, 443, 465, 563, 636, 853, 989, 990, 992, 993, 994, 995, 500, 4500, 1194, 5061, 5223,
             8443, 8883, 41641, 51820}
PLAIN_PROTOS = ("HTTP", "DNS", "MDNS", "LLMNR", "NBNS", "SSDP", "DHCP", "NTP", "SNMP", "TELNET", "FTP",
                "SMTP", "POP", "IMAP", "SYSLOG", "TFTP", "MQTT", "RTSP", "SIP", "LDAP", "BROWSER", "SMB", "NBSS")
PLAIN_PORTS = {20, 21, 23, 25, 53, 67, 68, 69, 80, 110, 119, 123, 137, 138, 139, 143, 161, 162, 389, 445,
               514, 554, 1883, 1900, 5060, 5353, 5355, 8000, 8008, 8080}
CTL_PROTOS = ("ARP", "ICMP", "ICMPV6", "IGMP", "IGMPV2", "IGMPV3", "STP", "LLDP", "CDP", "VRRP", "OSPF")
WARN_INFO = ("[TCP Retransmission]", "[TCP Fast Retransmission]", "[TCP Spurious Retransmission]", "[TCP ZeroWindow")
# Marks that say more about the capture or about normal flow control than about the network: a mirror port or tap drops
# and reorders packets, so a "previous segment not captured" is as likely ours as the network's. Kept as notes (r["note"]),
# not counted as warnings or errors (see health.py).
NOTE_INFO = ("[TCP Dup ACK", "[TCP Previous segment not captured]", "[TCP Out-Of-Order]", "[TCP Window Full]")
IP_PROTO = {1: "icmp", 2: "igmp", 6: "tcp", 17: "udp", 47: "gre", 50: "esp", 51: "ah", 58: "icmp", 132: "sctp"}


def app_category(proto, sport, dport):
    p = (proto or "").upper()
    ports = {sport, dport}
    if p in ("DNS", "MDNS", "LLMNR", "NBNS") or 53 in ports:
        return "dns"
    if p.startswith("QUIC") or p == "GQUIC" or (443 in ports and p == "UDP"):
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


def classify(r):
    """Fill r['cat'], r['tr'], r['enc'], r['err'] (0 ok, 1 warning, 2 error), r['errk']."""
    p = (r["proto"] or "").upper()
    sp, dp = r["sport"], r["dport"]
    ports = {sp, dp}
    r["cat"] = app_category(p, sp, dp)
    tr = r.get("tr")
    if not tr:
        tr = "l2" if p == "ARP" else IP_PROTO.get(r.get("ipproto") or 0) or ("tcp" if p == "TCP" else "other")
    r["tr"] = tr
    if p.startswith(ENC_PROTOS) or tr in ("esp", "ah") or (ports & ENC_PORTS and not p.startswith(PLAIN_PROTOS)):
        enc = "enc"
    elif p.startswith(PLAIN_PROTOS) or ports & PLAIN_PORTS:
        enc = "plain"
    elif p.startswith(CTL_PROTOS) or tr in ("icmp", "igmp", "l2"):
        enc = "ctl"
    else:
        enc = "unk"
    r["enc"] = enc
    err, errk = r.get("err", 0), r.get("errk", "")
    info = r.get("info", "")
    if not err:
        if r.get("rst"):
            err, errk = 2, "TCP reset"
        elif r.get("icmp_type") is not None:
            t, v6 = r["icmp_type"], r.get("icmp6", False)
            if (not v6 and t == 3) or (v6 and t == 1):
                err, errk = 2, "ICMP unreachable"
            elif (not v6 and t == 11) or (v6 and t == 3):
                err, errk = 1, "TTL exceeded"
            elif (not v6 and t == 12) or (v6 and t == 4):
                err, errk = 2, "ICMP parameter problem"
        if not err and r.get("rcode"):
            err, errk = (1, "DNS NXDOMAIN") if r["rcode"] == 3 else (  # normal: search domains, speculative lookups
                2, {2: "DNS SERVFAIL", 5: "DNS REFUSED"}.get(r["rcode"], f"DNS rcode {r['rcode']}"))
        if not err and "[Malformed Packet" in info:
            err, errk = 2, "malformed"
        if not err and "Alert (Level: " in info and p.startswith(("TLS", "SSL")):
            if "Level: Fatal" in info:
                err, errk = 2, "TLS fatal alert"
            elif "close_notify" not in info:   # the routine end of a session is not a warning
                err, errk = 1, "TLS warning alert"
        if not err and "Fragmented IP protocol" in info:
            err, errk = 1, "IP fragment"
        if not err:
            for w in WARN_INFO:
                if w in info:
                    err, errk = 1, w.strip("[]")
                    break
        if not err:
            for w in NOTE_INFO:
                if w in info:
                    r["note"] = w.strip("[]")
                    break
    r["err"], r["errk"] = err, errk
    return r


def cast_of(dst, eth_dst=""):
    """unicast 'u' | multicast 'm' | broadcast 'b' — from the destination MAC when known, else the IP."""
    m = (eth_dst or "").lower()
    if m == "ff:ff:ff:ff:ff:ff":
        return "b"
    if m.startswith(("01:00:5e", "33:33")):
        return "m"
    if dst == "255.255.255.255" or dst == "ff02::1" or (dst.endswith(".255") and "." in dst):
        return "b"
    try:
        return "m" if ipaddress.ip_address(dst).is_multicast else "u"
    except ValueError:
        return "u"


def ip_kind(ip):
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return "remote"
    if a.is_multicast or ip == "255.255.255.255" or ip.endswith(".255"):
        return "multicast"
    if (a.is_private and not netaddr.is_public(a)) or a.is_link_local or a.is_loopback or a.is_unspecified:
        return "local"
    return "remote"

SERVICE_PORTS = ENC_PORTS | PLAIN_PORTS | {3306, 3389, 5432, 5900, 6379, 8006, 9090, 9100, 27017, 32400}


def server_is_dst(sport, dport):
    """Guess which side is the server from the port pair."""
    if dport == sport:
        return True
    ds, ss = dport in SERVICE_PORTS or 0 < dport < 1024, sport in SERVICE_PORTS or 0 < sport < 1024
    if ds != ss:
        return ds
    return dport <= sport if dport and sport else bool(dport)


def port_label(port):
    return str(port) if port in SERVICE_PORTS or 0 < port < 1024 else "other"

# ---------------------------------------------------------------- helpers


def find_tool(name):
    p = shutil.which(name)
    if p:
        return p
    p = os.path.join(MAC_WS_BIN, name)
    return p if os.path.exists(p) else None


def local_addrs(iface):
    ips, gw = set(), None
    try:
        out = subprocess.run(["ifconfig", iface], capture_output=True, text=True, timeout=3).stdout
        ips |= {m.split("%")[0] for m in re.findall(r"inet6? (?:addr:)?([0-9a-f:.]+)", out)}
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        out = subprocess.run(["ip", "-o", "addr", "show", "dev", iface], capture_output=True, text=True, timeout=3).stdout
        ips |= {m.split("/")[0] for m in re.findall(r"inet6? ([0-9a-f:./]+)", out)}
    except (OSError, subprocess.SubprocessError):
        pass
    for cmd, rx in ((["route", "-n", "get", "default"], r"gateway: (\S+)"), (["ip", "route", "show", "default"], r"via (\S+)")):
        try:
            m = re.search(rx, subprocess.run(cmd, capture_output=True, text=True, timeout=3).stdout)
            if m:
                gw = m.group(1)
                break
        except (OSError, subprocess.SubprocessError):
            pass
    return ips, gw


def default_iface():
    for cmd, rx in ((["route", "-n", "get", "default"], r"interface: (\S+)"), (["ip", "route", "show", "default"], r"dev (\S+)")):
        try:
            m = re.search(rx, subprocess.run(cmd, capture_output=True, text=True, timeout=3).stdout)
            if m:
                return m.group(1)
        except (OSError, subprocess.SubprocessError):
            pass
    return "eth0"

# ---------------------------------------------------------------- state


class Host:
    __slots__ = (
        "apps",
        "asn",
        "bytes_in",
        "bytes_out",
        "dirs",
        "enc",
        "errs",
        "first",
        "geo",
        "hn_prio",
        "hostname",
        "ip",
        "kind",
        "label",
        "last",
        "mac",
        "mac_hist",
        "mac_pend",
        "names",
        "peers",
        "peers_out",
        "pkts",
        "port_enc",
        "ports",
        "protos",
        "protos_gen",
        "rate",
        "recent",
        "shodan_name",
        "ttls",
        "vendor",
    )

    def __init__(self, ip, kind, ts):
        self.ip, self.kind = ip, kind
        self.mac = self.vendor = ""
        self.mac_hist, self.mac_pend = [], None   # recent MACs (memory only) and a different one awaiting confirmation: see macs.py
        self.names = collections.OrderedDict()
        self.geo, self.asn = None, None
        self.apps = {}   # program name -> [packets, last]: memory only, never persisted (see procs.py)
        self.bytes_in = self.bytes_out = self.pkts = 0
        self.protos, self.ports, self.peers = collections.Counter(), collections.Counter(), collections.Counter()
        self.protos_gen = collections.Counter()   # "tcp/8443" -> packets of bare TCP/UDP/Data traffic, by service port
        self.peers_out = collections.Counter()   # peer -> bytes this host sent to it (peers holds both ways; received is the difference)
        self.port_enc = collections.Counter()   # (service port, enc class) -> packets
        self.enc, self.errs, self.dirs = collections.Counter(), collections.Counter(), collections.Counter()
        self.label = ""
        self.hostname, self.hn_prio = "", 0
        self.shodan_name = ""   # a name that came from Shodan (opt-in), shown only while nothing better exists
        self.ttls = None   # TTLs of the packets that came from this remote host, the last few (hopest.py); made on the first one
        self.first = self.last = ts
        self.recent = collections.deque(maxlen=100)
        self.rate = collections.deque(maxlen=120)

    def add_name(self, n):
        if n and n not in self.names:
            self.names[n] = True
            while len(self.names) > 12:
                self.names.popitem(last=False)
            return True
        return False

    def meta(self):
        asn = self.asn
        if not asn and self.geo and self.geo.get("asn"):
            asn = {"asn": self.geo["asn"], "name": self.geo.get("as_name", "")}
        return {"ip": self.ip, "kind": self.kind, "mac": self.mac, "vendor": self.vendor, "label": self.label,
                "hostname": self.hostname,
                "names": list(self.names)[-3:], "geo": self.geo, "asn": asn,
                **({"name_src": "shodan"} if self.shodan_name and self.names and next(reversed(self.names)) == self.shodan_name else {})}

    def hop_est(self):
        """About how many hops away this host is, from the TTLs it arrived with (None until enough packets): an estimate, since the
        way back can differ from the way out."""
        return hopest.estimate(self.ttls)

    def port_states(self, limit=10):
        """[[port, packets, state], ...] busiest first. state: "plain" when any of its traffic was in the clear (that is
        the one to notice), "enc" when all of it was encrypted, else "unk" (unrecognised, or only control traffic)."""
        out = []
        for port, n in self.ports.most_common(limit):
            plain, enc = self.port_enc[port, "plain"], self.port_enc[port, "enc"]
            out.append([port, n, "plain" if plain else "enc" if enc else "unk"])
        return out

    def detail(self):
        d = self.meta()
        d.update(names=list(self.names), bytes_in=self.bytes_in, bytes_out=self.bytes_out, pkts=self.pkts,
                 first=self.first, last=self.last, protos=self.protos.most_common(), protos_gen=self.protos_gen.most_common(500),
                 ports=self.port_states(10), peers=(top := self.peers.most_common(15)), peers_out={ip: self.peers_out[ip] for ip, _ in top},
                 recent=list(self.recent)[::-1], rate=list(self.rate), enc=dict(self.enc),
                 errs=self.errs.most_common(8), dirs=dict(self.dirs), macs=macs.history(self))
        est = self.hop_est()
        if est is not None:
            d["hop_est"] = est
        if self.apps:   # absent, not empty, while --apps is off or nothing matched
            d["apps"] = procs.ranked(self.apps)
        return d


def cities_payload():
    """[[city, lon, lat, iata, icao], ...] from pewpath's gazetteer. The airport codes come with pewpath 0.4.2 and later;
    with an older one they are empty strings and the map labels show the city alone."""
    places = getattr(pewpath, "places", None)
    return [[c["city"], c["lon"], c["lat"], c.get("iata", ""), c.get("icao", "")] for c in places()] if places else []


def node_detail(lk, ip):
    """/api/host for an address pewpew has seen no traffic with (a router on a traceroute, a hop): the same record a
    host has, built from the lookups every view shares (GeoIP, ASN, reverse DNS) and with zero traffic. None for
    private or malformed addresses."""
    a = valid_ip(ip)
    if a is None or not netaddr.is_public(a):
        return None
    rd = lk.rdns_cached(ip)
    asn = lk.asn_for([ip]).get(ip)
    return {"ip": ip, "kind": "remote", "mac": "", "vendor": "", "label": "", "hostname": rd or "",
            "names": [rd] if rd else [], "geo": lk.geo.lookup(ip), "asn": asn, "node_only": True,
            "bytes_in": 0, "bytes_out": 0, "pkts": 0, "first": None, "last": None, "protos": [], "protos_gen": [], "ports": [],
            "peers": [], "peers_out": {}, "recent": [], "rate": [], "enc": {}, "errs": [], "dirs": {}}


PLACEMENT_BATCH = 60   # hosts per /api/placement request


class State:
    def __init__(self, geo, store, self_ips, gateway, exclude, watch=(), hints=None):
        self.hints = hints or pewpath.hints.default()   # pewpath.Hints, passed explicitly to every inference
        self.lock = threading.Lock()
        self.watch = list(watch)          # [(ip_network, label)]
        self.m_traffic = collections.Counter()   # (dir, enc, tr) -> [pkts, bytes] via two counters
        self.m_bytes = collections.Counter()
        self.m_errs = collections.Counter()
        self.health = health_mod.Health()   # this machine's packet health; main() sets the feed
        self.conns = health_mod.Conns()     # what each TCP connection has done, to tell a reset that kills one from a routine one
        self.m_inbound = collections.Counter()   # (cc, port label, dir) -> pkts
        self.hosts, self.flows = {}, {}
        self.geo, self.store = geo, store
        self.self_ips, self.gateway = self_ips, gateway
        self.self_name = None  # this machine's label; None = its hostname
        self.exclude = exclude            # dict: udp ports set, tcp ports-with-self set
        self.attr = None                  # procs.Attribution: which local program owns this machine's connections
        self.own_lookups = None           # ownlookups.Registry: drop pewpew's own lookup connections
        self.pending = collections.defaultdict(lambda: [0, 0])
        self.hits = collections.defaultdict(lambda: [0, 0])
        self.dirty_meta, self.persist_meta = set(), set()
        self.clients = []
        self.total_pkts = self.total_bytes = self.excluded = self.evicted = 0
        self.dns_map = {}
        # (client ip, answer ip) -> (name it looked up, when): ties a connection to the lookup that preceded it
        self.client_dns = collections.OrderedDict()
        self.dirty_flow_names, self.persist_pair_names = set(), {}
        # MAC -> the LAN address that uses it; packets from 0.0.0.0 / :: (DHCP, IPv6 DAD) belong to that host
        self.mac_owner, self.mac_dhcp_name = {}, {}
        self.rdns = None
        self.topo_names = {"ip": {}, "mac": {}, "ip_mac": {}}
        self.lookups = None                       # set by main(); enables registry (RDAP) location hints
        self.geo_queue = queue.Queue(maxsize=2000)
        self.ptr_pending, self.ptr_lock = 0, threading.Lock()   # reverse lookups submitted and not finished

    # Hostname sources, weakest first: rDNS 1, DHCP option 2, mDNS 3, router lease/MNDP 4, explicit label 5.
    def _set_hostname(self, h, name, prio):
        name = (name or "").strip().rstrip(".")
        if name and prio >= h.hn_prio and name != h.hostname:
            h.hostname, h.hn_prio = name, prio
            self.dirty_meta.add(h.ip)
            self.persist_meta.add(h.ip)

    def set_hostname(self, ip, name, prio):
        with self.lock:
            h = self.hosts.get(ip)
            if h is not None:
                self._set_hostname(h, name, prio)

    def apply_shodan_name(self, ip, name):
        """Name a remote host from Shodan's hostnames. Lowest confidence: only when the host has no name, or only generic
        reverse-DNS ones; never replaces anything else; a later real PTR replaces it."""
        with self.lock:
            h = self.hosts.get(ip)
            if h is None or h.kind != "remote" or h.shodan_name == name:
                return
            if (h.hostname and h.hn_prio >= 2) or any(not shodan.is_generic_ptr(ip, n) for n in h.names if n != h.shodan_name):
                return
            h.add_name(name)
            h.names.move_to_end(name)
            h.shodan_name = name
            self.dirty_meta.add(ip)
            self.persist_meta.add(ip)

    def _ptr_job(self, ip):
        try:
            self._ptr(ip)
        finally:
            with self.ptr_lock:
                self.ptr_pending -= 1

    def _ptr(self, ip):
        try:
            name = socket.gethostbyaddr(ip)[0]
        except (OSError, UnicodeError):
            return
        with self.lock:
            h = self.hosts.get(ip)
            if h is None:
                return
            if h.kind == "remote":
                if h.shodan_name and shodan.is_generic_ptr(ip, name):
                    pass   # a generic PTR says less than the Shodan name already shown
                elif not h.names or h.shodan_name:   # a real PTR outranks a name that only came from Shodan
                    h.add_name(name)
                    h.shodan_name = ""
                    self.dirty_meta.add(ip)
                    self.persist_meta.add(ip)
                self._refine_geo(h, name)
            else:
                self._set_hostname(h, name, 1)

    # Where a host is, is pewpath.place's decision. This only records, on the host's geo record, a place its name
    # gave it (so the panel, the hits page and the country colours show the same city), keeping the name and the
    # GeoIP answer it replaced so place_evidence can hand both back to pewpath.
    def _refine_geo(self, h, ptr=None):
        g = h.geo or {}
        self._want_asn(h)
        if g.get("anycast") or g.get("cdn") or g.get("loc_src") in ("hostname", "registry", "hint", "cloud"):
            return
        # the reverse-DNS name is about this box. Other names (DNS answers, SNI) are about the service, so they
        # only speak when GeoIP has no city
        names = ([ptr] if ptr else []) + (list(h.names) if geohint.is_coarse(g) else [])
        asn = (h.asn or {}).get("asn")
        for name in names:
            v = pewpath.place({"geo": g, "asn": asn, "name": name}, self.hints)["value"]
            if v["via"] == "name":
                raw = {k: g[k] for k in ("lat", "lon", "radius", "city", "cc") if g.get(k) is not None}
                h.geo = rule_source(dict(g, lat=v["at"][1], lon=v["at"][0], radius=50, city=v["city"], cc=v["cc"],
                                         loc_src="hostname", loc_how=v["rule"], loc_name=name, loc_raw=raw))
                h.geo.pop("edge", None)  # a named site beats "some PoP near you"
                self.dirty_meta.add(h.ip)
                return
        if not geohint.is_coarse(g):
            return
        if self.lookups and not self.lookups.offline:
            try:
                self.geo_queue.put_nowait(h.ip)
            except queue.Full:
                pass

    def _want_asn(self, h):
        """Every remote host gets its network looked up (one bulk query per round), whatever its GeoIP says:
        the unknown-locations list and the node panel show it."""
        if h.asn or h.kind != "remote" or not self.lookups or self.lookups.offline:
            return
        try:
            self.geo_queue.put_nowait(h.ip)
        except queue.Full:
            pass

    def geo_worker(self):
        seen, rdap = set(), collections.deque(maxlen=GEO_BACKLOG_MAX)
        while True:
            try:
                self._geo_round(seen, rdap)
            except Exception as e:   # one odd upstream reply must not end location hints for the whole run
                print(f"geo worker: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
                time.sleep(1)

    def _geo_round(self, seen, rdap):
        # drain what's queued, so ASNs come from one bulk whois query instead of one per IP
        try:
            batch = [self.geo_queue.get(timeout=1.5 if rdap else None)]
        except queue.Empty:
            batch = []
        while batch and len(batch) < 500:
            try:
                batch.append(self.geo_queue.get_nowait())
            except queue.Empty:
                break
        if len(seen) > GEO_BACKLOG_MAX * 20:   # every address ever looked at: keep it bounded
            seen.clear()
        batch = [ip for ip in dict.fromkeys(batch) if ip not in seen]
        seen.update(batch)
        if batch:
            # 1) big CDN / edge networks: the box you hit is a PoP near you, not the registry country
            try:
                asns = self.lookups.asn_for(batch)
            except Exception:
                asns = {}
            with self.lock:
                for ip in batch:
                    h, a = self.hosts.get(ip), asns.get(ip)
                    if h is None:
                        continue
                    if a and not h.asn:
                        h.asn = {"asn": a["asn"], "name": a.get("name", "")}
                        self.dirty_meta.add(ip)
                    g = h.geo or {}
                    v = pewpath.place({"geo": g, "asn": a["asn"]}, self.hints)["value"] if a else None
                    if v and v["via"] == "asn":   # pewpath placed it at its network's one site: record that on the host
                        h.geo = rule_source(dict(g, lat=v["at"][1], lon=v["at"][0], radius=100, city=v["city"], cc=v["cc"],
                                                 loc_src="asn"))
                        h.geo.pop("edge", None)
                        self.dirty_meta.add(ip)
                    elif a and (a["asn"] in pewpath.placement.EDGE_ASNS or a["asn"] in self.hints.edge_asns) \
                            and geohint.is_coarse(g) and not g.get("loc_src"):
                        pass   # an edge network: pewpath.place calls it "near you" (and a slow ping can refute that);
                        #        the registrant's address would only put it at the owner's head office
                    elif geohint.is_coarse(g) and not g.get("anycast") and not g.get("cdn"):
                        rdap.append(ip)
        # 2) registrant postal address (ARIN/RIPE/...): rough, but better than nothing. One per 1.5 s.
        if rdap:
            ip = rdap.popleft()
            with self.lock:
                h = self.hosts.get(ip)
                cc = (h.geo or {}).get("cc") if h else None
            place = self.lookups.registry_place(ip, cc) if h else None
            if place:
                with self.lock:
                    g = h.geo or {}
                    if geohint.is_coarse(g) and g.get("loc_src") not in ("hostname", "edge", "cloud"):
                        h.geo = rule_source(dict(g, lat=place["lat"], lon=place["lon"], radius=300, city=place["city"],
                                                 cc=place["cc"], loc_src="registry"))
                        self.dirty_meta.add(ip)

    def regeo(self):
        """Re-place remote hosts after new location data arrives (e.g. cloud ranges loaded)."""
        self.geo.clear_cache()
        with self.lock:
            for h in self.hosts.values():
                if h.kind != "remote":
                    continue
                old = h.geo or {}
                new = self.geo.lookup(h.ip)
                if new.get("loc_src") in ("cloud", "cdn") or (old.get("loc_src") in ("cloud", "cdn")) or not old:
                    h.geo = new
                    self.dirty_meta.add(h.ip)

    def regeo_ip(self, ip):
        """Place one remote host again (the IPinfo API just answered for it); only an IPinfo placement replaces the old one."""
        self.geo.forget(ip)
        with self.lock:
            h = self.hosts.get(ip)
            if h is not None and h.kind == "remote":
                new = self.geo.lookup(ip)
                if new.get("loc_src") == "ipinfo":
                    h.geo = new
                    self.dirty_meta.add(ip)

    def _apply_topo_names(self, h):
        mac = h.mac or self.topo_names["ip_mac"].get(h.ip, "")
        if mac and not h.mac and h.kind in ("local", "gateway", "owned"):
            h.mac = mac
            self.dirty_meta.add(h.ip)
        name = self.topo_names["ip"].get(h.ip) or (self.topo_names["mac"].get(mac) if mac else None)
        if name:
            self._set_hostname(h, name, 4)

    def apply_topology(self, topo):
        """Called by the MikroTik poller: learn IP->MAC and lease/MNDP names."""
        with self.lock:
            names = topo.get("names", {})
            ip_mac = topo.get("ip_mac", {})
            self.topo_names = {"mac": dict(names), "ip_mac": dict(ip_mac),
                               "ip": {ip: names[m] for ip, m in ip_mac.items() if m in names}}
            for h in self.hosts.values():
                if h.kind != "remote":
                    self._apply_topo_names(h)

    def _host(self, ip, ts):
        h = self.hosts.get(ip)
        if h is None:
            kind, label = ip_kind(ip), ""
            if ip in self.self_ips:
                kind = "self"
            elif ip == self.gateway:
                kind = "gateway"
            if self.watch:
                try:
                    a = ipaddress.ip_address(ip)
                    for net, lab in self.watch:
                        if a in net:
                            kind, label = "owned", lab or ""
                            break
                except ValueError:
                    pass
            h = Host(ip, kind, ts)
            h.label = label
            if label:
                h.hostname, h.hn_prio = label, 5
            elif kind == "self":
                h.hostname, h.hn_prio = self.self_name or socket.gethostname().split(".")[0], 5
            if ip in self.dns_map:
                h.add_name(self.dns_map[ip])
            if kind == "remote":
                h.geo = self.geo.lookup(ip)
            if kind != "multicast":
                self._apply_topo_names(h)
                coarse = kind == "remote" and geohint.is_coarse(h.geo) and not (h.geo or {}).get("anycast")
                want_ptr = self.rdns and ((not h.names and h.hn_prio < 3) or coarse)
                if want_ptr:
                    with self.ptr_lock:   # resolvers can be slow: a flood of new hosts must not queue without limit
                        want_ptr = self.ptr_pending < PTR_BACKLOG_MAX
                        self.ptr_pending += want_ptr
                if want_ptr:
                    self.rdns.submit(self._ptr_job, ip)  # a coarse host wants its PTR for location hints
                elif coarse:
                    self._refine_geo(h)
            self.hosts[ip] = h
            self.dirty_meta.add(ip)
            self.persist_meta.add(ip)
        return h

    def _evict_hosts(self):
        """Over HOSTS_MAX: forget the least recently seen tenth (never this machine, the gateway or watched
        addresses), along with their connections. Caller holds the lock."""
        old = sorted((h.last, ip) for ip, h in self.hosts.items() if h.kind not in ("self", "gateway", "owned"))
        gone = {ip for _, ip in old[:max(1, HOSTS_MAX // 10)]}
        for ip in gone:
            del self.hosts[ip]
        for k in [k for k in self.flows if k[0] in gone or k[1] in gone]:
            del self.flows[k]
        self.evicted += len(gone)

    def is_own_trace(self, r):
        """Packets of pewpew's own traceroutes: the probes (UDP to the 33434+ range, or echo requests) and
        what comes back (time-exceeded from each hop router, unreachable from the target)."""
        if self.lookups is None:
            return False
        t = r.get("icmp_type")
        if t is None and r.get("tr") != "udp":
            return False
        targets = self.lookups.tracing_targets()
        if not targets:
            return False
        v6 = r.get("icmp6", False)
        if r["dst"] in self.self_ips:
            if t == (3 if v6 else 11):                       # time exceeded, from a hop router
                return True
            if t == (129 if v6 else 0) and r["src"] in targets:   # echo reply to our own ping (or ICMP trace)
                return True
            return t == (1 if v6 else 3) and r["src"] in targets   # unreachable, from the target
        return r["src"] in self.self_ips and r["dst"] in targets and (
            t == (128 if v6 else 8) or (r.get("tr") == "udp" and 33434 <= r["dport"] <= 33700))

    def is_excluded(self, r):
        sp, dp, tr = r["sport"], r["dport"], r.get("tr")
        if self.is_own_trace(r):
            return True
        if self.own_lookups is not None and self.own_lookups.matches(r, self.self_ips):
            return True
        if tr == "udp" and (sp in self.exclude["udp"] or dp in self.exclude["udp"]):
            return True
        if tr == "tcp" and (sp in self.exclude["tcp_self"] or dp in self.exclude["tcp_self"]) and \
                (r["src"] in self.self_ips or r["dst"] in self.self_ips):
            return True
        return False

    def _refine_tcp(self, r):
        """classify() sees one packet; whether an RST is an error depends on its connection. Caller holds the lock."""
        if r.get("tr") != "tcp" or not r.get("sport"):
            return
        v = self.conns.see(r)
        if v is None or r.get("errk") != "TCP reset":
            return
        if v == "refused":
            r["errk"] = "TCP refused"
        elif v == "benign":
            r["err"], r["errk"], r["note"] = 0, "", "TCP reset (benign)"

    def ingest(self, r):
        if "enc" not in r:
            classify(r)
        if self.is_excluded(r):
            self.excluded += 1
            return
        ts, ln, src, dst, n = r["ts"], r["len"], r["src"], r["dst"], r.get("n", 1)
        sp, dp = r["sport"], r["dport"]
        with self.lock:
            self._refine_tcp(r)
            if src in UNSPECIFIED:
                # A device without an address yet (DHCP request, IPv6 duplicate-address check). Credit the
                # device that owns the MAC rather than inventing a "0.0.0.0" device; if none is known yet,
                # keep its DHCP name for when it gets an address.
                owner = self.mac_owner.get(r["smac"]) if r["smac"] else None
                if owner is None:
                    if r["smac"] and r["dhcp_name"]:
                        if len(self.mac_dhcp_name) > 5000:   # randomised private MACs: keep it bounded
                            self.mac_dhcp_name.clear()
                        self.mac_dhcp_name[r["smac"]] = r["dhcp_name"]
                    self.total_pkts += n
                    self.total_bytes += ln
                    return
                src = r["src"] = owner
            self.total_pkts += n
            self.total_bytes += ln
            for ip in r["answers"]:
                if len(self.dns_map) > 50000:
                    self.dns_map.clear()
                self.dns_map[ip] = r["qname"]
                if r["qname"] and not r["qname"].endswith(".local"):  # a response: the client is its destination
                    cd = self.client_dns
                    cd[(dst, ip)] = (r["qname"], ts)
                    cd.move_to_end((dst, ip))
                    while len(cd) > CLIENT_DNS_MAX:
                        cd.popitem(last=False)
                h = self.hosts.get(ip)
                if h is None:
                    continue
                if r["qname"].endswith(".local") and h.kind != "remote":
                    self._set_hostname(h, r["qname"][:-6], 3)   # mDNS announcement
                elif h.add_name(r["qname"]):
                    self.dirty_meta.add(ip)
                    self.persist_meta.add(ip)
            if len(self.hosts) >= HOSTS_MAX:
                self._evict_hosts()
            hs, hd = self._host(src, ts), self._host(dst, ts)
            gw = self.hosts.get(self.gateway)
            # The router's MAC fronts every routed packet, including hosts on other subnets, so neither the
            # MAC nor its vendor says anything about those hosts: only the router itself keeps it.
            if r["smac"] and hs.kind in ("local", "self", "gateway", "owned") \
                    and (hs.kind == "gateway" or not (gw and gw.mac == r["smac"])):
                old = hs.mac
                got = macs.update(hs, r["smac"], r["vendor"], ts)   # first MAC, or a different one seen several times in a row
                if got is None:
                    pass
                else:
                    if got == "changed" and self.mac_owner.get(old) == src:
                        del self.mac_owner[old]
                    if hs.kind == "gateway":
                        self.mac_owner.pop(r["smac"], None)
                        for o in self.hosts.values():   # hosts that took it before we knew it was the router's
                            if o is not hs and o.mac == r["smac"]:
                                o.mac = o.vendor = ""
                                o.mac_hist, o.mac_pend = [], None
                                self.dirty_meta.add(o.ip)
                    else:
                        self.mac_owner.setdefault(r["smac"], src)
                    if r["smac"] in self.mac_dhcp_name:
                        self._set_hostname(hs, self.mac_dhcp_name.pop(r["smac"]), 2)
                    self.dirty_meta.add(src)
                    self.persist_meta.add(src)
                    self._apply_topo_names(hs)
            if r["dhcp_name"] and sp in (68, 546):   # a client naming itself; servers echo the client's name back
                self._set_hostname(hs, r["dhcp_name"], 2)
            if r["sni"] and hd.add_name(r["sni"]):
                self.dirty_meta.add(dst)
                self.persist_meta.add(dst)
            sec = int(ts)
            key = (src, dst) if src < dst else (dst, src)
            f = self.flows.get(key)
            # direction: who initiated, judged by which side owns the service port
            ls, ld = hs.kind != "remote", hd.kind != "remote"
            to_dst = server_is_dst(sp, dp)
            port = (dp if to_dst else sp) if (sp or dp) else 0
            if ls and ld:
                d = "lan"
            elif not ls and not ld:
                d = "transit"
            else:
                initiator_remote = (not ls) if to_dst else (not ld)
                d = "in" if initiator_remote else "out"
                if d == "in" and r.get("tr") == "tcp" and to_dst and not ls:
                    if r.get("syn") and not r.get("ack") and (f is None or not f["ab" if dst == key[0] else "ba"]):
                        d = "scan"   # packet: unanswered inbound SYN (so far)
            r["dir"] = d
            if not ls and ld and r.get("ttl"):   # from a remote host to this side: its TTL has been through every router on the way
                if hs.ttls is None:
                    hs.ttls = collections.deque(maxlen=hopest.KEEP)
                hs.ttls.append(r["ttl"])
            cast = cast_of(dst, r.get("dmac", ""))
            if self.attr is not None:
                self._attribute(r, src, dst, hs, hd, ts)
            pkt = [round(ts, 3), src, dst, r["proto"], ln, sp, dp, r["info"][:160], r["enc"],
                   r["err"], r["errk"], d]
            for h, out in ((hs, True), (hd, False)):
                h.pkts += n
                h.last = ts
                if out:
                    h.bytes_out += ln
                    h.peers[dst] += ln
                    h.peers_out[dst] += ln
                else:
                    h.bytes_in += ln
                    h.peers[src] += ln
                h.protos[r["proto"]] += n
                if port and r["proto"] in ("TCP", "UDP", "Data"):
                    h.protos_gen["%s/%d" % (r.get("tr") or r["proto"].lower(), port)] += n
                h.dirs[d] += n
                h.enc[r["enc"]] += ln
                if r["err"]:
                    h.errs[r["errk"]] += n
                if port:
                    h.ports[port] += n
                    h.port_enc[port, r["enc"]] += n
                h.recent.append(pkt)
                if h.rate and h.rate[-1][0] == sec:
                    h.rate[-1][1] += ln
                    h.rate[-1][2] += n
                else:
                    h.rate.append([sec, ln, n])
            if f is None:
                f = self.flows[key] = {"ab": 0, "ba": 0, "pkts": 0, "protos": collections.Counter(),
                                       "enc": collections.Counter(), "errs": collections.Counter(),
                                       "recent": collections.deque(maxlen=100), "first": ts, "last": ts}
            f["pkts"] += n
            f["last"] = ts
            f["ab" if src == key[0] else "ba"] += ln
            f["protos"][r["proto"]] += n
            f["enc"][r["enc"]] += ln
            if r["err"]:
                f["errs"][r["errk"]] += n
            f["recent"].append(pkt)
            if r["sni"]:
                self._flow_name(key, f, r["sni"], "sni", ts)
            elif "names" not in f:
                for c, srv in ((src, dst), (dst, src)):
                    hit = self.client_dns.get((c, srv))
                    if hit and ts - hit[1] < CLIENT_DNS_AGE:
                        self._flow_name(key, f, hit[0], "dns", ts)
                        break
            k = (src, dst, r["cat"], r["tr"], r["enc"], r["err"], d, cast)
            e = self.pending[k]
            e[0] += n
            e[1] += ln
            hh = self.hits[(sec // 60 * 60,) + k[:7] + (port,)]
            hh[0] += n
            hh[1] += ln
            mk = (d, r["enc"], r["tr"])
            self.m_traffic[mk] += n
            self.m_bytes[mk] += ln
            if r["err"]:
                self.m_errs[r["errk"]] += n
            if hs.kind == "self" or hd.kind == "self":   # this machine's packets, once each (counts only: nothing is stored)
                self.health.note(n, r["err"], r["errk"], r.get("note", ""), health_mod.flow_id(r))
            if d in ("in", "scan"):
                rem = hs if not ls else hd
                self.m_inbound[((rem.geo or {}).get("cc") or "??", port_label(port), d)] += n

    def _attribute(self, r, src, dst, hs, hd, ts):
        """Credit the remote end of one of this machine's own connections with the program that owns it."""
        tr = r.get("tr")
        if tr not in ("tcp", "udp"):
            return
        mine_src, mine_dst = src in self.self_ips, dst in self.self_ips
        if mine_src == mine_dst:
            return
        lport, rip, rport, remote = (r["sport"], dst, r["dport"], hd) if mine_src else (r["dport"], src, r["sport"], hs)
        hit = self.attr.lookup(tr, lport, procs.norm_ip(rip), rport)
        if hit:
            procs.tally(remote.apps, hit[0], ts)

    def _flow_name(self, key, f, name, how, ts):
        """Record a name this connection was made for. SNI (what the client asked the server for) beats
        a DNS lookup; a DNS name never replaces an SNI one."""
        names = f.setdefault("names", {})
        if names.get(name) == "sni" or names.get(name) == how:
            return
        names[name] = how
        while len(names) > 6:
            names.pop(next(iter(names)))
        self.dirty_flow_names.add(key)
        self.persist_pair_names[(key[0], key[1], name)] = (how, ts)

    @staticmethod
    def flow_name(f):
        names = f.get("names") or {}
        return next((n for n, how in reversed(names.items()) if how == "sni"), None) or next(reversed(names), None)

    def flush_flow_names(self):
        with self.lock:
            out = [[a, b, self.flow_name(self.flows[(a, b)])] for a, b in self.dirty_flow_names if (a, b) in self.flows]
            self.dirty_flow_names.clear()
        return out

    def set_names(self, ip, names=(), asn=None, ptr=None):
        """Record names and the ASN a lookup found. ptr: the address's reverse-DNS name, which is also evidence for
        where it is, whichever lookup found it."""
        with self.lock:
            h = self.hosts.get(ip)
            if not h:
                return
            changed = any(h.add_name(n) for n in (*names, ptr) if n)
            if asn and h.asn != asn:
                h.asn, changed = asn, True
            if ptr and h.kind == "remote":
                self._refine_geo(h, ptr)
            if changed:
                self.dirty_meta.add(ip)
                self.persist_meta.add(ip)

    def flush(self):
        with self.lock:
            ev = [[s, d, c, v[0], v[1], tr, enc, err, dr, ca] for (s, d, c, tr, enc, err, dr, ca), v in self.pending.items()]
            self.pending.clear()
            meta = [self.hosts[ip].meta() for ip in self.dirty_meta if ip in self.hosts]
            self.dirty_meta.clear()
            stats = {"pkts": self.total_pkts, "bytes": self.total_bytes, "hosts": len(self.hosts),
                     "excluded": self.excluded}
        return ev, meta, stats

    def persist(self):
        with self.lock:
            rows = [k + tuple(v) for k, v in self.hits.items()]
            self.hits.clear()
            metas = [self.hosts[ip].meta() for ip in self.persist_meta if ip in self.hosts]
            self.persist_meta.clear()
            pairs = [(a, b, n, how, ts) for (a, b, n), (how, ts) in self.persist_pair_names.items()]
            self.persist_pair_names.clear()
        if pairs:
            self.store.upsert_pair_names(pairs)
        if rows:
            self.store.add_hits(rows)
        if metas:
            self.store.upsert_meta(metas)

    def snapshot(self):
        with self.lock:
            return {"hosts": [h.meta() if (e := h.hop_est()) is None else dict(h.meta(), hop_est=e) for h in self.hosts.values()],
                    "flows": [[a, b, self.flow_name(f)] for (a, b), f in self.flows.items()],
                    "self": sorted(self.self_ips), "gateway": self.gateway}

    def host_detail(self, ip):
        with self.lock:
            h = self.hosts.get(ip)
            return h.detail() if h else None

    def host_traffic(self, ips, limit=200):
        """{ip: {in, out, pkts, last}} bytes received from / sent to each host (in = from it to us), for a panel that
        lists the hosts whose paths cross one router."""
        with self.lock:
            out = {ip: {"in": h.bytes_in, "out": h.bytes_out, "pkts": h.pkts, "last": h.last, "ports": h.port_states(4)}
                   for ip in list(ips)[:limit] if (h := self.hosts.get(ip))}
            for ip, row in out.items():
                if self.hosts[ip].apps:
                    row["apps"] = procs.ranked(self.hosts[ip].apps, 3)
            return out

    def host_meta(self, ips):
        with self.lock:
            return {ip: self.hosts[ip].meta() for ip in ips if ip in self.hosts}

    def flow_detail(self, a, b):
        key = (a, b) if a < b else (b, a)
        with self.lock:
            f = self.flows.get(key)
            if not f:
                return None
            return {"a": self.hosts[key[0]].meta(), "b": self.hosts[key[1]].meta(), "ab": f["ab"], "ba": f["ba"],
                    "pkts": f["pkts"], "first": f["first"], "last": f["last"], "protos": f["protos"].most_common(10),
                    "enc": dict(f["enc"]), "errs": f["errs"].most_common(8), "recent": list(f["recent"])[::-1],
                    "names": sorted(([n, how] for n, how in (f.get("names") or {}).items()), key=lambda x: x[1] != "sni")}

    def prune(self, max_age=1800):
        cutoff = time.time() - max_age
        with self.lock:
            for k in [k for k, f in self.flows.items() if f["last"] < cutoff]:
                del self.flows[k]
            cd = self.client_dns
            while cd and next(iter(cd.values()))[1] < time.time() - CLIENT_DNS_AGE:
                cd.popitem(last=False)
            live = {ip for k in self.flows for ip in k}
            for ip in [ip for ip, h in self.hosts.items() if h.last < cutoff and h.kind == "remote" and ip not in live]:
                del self.hosts[ip]

    # ---- windowed "what's been hit"
    HIT_GROUPS = ("host", "asn", "country", "device", "service", "pair")

    def hits_report(self, window, group, direction="all", asn_resolver=None):
        since = int(time.time() - window) // 60 * 60
        self.persist()
        rows = self.store.query_hits(since)
        ips = {r[0] for r in rows} | {r[1] for r in rows}
        meta = self.store.get_meta(ips)
        meta.update(self.host_meta(ips))

        def kind(ip):
            m = meta.get(ip)
            return m.get("kind") if m and m.get("kind") else ip_kind(ip)

        if group == "asn" and asn_resolver:
            missing = [ip for ip in ips if kind(ip) == "remote" and not (meta.get(ip) or {}).get("asn")]
            for ip, a in asn_resolver(missing).items():
                meta.setdefault(ip, {"ip": ip, "kind": "remote"})["asn"] = a
                self.set_names(ip, (), a)

        pair_names = self.store.get_pair_names({tuple(sorted((r[0], r[1]))) for r in rows}) if group == "pair" else {}
        groups = {}
        for src, dst, cat, tr, enc, err, d, port, pkts, nbytes, first, last in rows:
            if direction != "all" and not (d == direction or (direction == "in" and d == "scan")):
                continue
            src_local, dst_local = kind(src) != "remote", kind(dst) != "remote"
            subject = peer = None
            if group == "pair":
                key = " ⇄ ".join(sorted((src, dst)))
            elif group == "device":
                subject = src if src_local else dst if dst_local else None
                if subject is None:
                    continue
                key = subject
            elif group == "service":
                if d not in ("in", "scan"):
                    continue
                subject = dst if dst_local else src
                key = f"{subject}:{port}/{tr}" if port else f"{subject} ({tr})"
            else:
                subject = dst if not dst_local else src if not src_local else None
                if subject is None:
                    continue
                if group == "asn":
                    a = (meta.get(subject) or {}).get("asn") or {}
                    key = f"AS{a['asn']}" if a.get("asn") else "unknown"
                elif group == "country":
                    key = ((meta.get(subject) or {}).get("geo") or {}).get("country") or "unknown"
                else:
                    key = subject
            if subject:
                peer = dst if subject == src else src
            g = groups.get(key)
            if g is None:
                g = groups[key] = {"key": key, "pkts": 0, "bytes": 0, "out": 0, "in": 0, "first": first, "last": last,
                                   "ips": set(), "peers": set(), "ports": collections.Counter(),
                                   "cats": collections.Counter(), "enc": collections.Counter(),
                                   "tr": collections.Counter(), "dirs": collections.Counter(), "errs": 0, "warns": 0}
            if subject:
                g["ips"].add(subject)
                g["peers"].add(peer)
                g["out" if subject == src else "in"] += nbytes
            else:
                g["ips"].update((src, dst))
            g["pkts"] += pkts
            g["bytes"] += nbytes
            g["first"], g["last"] = min(g["first"], first), max(g["last"], last)
            g["cats"][cat] += nbytes
            g["enc"][enc] += nbytes
            g["tr"][tr] += nbytes
            g["dirs"][d] += pkts
            if port:
                g["ports"][port] += pkts
            if err == 2:
                g["errs"] += pkts
            elif err == 1:
                g["warns"] += pkts
        out = []
        for g in groups.values():
            ips_ = sorted(g["ips"])
            g["ip_count"], g["peer_count"] = len(ips_), len(g["peers"])
            g["ips"], g["peers"] = ips_[:50], sorted(g["peers"])[:25]
            g["ports"] = g["ports"].most_common(12)
            for k in ("cats", "enc", "tr", "dirs"):
                g[k] = dict(g[k])
            if group in ("host", "device", "service"):
                ip = ips_[0]
                g["meta"] = meta.get(ip) or {"ip": ip, "kind": kind(ip)}
            elif group == "pair":
                g["meta"] = [meta.get(ip) or {"ip": ip, "kind": kind(ip)} for ip in ips_]
                g["names"] = pair_names.get(tuple(ips_[:2]), [])
            elif group == "asn":
                g["meta"] = {"asn": next(((meta.get(ip) or {}).get("asn") for ip in ips_ if (meta.get(ip) or {}).get("asn")), None)}
            out.append(g)
        out.sort(key=lambda g: -g["bytes"])
        rng = self.store.hits_range()
        return {"window": window, "group": group, "dir": direction, "since": since, "rows": out[:2000],
                "total_rows": len(out), "history": {"first": rng[0], "last": rng[1], "buckets": rng[2]}}

    # ---- Prometheus exposition
    def metrics(self, info):
        def esc(v):
            return str(v).replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")
        with self.lock:
            lines = ["# HELP pewpew_packets_total Packets seen, by direction/encryption/transport.",
                     "# TYPE pewpew_packets_total counter"]
            lines += [f'pewpew_packets_total{{dir="{d}",enc="{e}",transport="{t}"}} {v}' for (d, e, t), v in self.m_traffic.items()]
            lines += ["# HELP pewpew_bytes_total Bytes seen, by direction/encryption/transport.",
                      "# TYPE pewpew_bytes_total counter"]
            lines += [f'pewpew_bytes_total{{dir="{d}",enc="{e}",transport="{t}"}} {v}' for (d, e, t), v in self.m_bytes.items()]
            lines += ["# HELP pewpew_errors_total Packets flagged as errors or warnings, by kind.",
                      "# TYPE pewpew_errors_total counter"]
            lines += [f'pewpew_errors_total{{kind="{esc(k)}"}} {v}' for k, v in self.m_errs.items()]
            lines += ["# HELP pewpew_inbound_packets_total Remote-initiated packets to local/owned hosts.",
                      "# TYPE pewpew_inbound_packets_total counter"]
            lines += [f'pewpew_inbound_packets_total{{country="{esc(c)}",port="{p}",dir="{d}"}} {v}'
                      for (c, p, d), v in self.m_inbound.items()]
            kinds = collections.Counter(h.kind for h in self.hosts.values())
            lines += ["# HELP pewpew_hosts Hosts currently tracked, by kind.", "# TYPE pewpew_hosts gauge"]
            lines += [f'pewpew_hosts{{kind="{k}"}} {v}' for k, v in kinds.items()]
            lines += ["# HELP pewpew_excluded_packets_total Packets dropped as collector/UI traffic.",
                      "# TYPE pewpew_excluded_packets_total counter", f"pewpew_excluded_packets_total {self.excluded}"]
        return "\n".join(lines) + "\n"

# ---------------------------------------------------------------- sources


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
    tcp = bool(c[F["tcp.srcport"]])
    udp = bool(c[F["udp.srcport"]])
    r = {"ts": ts, "len": _int(c[F["frame.len"]]), "src": src, "dst": dst,
         "smac": first("eth.src"), "vendor": first("eth.src.oui_resolved"), "dmac": first("eth.dst"),
         "proto": c[F["_ws.col.protocol"]] or "?", "info": c[F["_ws.col.info"]],
         "sport": _int(c[F["tcp.srcport"]]) or _int(c[F["udp.srcport"]]),
         "dport": _int(c[F["tcp.dstport"]]) or _int(c[F["udp.dstport"]]),
         "tr": "tcp" if tcp else "udp" if udp else None,
         "ipproto": _int(c[F["ip.proto"]]) or _int(c[F["ipv6.nxt"]]),
         "rst": c[F["tcp.flags.reset"]].split(",")[0] in ("1", "True"),
         "syn": c[F["tcp.flags.syn"]].split(",")[0] in ("1", "True"),
         "ack": c[F["tcp.flags.ack"]].split(",")[0] in ("1", "True"),
         "fin": c[F["tcp.flags.fin"]].split(",")[0] in ("1", "True"), "tlen": _int(c[F["tcp.len"]]),
         "rcode": _int(c[F["dns.flags.rcode"]]) if c[F["dns.flags.response"]].startswith(("1", "True")) else 0,
         "sni": first("tls.handshake.extensions_server_name") or first("http.host"),
         "dhcp_name": first("dhcp.option.hostname"), "answers": (), "qname": "",
         "ttl": _int(first("ip.ttl") or first("ipv6.hlim"))}
    if c[F["icmp.type"]]:
        r["icmp_type"] = _int(c[F["icmp.type"]])
    elif c[F["icmpv6.type"]]:
        r["icmp_type"], r["icmp6"] = _int(c[F["icmpv6.type"]]), True
    if r["rcode"] == 0 and c[F["dns.flags.response"]].startswith(("1", "True")):
        qn = first("dns.qry.name")
        ans = [a for a in (c[F["dns.a"]] + "," + c[F["dns.aaaa"]]).split(",") if a]
        if qn and ans:
            r["answers"], r["qname"] = ans, qn
    return r


UNSPECIFIED = {"0.0.0.0", "::"}
HOSTS_MAX = 50_000              # tracked hosts (each carries counters and packet rings): a scan or spoofed flood must not exhaust memory
PTR_BACKLOG_MAX = 1000          # reverse-DNS lookups queued or running
MAC_TABLE_MAX = 20_000          # MAC -> address ownership, learned from packets (forgeable)
GEO_BACKLOG_MAX = 2000         # addresses waiting for a registry (RDAP) lookup: one per 1.5 s, so a flood must not pile up
CLIENT_DNS_MAX = 50_000         # (client, answer) pairs remembered for naming connections
CLIENT_DNS_AGE = 6 * 3600       # a lookup older than this no longer names a new connection
TSHARK_RESET = 100_000  # packets between tshark session resets


def tshark_cmd(args, iface=None):
    tshark = find_tool("tshark")
    if not tshark:
        sys.exit("tshark not found: install Wireshark / tshark")
    cmd = [tshark, "-l", "-n", "-N", "m", "-Q", "-T", "fields",
           "-E", "separator=/t", "-E", "occurrence=a", "-E", "aggregator=,"]
    for f in FIELDS:
        cmd += ["-e", f]
    if args.pcap:
        cmd += ["-r", args.pcap]
    else:
        cmd += ["-i", iface]
        cmd += ["-M", str(TSHARK_RESET)]  # tshark keeps per-stream state forever otherwise: reset it to bound its memory
        bpf = build_bpf(args)
        if bpf:
            cmd += ["-f", bpf]
    return cmd


def build_bpf(args):
    parts = []
    if args.filter:
        parts.append(f"({args.filter})")
    if not args.no_exclude:
        ex = " or ".join(f"udp port {p}" for p in sorted(args.exclude_udp))
        if ex:
            parts.append(f"not ({ex})")
    return " and ".join(parts)


_request_errors = [0, 0.0]


def _request_failed(path, e):
    """One stderr line a minute for failing requests: the endpoint (no query string, so no address) and the exception type."""
    now = time.time()
    _request_errors[0] += 1
    if now - _request_errors[1] >= 60:
        n, _request_errors[0], _request_errors[1] = _request_errors[0], 0, now
        print(f"request failed: {urlparse(path).path}: {type(e).__name__}" + (f" ({n} since the last line)" if n > 1 else ""),
              file=sys.stderr, flush=True)


_ingest_errors = [0]


def safe_ingest(state, r):
    """One packet we can't digest must not end the capture thread (it would never come back)."""
    try:
        state.ingest(r)
    except Exception as e:
        _ingest_errors[0] += 1
        if _ingest_errors[0] <= 5 or _ingest_errors[0] % 1000 == 0:
            print(f"ingest error #{_ingest_errors[0]}: {type(e).__name__}: {e}", file=sys.stderr, flush=True)


def pump(state, proc, pace=False):
    last = None
    for line in proc.stdout:
        r = parse_line(line)
        if not r:
            continue
        if pace:
            if last is not None and r["ts"] > last:
                time.sleep(min((r["ts"] - last) / pace, 1.0))
            last = r["ts"]
            r["ts"] = time.time()
        safe_ingest(state, r)


def stderr_logger(proc, prefix):
    for line in proc.stderr:
        if isinstance(line, bytes):
            line = line.decode(errors="replace")
        line = line.rstrip()
        if line and "Capturing on" not in line:
            print(f"{prefix}: {line}", file=sys.stderr, flush=True)


def run_tshark(state, args, info):
    cmd = tshark_cmd(args, iface=args.iface)
    while True:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace", bufsize=1)
        threading.Thread(target=stderr_logger, args=(p, "tshark"), daemon=True).start()
        pump(state, p, pace=args.speed if args.pcap else False)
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


def run_demo(state, args, info):
    me = next((ip for ip in sorted(state.self_ips) if "." in ip), "192.168.1.23")
    state.self_ips.add(me)
    gw = state.gateway or "192.168.1.1"
    state.gateway = gw
    lan = ["192.168.1.%d" % i for i in (10, 31, 44, 52, 77, 120)]
    vend = ["Sonos", "Google", "Apple, Inc.", "Raspberry Pi", "Espressif", "Ubiquiti"]
    base = {"smac": "", "vendor": "", "sni": "", "dhcp_name": "", "answers": (), "qname": ""}
    while True:
        x = random.random()
        ts = time.time()
        if x < 0.68:
            ip, name = random.choice(DEMO_REMOTE)
            proto, port, tr = random.choice([("TLSv1.3", 443, "tcp"), ("TLSv1.3", 443, "tcp"), ("QUIC", 443, "udp"),
                                             ("HTTP", 80, "tcp"), ("SSH", 22, "tcp"), ("TCP", 8443, "tcp")])
            out = random.random() < 0.5
            src, dst = (me, ip) if out else (ip, me)
            info_s = f"{50000 if out else port} → {port if out else 50000} demo"
            if random.random() < 0.04:
                info_s = "[TCP Retransmission] " + info_s
            r = {**base, "ts": ts, "len": random.randint(60, 1500), "src": src, "dst": dst, "tr": tr,
                 "smac": "02:00:00:00:00:01" if out else "", "proto": proto, "info": info_s,
                 "sport": 50000 if out else port, "dport": port if out else 50000,
                 "sni": (name or "") if out else "", "rst": random.random() < 0.01, "tlen": random.randint(0, 1200),
                 "fin": random.random() < 0.02}
        elif x < 0.74 and state.watch:
            owned = str(next(state.watch[0][0].hosts(), state.watch[0][0].network_address))
            ip = "%d.%d.%d.%d" % (random.choice([45, 61, 89, 103, 185, 193, 218]), random.randrange(256),
                                  random.randrange(256), random.randrange(1, 255))
            port = random.choice([22, 22, 23, 80, 443, 445, 3389, 5900, 8080, 6379])
            r = {**base, "ts": ts, "len": 60, "src": ip, "dst": owned, "tr": "tcp", "proto": "TCP",
                 "info": f"{random.randint(1025, 65535)} → {port} [SYN]", "sport": random.randint(1025, 65535),
                 "dport": port, "syn": True, "ack": False}
        elif x < 0.78:
            ip, name = random.choice(DEMO_REMOTE)
            r = {**base, "ts": ts, "len": 90, "src": gw, "dst": me, "proto": "DNS", "tr": "udp",
                 "info": f"Standard query response A {name}", "sport": 53, "dport": 53001,
                 "answers": [ip] if name else (), "qname": name or "", "rcode": 3 if random.random() < 0.05 else 0}
        else:
            i = random.randrange(len(lan))
            dst = random.choice([me, gw, "224.0.0.251", "255.255.255.255", random.choice(lan)])
            proto = random.choice(["MDNS", "ARP", "SSDP", "UDP"])
            r = {**base, "ts": ts, "len": random.randint(60, 400), "src": lan[i], "dst": dst,
                 "smac": "02:00:00:00:01:%02x" % i, "vendor": vend[i], "proto": proto,
                 "tr": "l2" if proto == "ARP" else "udp", "info": "demo lan chatter", "sport": 5353, "dport": 5353}
        state.ingest(r)
        time.sleep(random.expovariate(60))


SOURCES = {"tshark": run_tshark, "pcap": run_tshark, "demo": run_demo}

# ---------------------------------------------------------------- http


class QuietServer(ThreadingHTTPServer):
    """Browsers drop connections all the time (tab closed, reload, SSE reconnect): not worth a traceback."""
    daemon_threads = True

    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], (ConnectionResetError, BrokenPipeError, ConnectionAbortedError, TimeoutError)):
            return
        super().handle_error(request, client_address)


def place_evidence(geo, asn):
    """A host's stored record as evidence for pewpath.place: {geo, asn, name}.

    Where the host's name chose the stored place, the name and the GeoIP answer it replaced go back in, so pewpath
    judges both again (a ping can then rule out what the name said). An "edge" mark from older versions was only
    an assumption from the ASN: pewpath makes that call itself."""
    g = dict(geo or {})
    name = None
    if g.get("loc_src") == "hostname" and g.get("loc_name"):
        name = g["loc_name"]
        for k in ("lat", "lon", "radius", "city", "cc", "loc_src", "loc_how", "loc_name"):
            g.pop(k, None)
        g.update(g.pop("loc_raw", None) or {})
    elif g.get("loc_src") == "edge":
        g.pop("loc_src")
        g.pop("edge", None)
    return {"geo": g, "asn": asn, "name": name}


class Handler(BaseHTTPRequestHandler):
    state = lookups = topology = pops = refresher = tracer = shodan_auto = sanity = ipinfo = about = replacer = None
    info = {}
    auth = None
    frontend = "vendor"   # "cdn" (--cdn): index.html names jsdelivr, not /vendor (see frontend.py)
    allowed_hosts = None   # set of Host names served, or None for any (see local_host_names)
    trace_gate = customtrace.Gate()   # rate limit for the Trace tool's starts (see customtrace.py)
    timeout = 120          # idle/stalled connections (a client that stops reading the event stream) give up
    protocol_version = "HTTP/1.1"
    server_version = "pewpew"
    sys_version = ""

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        b = json.dumps(obj, default=list).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def _authorized(self):
        if not self.auth:
            return True
        h = self.headers.get("Authorization", "")
        if h.startswith("Basic "):
            try:
                given = base64.b64decode(h[6:]).decode()
            except ValueError:
                given = ""
            if hmac.compare_digest(given.encode(), self.auth.encode()):
                return True
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="pewpew"')
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def _host_ok(self):
        # DNS rebinding: a page on evil.example whose name is re-pointed at 127.0.0.1 reaches this server as
        # same-origin, so it could read the map and send the X-Pewpew header. Its requests still say
        # "Host: evil.example", so refuse names we weren't started for (only matters without --auth).
        if self.allowed_hosts is None:
            return True
        host = self.headers.get("Host", "").lower()
        host = host[1:].partition("]")[0] if host.startswith("[") else host.partition(":")[0]
        if host in self.allowed_hosts:
            return True
        self._json({"error": "unexpected Host header"}, 421)
        return False

    def _action_ok(self):
        # Endpoints with outside effects need a custom header: browsers can't send it cross-site
        # without a CORS preflight, which this server never approves.
        if self.headers.get("X-Pewpew") == "1":
            return True
        self._json({"error": "missing X-Pewpew header"}, 403)
        return False

    def _placement(self, q):
        """pewpath.place for the hosts asked about: the server owns the host records, the page sends what only it
        knows (a ping time, the last placed hop of its route) and draws what comes back."""
        try:
            asked = json.loads(q.get("q") or "[]")[:PLACEMENT_BATCH]
            home = [float(q["lon"]), float(q["lat"])] if "lat" in q and "lon" in q else None
        except (ValueError, TypeError):
            return {}
        pops_now = self.pops.get() if self.pops else {}
        out = {}
        for item in asked:
            if not isinstance(item, list) or not item or not isinstance(item[0], str):
                continue
            rtt = item[1] if len(item) > 1 and isinstance(item[1], (int, float)) else None
            route = item[2] if len(item) > 2 and isinstance(item[2], list) and len(item[2]) == 2 else None
            with self.state.lock:
                h = self.state.hosts.get(item[0])
                geo, asn = (h.geo or {}, (h.asn or {}).get("asn")) if h else (None, None)
            if geo is not None:
                out[item[0]] = pewpath.place(dict(place_evidence(geo, asn), pops=pops_now, pop_asn=pops.ASN_PROVIDER,
                                                  route=route, rtt=rtt, home=home), self.state.hints)
        return out

    def do_GET(self):
        try:
            self._do_get()
        except (BrokenPipeError, ConnectionError, TimeoutError):
            raise   # the client went away: the server's own handling of that stays
        except Exception as e:   # a bug in one endpoint answers as a JSON error, not a socketserver traceback
            _request_failed(self.path, e)
            try:
                self._json({"error": "internal error"}, 500)
            except OSError:
                pass

    def do_POST(self):
        try:
            self._do_post()
        except (BrokenPipeError, ConnectionError, TimeoutError):
            raise
        except Exception as e:
            _request_failed(self.path, e)
            try:
                self._json({"error": "internal error"}, 500)
            except OSError:
                pass

    def _do_post(self):
        if not self._host_ok() or not self._authorized():
            return
        u = urlparse(self.path)
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).netloc.lower() != self.headers.get("Host", "").lower():
            return self._json({"error": "cross-origin request refused"}, 403)
        if not self._action_ok():
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n).decode("utf-8")) if 0 < n <= 4096 else None
        except (ValueError, UnicodeDecodeError):
            body = None
        if not isinstance(body, dict):
            return self._json({"error": "send a small JSON object"}, 400)
        lk = self.lookups
        if u.path == "/api/trace":   # the Trace tool: {target} starts one, {cancel: ip} stops one
            if body.get("cancel"):
                return self._json({"ok": lk.cancel_custom(str(body["cancel"]))})
            res, code = customtrace.start(lk, self.trace_gate, body)
            return self._json(res, code)
        self._json({"error": "not found"}, 404)

    def _do_get(self):
        if not self._host_ok() or not self._authorized():
            return
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        st, lk = self.state, self.lookups
        if u.path == "/events":
            return self._sse()
        if u.path == "/api/search/places":   # hops by where the rules put them, for the search box (read-only, capped)
            vias = [v for v in q.get("via", "").split(",") if v][:8]
            return self._json({"places": st.store.search_places(q.get("q", "")[:60], vias, q.get("probable") == "1")})
        if u.path == "/api/search/places":   # hops by where the rules put them, for the search box (read-only, capped)
            vias = [v for v in q.get("via", "").split(",") if v][:8]
            return self._json({"places": st.store.search_places(q.get("q", "")[:60], vias, q.get("probable") == "1")})
        if u.path == "/api/health":
            with st.lock:
                rows = [(ip, h.pkts, collections.Counter(h.errs)) for ip, h in st.hosts.items() if h.kind == "remote" and h.errs]
                body = health_mod.payload(st.health, rows)
            return self._json(body)
        if u.path == "/api/snapshot":
            return self._json({**st.snapshot(), **self.info, "caps": lk.capabilities(),
                               "autotrace": self.tracer.status() if self.tracer else None})
        if u.path == "/api/about":   # versions, data sources and flags for the About page: no addresses, tokens, paths or places
            return self._json(self.about.payload(self.ipinfo.status() if self.ipinfo else None) if self.about else {})
        if u.path == "/api/info":   # light status poll (the UI's trace-queue button): no host list
            return self._json({"rev": static_rev(),   # changes when the page's own files do: an open page offers a reload
                               "autotrace": self.tracer.status() if self.tracer else None,
                               "shodan_auto": self.shodan_auto.status() if self.shodan_auto else None,
                               "sanity": self.sanity.status() if self.sanity else None,
                               "placement": self.replacer.status() if self.replacer else None,
                               "ipinfo": self.ipinfo.status() if self.ipinfo else None,
                               "sources": self.refresher.status() if self.refresher else []})
        if u.path == "/api/through":   # traffic of the hosts whose paths cross a router: ?ips=a,b,c
            ips = [x for x in q.get("ips", "").split(",") if x][:200]
            return self._json(st.host_traffic(ips))
        if u.path == "/api/host":
            d = st.host_detail(q.get("ip", "")) or node_detail(lk, q.get("ip", ""))
            if d:
                d["probable"] = probable.describe_host(d, self.refresher, st.hints, lk.origin_from(q))
                d["badges"] = badges.from_facts(d["probable"])
                if d.get("kind") == "self" and self.pops:
                    d["wan_ip"] = self.pops.wan_ip()   # the address the internet sees for this network (NAT), from a CDN trace
                ex = ((d["probable"] or {}).get("exchange") or {}).get("value")
                if isinstance(ex, dict) and ex.get("member_asn"):   # the network PeeringDB lists for this exchange port
                    ex["member_name"] = lk.as_names.get(ex["member_asn"], "")
                hit = lk.shodan_peek(d["ip"], shodan.TTL) if d.get("kind") == "remote" else None   # cache only, no request
                if hit and hit.get("found"):
                    d["shodan"] = shodan.enrich(hit, d["ip"])
                    d["badges"] += shodan.badges(hit, d["ip"])
            return self._json(d or {"error": "unknown host"}, 200 if d else 404)
        if u.path == "/api/flow":
            d = st.flow_detail(q.get("a", ""), q.get("b", ""))
            return self._json(d or {"error": "unknown flow"}, 200 if d else 404)
        if u.path == "/api/autotrace":   # how often a path with live traffic is traced again (the settings panel)
            if not self.tracer:
                return self._json({"error": "auto-trace is off"}, 400)
            if "active_refresh_min" in q or "refresh_min" in q:
                if not self._action_ok():
                    return
                try:
                    if "active_refresh_min" in q:
                        self.tracer.set_active_refresh(int(q["active_refresh_min"]))
                    if "refresh_min" in q:
                        self.tracer.set_refresh(int(q["refresh_min"]))
                except ValueError:
                    return self._json({"error": "the intervals are whole numbers of minutes"}, 400)
            return self._json(self.tracer.status())
        if u.path == "/api/trace/custom":   # a Trace tool run (live or just finished), in memory only
            ip = q.get("ip", "")
            if valid_ip(ip) is None:
                return self._json({"error": "bad ip"}, 400)
            return self._json(probable.annotate_trace(lk.custom_trace(ip, lk.origin_from(q)), self.refresher, st.hints))
        if u.path == "/api/trace":
            if q.get("start") and not self._action_ok():
                return
            ip = q.get("ip", "")
            if q.get("start"):
                res = lk.start_trace(ip)
                if res.get("error"):
                    return self._json(res, 400)
            return self._json(probable.annotate_trace(lk.trace(ip, lk.origin_from(q)), self.refresher, st.hints))
        if u.path == "/api/ping":
            if not self._action_ok():
                return
            ip = q.get("ip", "")
            with st.lock:
                seen = ip in st.hosts
            return self._json(lk.ping(ip) if seen else {"error": "unknown host"}, 200 if seen else 404)
        if u.path == "/api/topology":
            topo = self.topology.get() if self.topology else {"switches": [], "links": [], "attach": {}, "disabled": True}
            return self._json({k: v for k, v in topo.items() if k != "names"})
        if u.path == "/api/runs":   # the stored runs of one route (newest first, at most 10, a few fields per hop), read-only
            ip = q.get("ip", "")
            if valid_ip(ip) is None:
                return self._json({"error": "bad ip"}, 400)
            return self._json({"ip": ip, "runs": lk.trace_runs(ip)})
        if u.path == "/api/routes":
            return self._json(probable.annotate_routes(lk.routes(origin=lk.origin_from(q)), self.refresher, st.hints))
        if u.path == "/api/suggestions":   # unidentified networks and names to send back by hand: read-only, see suggest.py
            own = set(st.self_ips) | {st.gateway, self.pops.wan_ip() if self.pops else None}
            return self._json(suggest.build(suggest.gather(st, lk, place_evidence), st.hints, probable.bundle(self.refresher), own))
        if u.path == "/api/infra":
            return self._json(infra.payload(self.refresher))
        if u.path == "/api/providers":
            return self._json(providers.payload(self.refresher))
        if u.path == "/api/cities":
            return self._json({"cities": cities_payload()})
        if u.path == "/api/placement":   # q = JSON [[ip, rtt_ms|null, [lon, lat]|null], ...], plus the user's own home
            return self._json(self._placement(q))
        if u.path == "/api/pops":
            return self._json({"pops": self.pops.get() if self.pops else {}, "asn": pops.ASN_PROVIDER,
                               "me": self.pops.whereami() if self.pops else None,
                               "fine_asns": sorted(fine_asns(lk.hints))})
        if u.path == "/api/ipinfo":
            if not self._action_ok():
                return
            d = lk.ip_info(q.get("ip", ""))
            if d.get("asn") or d.get("rdns"):
                st.set_names(d["ip"], (), d.get("asn"), ptr=d.get("rdns"))
            return self._json(d)
        if u.path == "/api/asn":
            if not self._action_ok():
                return
            try:
                asn = int(q.get("asn", "").upper().removeprefix("AS"))
            except ValueError:
                return self._json({"error": "bad asn"}, 400)
            if not 0 < asn < 2**32:   # each distinct number costs upstream requests and a cache row
                return self._json({"error": "bad asn"}, 400)
            return self._json(lk.asn_details(asn))
        if u.path == "/api/shodan":
            if not self._action_ok():
                return
            return self._json(lk.shodan(q.get("ip", "")))
        if u.path == "/metrics":
            b = st.metrics(self.info).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; version=0.0.4")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)
            return
        if u.path == "/api/hits":
            try:
                window = max(60, min(int(q.get("window", 3600)), self.info["retention"]))
            except ValueError:
                window = 3600
            group = q.get("group", "host")
            if group not in State.HIT_GROUPS:
                group = "host"
            direction = q.get("dir", "all")
            if direction not in ("all", "in", "out", "scan", "lan"):
                direction = "all"
            resolver = lk.asn_for if group == "asn" and not lk.offline else None
            return self._json(st.hits_report(window, group, direction, resolver))
        path = {"/": "index.html", "": "index.html", "/hits": "hits.html"}.get(u.path, u.path.lstrip("/"))
        full = os.path.realpath(os.path.join(STATIC, path))
        if not full.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(full):
            return self._json({"error": "not found"}, 404)
        ctype = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                 ".json": "application/json"}.get(os.path.splitext(full)[1], "application/octet-stream")
        with open(full, "rb") as fh:
            b = fh.read()
        if path == "index.html":
            b = frontend.render_index(b.decode("utf-8"), self.frontend).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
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


def local_host_names(bind):
    """Host header names that mean this machine when listening on loopback only, else None (any)."""
    if bind not in ("127.0.0.1", "::1", "localhost"):
        return None
    return {"localhost", "127.0.0.1", "::1", bind}


def broadcast_tick(state, n, retention):
    ev, meta, stats = state.flush()
    fn = state.flush_flow_names()
    if ev or meta or fn or n % 10 == 0:
        msg = "data: " + json.dumps({"ev": ev, "meta": meta, "stats": stats, "fn": fn}) + "\n\n"
        for q in list(state.clients):
            try:
                q.put_nowait(msg)
            except queue.Full:
                pass
    # housekeeping must never stop the live feed: a locked or full database only fails this round
    if n % 100 == 0:          # every ~10 s: write the minute buckets + host meta
        try:
            state.persist()
        except Exception as e:
            print(f"persist failed: {e}", file=sys.stderr)
    if n % 6000 == 0:         # every ~10 min
        try:
            state.prune()
            state.store.prune(retention)
        except Exception as e:
            print(f"prune failed: {e}", file=sys.stderr)


def broadcaster(state, interval, retention):
    n = 0
    while True:
        time.sleep(interval)
        n += 1
        try:
            broadcast_tick(state, n, retention)
        except Exception as e:
            print(f"broadcast failed: {type(e).__name__}: {e}", file=sys.stderr)


def parse_duration(s):
    m = re.fullmatch(r"(\d+)\s*([smhdw]?)", s.strip())
    if not m:
        raise argparse.ArgumentTypeError(f"bad duration {s!r} (e.g. 90m, 24h, 7d)")
    return int(m.group(1)) * {"": 1, "s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}[m.group(2)]


def load_hints(paths):
    try:
        return pewpath.load(paths)
    except (AttributeError, TypeError, KeyError, ValueError) as e:   # a file of valid JSON but the wrong shape
        sys.exit(f"pewpew: bad --hints file ({type(e).__name__}: {e}); it must use the same schema as hints.json")


def pewpath_info():
    """Which pewpath this process imported, for /api/info: its hints decide where routers are placed, and a published
    release in place of a checkout silently ignores newer hints."""
    where = os.path.dirname(pewpath.__file__)
    return {"version": getattr(pewpath, "__version__", "?"), "path": where, "published": "site-packages" in where}


def fine_asns(hints):
    """Networks whose addresses are sold in blocks as small as a /32: a path found for one address says little about
    its /24 neighbours. Datacenter providers (own datacenters, or a hosting provider by ASN)."""
    hosting = {a for a, prov in hints.provider_asns.items() if hints.provider_kinds.get(prov) == "hosting"}
    return set(getattr(hints, "own_datacenter_asns", ())) | hosting


def resolve_db(path, source):
    """The SQLite file to use: the one asked for, else the user data dir; demo traffic never lands in real history."""
    return path or (":memory:" if source == "demo" else default_path())


def want_apps(args):
    """--apps, and only for live capture: a replay or demo is not this machine's own sockets."""
    return bool(args.apps) and args.source == "tshark"


def main():
    ap = argparse.ArgumentParser(prog="pewpew-map", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_argument_group("source")
    src.add_argument("--source", choices=sorted(SOURCES), help="traffic source (default: tshark, or pcap with -r)")
    src.add_argument("-i", "--iface", help="capture interface for --source tshark (default: default-route iface)")
    src.add_argument("-f", "--filter", default="", help="extra BPF capture filter, e.g. 'not port 22'")
    src.add_argument("-r", "--pcap", help="replay a pcap/pcapng file")
    src.add_argument("--speed", type=float, default=1.0, help="pcap replay speed multiplier")
    src.add_argument("--exclude-port", action="append", type=int, default=[], metavar="PORT",
                     help="also drop UDP traffic on this port (collector feeds are dropped by default)")
    src.add_argument("--no-exclude", action="store_true", help="don't drop collector feeds / own UI traffic")
    src.add_argument("--watch", action="append", default=[], metavar="IP[/LEN][=LABEL]",
                     help="treat these public (or DNAT target) IPs/prefixes as yours, e.g. 203.0.113.7=web-vm")
    src.add_argument("--demo", action="store_true", help="alias for --source demo")
    src.add_argument("--hints", action="append", default=[], metavar="PATH",
                     help="extra location hints JSON (same schema as hints.json; repeatable)")
    web = ap.add_argument_group("web")
    web.add_argument("--port", type=int, default=8765)
    web.add_argument("--bind", default="127.0.0.1", help="use 0.0.0.0 to view from other machines (set --auth!)")
    web.add_argument("--cdn", action="store_true",
                     help="load d3, topojson and the basemaps from jsdelivr (pinned versions, SRI-checked) instead of the "
                          "copies bundled in the package; default is bundled, so the page works offline and contacts no third party")
    web.add_argument("--auth", default=os.environ.get("PEWPEW_AUTH", ""), metavar="USER:PASS",
                     help="HTTP basic auth (or env PEWPEW_AUTH)")
    topo = ap.add_argument_group("MikroTik topology (switch hops + hostnames)")
    topo.add_argument("--mikrotik", action="append", default=[], metavar="URL",
                      help="RouterOS v7 REST endpoint, e.g. https://pewpew@10.0.0.2 (repeatable; password from "
                           "$PEWPEW_MIKROTIK_PASSWORD; also $PEWPEW_MIKROTIK=url,url)")
    topo.add_argument("--mikrotik-insecure", action="store_true", help="skip TLS verification (self-signed certs)")
    topo.add_argument("--mikrotik-every", type=parse_duration, default=60, metavar="DUR", help="poll interval (default 60s)")
    data = ap.add_argument_group("data & lookups")
    data.add_argument("--mmdb", action="append", default=[], metavar="PATH",
                      help="GeoLite2-City / GeoLite2-ASN .mmdb (repeatable; also auto-detected)")
    data.add_argument("--geo-order", choices=("fresh", "file", "api"), default="fresh",
                      help="which location source sets a host's place: fresh (default) ranks them by age, a live IPinfo answer "
                           "first and the City files by build date; file keeps the order of --mmdb and makes the API one more "
                           "vote; api puts the API first")
    data.add_argument("--ipinfo-vote-only", action="store_true", help="the same as --geo-order file")
    data.add_argument("--no-ipinfo", action="store_true",
                      help="don't use the IPinfo API even when the token is in the environment")
    data.add_argument("--ipinfo-token-env", default="IPINFO_TOKEN", metavar="NAME",
                      help="name of the environment variable that holds the IPinfo API token (default IPINFO_TOKEN). With a "
                           "token pewpew asks IPinfo about the public addresses of hosts and hop routers it places; the token "
                           "itself is never taken as an option")
    data.add_argument("--ipinfo-monthly-limit", type=int, default=150000, metavar="N",
                      help="the plan's requests per month (default 150000); pewpew stops at 95% and spreads the rest over the month")
    data.add_argument("--no-ipinfo-backfill", action="store_true",
                      help="don't look up the addresses already in the saved traceroutes and host list (only new ones)")
    data.add_argument("--ipinfo-backfill-share", type=float, default=30, metavar="PERCENT",
                      help="the part of the monthly IPinfo budget (and of each day's pace) the backfill may use (default 30)")
    data.add_argument("--ipinfo-ttl", type=parse_duration, default=parse_duration("30d"), metavar="DUR",
                      help="how long an IPinfo answer is trusted before it is asked again (default 30d)")
    data.add_argument("--db", default=os.environ.get("PEWPEW_DB"),
                      help="SQLite path (default: the user data dir; --demo keeps nothing unless you pass this)")
    data.add_argument("--retention", type=parse_duration, default=parse_duration("7d"),
                      help="how long to keep hit history (e.g. 24h, 7d; default 7d)")
    data.add_argument("--offline", action="store_true", help="no rDNS, whois, RDAP, PeeringDB, RIPEstat, Shodan or traceroute")
    data.add_argument("--cable-details", action="store_true",
                      help="also fetch each undersea cable's page from TeleGeography (about 700 requests, 1-2 s apart, spread over "
                           "a day, once a year) for exact landing links, RFS year, length and owners")
    data.add_argument("--no-anonymizer-lists", action="store_true",
                      help="don't download the Tor, Mullvad and VPN address lists (see docs/privacy.md)")
    data.add_argument("--no-reputation-lists", action="store_true",
                      help="don't download the FireHOL blocklists (see docs/privacy.md)")
    data.add_argument("--show-own-lookups", action="store_true",
                      help="draw pewpew's own lookup traffic (PeeringDB, RIPEstat, RDAP, Cymru, Shodan, downloads) "
                           "instead of hiding it")
    data.add_argument("--apps", action="store_true",
                      help="read this machine's socket table (lsof / ss) to guess which program made each of its own "
                           "connections and show it as 'probably ...'; off by default (see docs/privacy.md)")
    data.add_argument("--no-sanity", action="store_true",
                      help="don't check the saved traceroutes at start and then daily (prune hosts that never answer, mark "
                           "paths that place nothing or look impossible, drop non-global and old rows)")
    data.add_argument("--replace-saved", action="store_true",
                      help="place every saved traceroute again with the current rules now (otherwise this runs once, in the "
                           "background, whenever the rules change: a new pewpath, hints file or placement logic), writing the "
                           "result to the hop_places table after a dated copy of the database; /api/info shows the progress")
    data.add_argument("--sanity-dry-run", action="store_true", help="run that check but only count and log, change nothing")
    data.add_argument("--sanity-keep", type=parse_duration, default=parse_duration("30d"), metavar="DUR",
                      help="the sanity check deletes traceroutes older than this (default 30d)")
    data.add_argument("--no-rdns", action="store_true", help="don't reverse-resolve remote IPs automatically")
    data.add_argument("--auto-trace", type=int, default=12, metavar="N",
                      help="background traceroutes to map paths: N at a time, busiest hosts first, one per /24 or /48 "
                           "per --trace-refresh (default 12, at most 32; 0 = off; always off with --demo or --offline)")
    data.add_argument("--retrace-active", type=int, default=15, metavar="MINUTES",
                      help="trace a busy host (1 MB or more in the last 10 minutes) again once its route is this old, so busy "
                           "paths stay fresh; also set in the settings panel (default 15; 0 = busy hosts use --trace-refresh)")
    data.add_argument("--trace-refresh", type=int, default=60, metavar="MINUTES",
                      help="trace any other host again once its saved route is this old and it shows traffic again; idle hosts "
                           "are left alone (default 60 = an hour; hosts that never answer wait at least a day)")
    data.add_argument("--trace-burst", type=int, default=600, metavar="SECONDS",
                      help="after start, trace faster for this long (4 more at a time, a start every 0.5 s) while "
                           "every host is new; 0 = no burst (default 600)")
    data.add_argument("--ping-hosts", action="store_true",
                      help="opt in to active pings: one probe (3 echo requests) per remote host per day, only for hosts "
                           "pewpew has seen, one at a time, to rule out places a ping time makes impossible "
                           "(never with --demo or --offline; see docs/privacy.md)")
    data.add_argument("--shodan", action="store_true",
                      help="enable Shodan lookups (uses SHODAN_API_KEY from env, else keyless InternetDB)")
    data.add_argument("--shodan-auto", action="store_true",
                      help="with --shodan: also look up remote hosts that have no useful name, in the background, "
                           "busiest first, one lookup per address per 7 days (sends only the IP; see docs/privacy.md)")
    data.add_argument("--shodan-auto-rate", type=int, default=30, metavar="N",
                      help="most automatic Shodan lookups per hour (default 30, at most 120)")
    args = ap.parse_args()

    if args.demo:
        args.source = "demo"
    if args.shodan_auto and not args.shodan:
        ap.error("--shodan-auto needs --shodan")
    if not args.source:
        args.source = "pcap" if args.pcap else "tshark"
    if args.source == "pcap" and not args.pcap:
        ap.error("--source pcap needs -r FILE")
    args.iface = args.iface or default_iface()
    args.exclude_udp = set() if args.no_exclude else (COLLECTOR_UDP_PORTS | set(args.exclude_port))
    if args.bind not in ("127.0.0.1", "::1", "localhost") and not args.auth:
        print("WARNING: listening beyond localhost without --auth; anyone who can reach this port sees your traffic map",
              file=sys.stderr)

    watch = []
    for w in args.watch:
        net, _, label = w.partition("=")
        try:
            watch.append((ipaddress.ip_network(net.strip(), strict=False), label.strip()))
        except ValueError:
            ap.error(f"bad --watch {w!r}")
    if args.source == "demo":  # made-up LAN: screenshots of the demo must not show the real machine or network
        self_ips, gw = {"192.168.1.23"}, "192.168.1.1"
    else:
        self_ips, gw = local_addrs(args.iface)
    city, asn = find_dbs(args.mmdb, ROOT)
    print(about_mod.traffic_source_line(source=args.source, iface=args.iface, pcap=args.pcap, speed=args.speed, custom_filter=args.filter,
                                        exclude_udp=args.exclude_udp), flush=True)
    where = os.path.dirname(pewpath.__file__)
    print(f"pewpath: {getattr(pewpath, '__version__', '?')} ({where})")   # which copy is running
    sibling = os.path.join(os.path.dirname(ROOT), "pewpath")
    if "site-packages" in where and os.path.isdir(os.path.join(sibling, "pewpath")):
        print(f"WARNING: running published pewpath {getattr(pewpath, '__version__', '?')}, not the checkout next to this one; "
              "start with PEWPATH_DEV=../pewpath to test local changes (`uv run --with-editable` does not override "
              "the copy in the project's environment)", file=sys.stderr)
    HINTS = load_hints(args.hints)   # packaged hints.json + --hints files; one read-only Hints for the whole process
    geo = Geo(city, asn, hints=HINTS, order="file" if args.ipinfo_vote_only else args.geo_order)
    for e in HINTS.errors:
        print(f"hints: {e}", file=sys.stderr)
    args.db = resolve_db(args.db, args.source)
    store = Store(args.db)
    state = State(geo, store, self_ips, gw,
                  {"udp": args.exclude_udp, "tcp_self": set() if args.no_exclude else {args.port}}, watch, hints=HINTS)
    state.health = health_mod.Health(feed=args.source, synthetic=args.source == "demo")
    if args.source == "demo":
        state.self_name = "demo-laptop"
    elif not args.show_own_lookups:
        state.own_lookups = ownlookups.registry
        ownlookups.install()
    if not args.no_rdns and not args.offline and args.source != "demo":
        state.rdns = ThreadPoolExecutor(max_workers=8)
    lookups = Lookups(geo, store, offline=args.offline, shodan=args.shodan, hints=HINTS,
                      ping=args.ping_hosts and args.source != "demo",
                      shodan_auto=args.shodan_auto and args.source != "demo")   # demo traffic is made up: never ask about it
    state.lookups = lookups
    if not args.offline:
        threading.Thread(target=state.geo_worker, daemon=True, name="geo-hints").start()
        # Reference data on one serial scheduler (refresh.py). Provider facilities are not for --demo.
        extra = [] if args.source == "demo" else [providers.SOURCE, *probable.sources(not args.no_anonymizer_lists, not args.no_reputation_lists)]
        details = [infra.details_source(store)] if args.cable_details and args.source != "demo" else []
        Handler.refresher = refresh.Refresher(store, [*infra.SOURCES, *details, *extra])
        threading.Thread(target=Handler.refresher.run, daemon=True, name="refresh").start()
        geo.cloud = cloud.CloudRanges(store)
        threading.Thread(target=geo.cloud.run, kwargs={"on_change": state.regeo}, daemon=True, name="cloud").start()

    info = {"source": args.source, "mode": args.source, "iface": args.iface, "geo": bool(city), "asn_db": bool(asn),
            "retention": args.retention,
            "pewpath": pewpath_info(),
            "excluding": sorted(args.exclude_udp),
            "pcap": os.path.basename(args.pcap) if args.pcap else None, "speed": args.speed, "filtered": bool(args.filter),
            "watch": [{"net": str(n), "label": lab} for n, lab in watch]}
    poller = mikrotik.from_env_and_args(args.mikrotik, args.mikrotik_insecure, args.mikrotik_every)
    if poller:
        poller.on_update = state.apply_topology
        threading.Thread(target=poller.run, daemon=True).start()
        print(f"topology: polling {len(poller.devices)} MikroTik device(s) every {args.mikrotik_every}s")
    token = os.environ.get(args.ipinfo_token_env, "")
    if token and not args.no_ipinfo and not args.offline and args.source != "demo":   # demo traffic is made up
        def own_address(ip):
            pops_ = Handler.pops
            return ip in state.self_ips or ip == state.gateway or (pops_ is not None and ip == pops_.wan_ip())
        cache = ipinfo.IpinfoCache(ipinfo.default_cache_path(args.db))
        landed = []   # called with each address an answer arrives for
        geo.api = ipinfo.IpinfoApi(cache, token, monthly_limit=args.ipinfo_monthly_limit, ttl=args.ipinfo_ttl,
                                   skip=own_address, on_result=lambda ip: [f(ip) for f in (state.regeo_ip, *landed)])
        geo.api.start()
        if not args.no_ipinfo_backfill:
            def usage():
                now = time.time()
                with state.lock:
                    return {ip: (getattr(h, "last", 0) >= now - 600, h.bytes_in + h.bytes_out)
                            for ip, h in state.hosts.items() if h.kind == "remote"}
            share = args.ipinfo_backfill_share
            backfill = ipbackfill.Backfill(store, geo.api, geo, usage=usage, share=share / 100 if share > 1 else share,
                                         window=args.retention)
            landed.append(backfill.note)
            backfill.start()
        Handler.ipinfo = geo.api
        print("ipinfo api: on, sends public IPs of hosts and hop routers to ipinfo.io")
        print(geo.api.summary())
    Handler.state, Handler.lookups, Handler.info, Handler.auth = state, lookups, info, args.auth or None
    Handler.topology = poller
    Handler.frontend = "cdn" if args.cdn else "vendor"
    gone = [] if args.cdn else frontend.missing(os.path.join(STATIC, "vendor"))
    if gone:
        more = ", ..." if len(gone) > 3 else ""
        print(f"WARNING: {len(gone)} bundled frontend file(s) are missing ({', '.join(gone[:3])}{more}): the page shows an error, not the map.\n"
              f"         Download them with  {frontend.FETCH_HINT}  or start with --cdn to load them from jsdelivr.", file=sys.stderr)
    Handler.allowed_hosts = None if args.auth else local_host_names(args.bind)
    # Which CDN/anycast PoPs serve us: places anycast hosts where they really are. Skipped for --demo:
    # the traffic is made up, and real PoPs would reveal where the machine running the demo is.
    if not args.offline and args.source != "demo":
        Handler.pops = pops.PopFinder(geo=geo)
        lookups.where = Handler.pops.whereami
        threading.Thread(target=Handler.pops.run, daemon=True, name="pops").start()

    print(f"geo:     {geo.describe()}")
    Handler.about = about_mod.Facts(root=ROOT, pewpath_mod=pewpath, geo=geo, info=info, retention=args.retention)
    print(f"hints:   {len(HINTS.rules)} hostname rules, {len(HINTS.edge_asns) + len(HINTS.asn_places)} ASN hints, "
          f"{len(HINTS.prefixes)} prefixes from {', '.join(os.path.basename(f) for f in HINTS.files) or 'none'}")
    print(f"db:      {args.db} (history {args.retention // 3600}h)")
    print(f"lookups: {'offline' if args.offline else 'on demand'}"
          f"{'; shodan ' + lookups.capabilities()['shodan_mode'] if args.shodan and not args.offline else ''}")
    if args.exclude_udp:
        print(f"exclude: udp ports {sorted(args.exclude_udp)} + tcp/{args.port} to/from this host")
        print("         (router feeds: NetFlow 2055/9995/9996, IPFIX 4739, sFlow 6343, TZSP 37008, and this page's own traffic;")
        print("          drawing them would show the map's input as traffic. --exclude-port adds more, --no-exclude turns it off)")

    print("apps:    " + ("on (local socket table read every few seconds; program names stay in memory)" if want_apps(args)
                           else "off (--apps guesses the program behind this machine's own connections)"))
    if want_apps(args):
        state.attr = procs.Attribution()
        threading.Thread(target=state.attr.run, daemon=True, name="procs").start()
    info["apps"] = state.attr is not None
    threading.Thread(target=SOURCES[args.source], args=(state, args, info), daemon=True).start()
    threading.Thread(target=broadcaster, args=(state, 0.1, args.retention), daemon=True).start()
    if args.auto_trace > 0 and not args.offline and args.source != "demo":  # demo: real traces would reveal your path
        Handler.tracer = autotrace.AutoTracer(lookups, workers=args.auto_trace, burst=args.trace_burst, fine_asns=fine_asns(lookups.hints),
                                             refresh=max(5, args.trace_refresh) * 60, active_refresh=max(0, args.retrace_active) * 60)
        Handler.tracer.start(state)
        print(f"trace:   auto-tracing remote hosts (unplaced first), {Handler.tracer.workers} at a time, one per /24 per {args.trace_refresh} min"
              + (f"; faster for the first {args.trace_burst // 60} min" if args.trace_burst else ""))

    if not args.no_sanity and args.source != "demo":   # a demo's database is throwaway
        Handler.sanity = sanity.Sanity(store, hints=HINTS, keep=args.sanity_keep, dry_run=args.sanity_dry_run)
        Handler.sanity.start()

    if args.source != "demo" or args.replace_saved:   # a demo's database is throwaway
        Handler.replacer = replace_saved.Replacer(store, lookups, hints_files=HINTS.files, force=args.replace_saved)
        Handler.replacer.start()
        print(f"placement: saved traces follow rules {Handler.replacer.stamp}"
              + (" (placing them again now)" if args.replace_saved else ""))

    srv = QuietServer((args.bind, args.port), Handler)
    srv.daemon_threads = True
    print(f"pewpew → http://{args.bind}:{args.port}   source={args.source}"
          f"{' iface=' + args.iface if args.source == 'tshark' else ''} gw={gw}", flush=True)
    if lookups.shodan_auto:
        Handler.shodan_auto = shodan.AutoShodan(lookups, per_hour=args.shodan_auto_rate)
        threading.Thread(target=Handler.shodan_auto.run, args=(state,), daemon=True, name="shodan-auto").start()
        print(f"shodan:  automatic lookups for unnamed hosts, at most {Handler.shodan_auto.per_hour} an hour, once per address per 7 days")

    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        state.persist()


if __name__ == "__main__":
    main()
