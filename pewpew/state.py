"""The live picture: every host and flow seen, built from classified packets (ingest), named and placed in the
background, flushed to the page ten times a second and rolled up into the SQLite history."""
import collections
import ipaddress
import json
import queue
import socket
import sys
import threading
import time

import pewpath
from pewpath import geohint

from .geoip.geo import rule_source
from .lookup import shodan
from .packets import health as health_mod
from .packets import hopest, macs, ownlookups, procs
from .packets.classify import cast_of, classify, ip_kind, port_label, server_is_dst

# ---------------------------------------------------------------- state


class Host:
    __slots__ = (
        "apps",
        "asn",
        "asn_asked",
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
        self.asn_asked = False   # the geo worker has asked for this host's network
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
        # pewpew's own lookups and downloads: known by connection (ownlookups.Registry), left out of everything unless
        # include_own, and rolled up apart from the rest so the history can show or hide them later
        self.own_lookups = None
        self.include_own = False
        self.own_hits = collections.defaultdict(lambda: [0, 0])
        self.own_only, self.own_flows = set(), set()   # hosts and flows that exist only because of that traffic
        self.own_pkts = 0
        self.probes = ownlookups.Registry(ttl=30)      # TCP traceroute probes seen, so their answers are dropped too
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
        # once per address, except a host made again after it was dropped: it has no network yet
        batch = [ip for ip in dict.fromkeys(batch)
                 if ip not in seen or ((h := self.hosts.get(ip)) is not None and not h.asn and not h.asn_asked)]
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
                    h.asn_asked = True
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
            self._want_asn(h)   # also one that came named and precisely placed, which nothing else would queue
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
        self.own_only -= gone
        for k in [k for k in self.flows if k[0] in gone or k[1] in gone]:
            del self.flows[k]
        self.evicted += len(gone)

    def is_own_trace(self, r):
        """Packets of pewpew's own traceroutes: the probes (UDP to the 33434+ range, echo requests, or the TCP
        fallback's SYNs) and what comes back (time-exceeded from each hop router, unreachable or a TCP answer from the target)."""
        if self.lookups is None:
            return False
        t = r.get("icmp_type")
        if t is None and r.get("tr") == "tcp":
            return self._is_tcp_probe(r)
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

    def _is_tcp_probe(self, r):
        """A SYN to a trace target with a hop-count TTL (an ordinary connection starts at 64 or more), or an answer to one."""
        if self.probes.matches(r, self.self_ips):
            return True
        if not (r.get("syn") and not r.get("ack") and 0 < (r.get("ttl") or 0) <= PROBE_TTL_MAX) or r["src"] not in self.self_ips \
                or r["dst"] not in self.lookups.tracing_targets():
            return False
        self.probes.add("tcp", r["src"], r["sport"], r["dst"], r["dport"])
        return True

    def _note_own(self, r, way):
        """Hidden own traffic: nothing but its minute bucket, for when the history is asked to include it."""
        remote, port = (r["dst"], r["dport"]) if way == "out" else (r["src"], r["sport"])
        d = "out" if ip_kind(remote) == "remote" else "lan"
        with self.lock:
            e = self.own_hits[(int(r["ts"]) // 60 * 60, r["src"], r["dst"], r["cat"], r["tr"], r["enc"], r["err"], d, port)]
            e[0] += r.get("n", 1)
            e[1] += r["len"]

    def set_include_own(self, on):
        """Show or hide pewpew's own traffic in the live picture. Turning it on counts it from now. Turning it off also
        forgets the hosts and connections that were only that traffic and tells open pages to; a host that had other
        traffic too keeps its totals until it ages out."""
        with self.lock:
            self.include_own = bool(on)
            gone, links = set(), []
            if not on:
                gone = {ip for ip in self.own_only if ip in self.hosts and self.hosts[ip].kind == "remote"}
                links = [k for k in self.flows if k in self.own_flows or k[0] in gone or k[1] in gone]
                for k in links:
                    del self.flows[k]
                for ip in gone:
                    del self.hosts[ip]
                dead = set(links)
                for k in [k for k in self.pending if tuple(sorted(k[:2])) in dead]:
                    del self.pending[k]
                self.dirty_meta -= gone
                self.persist_meta -= gone
                self.own_only.clear()
                self.own_flows.clear()
        msg = "data: " + json.dumps({"own": {"include": bool(on), "hosts": sorted(gone), "flows": links}}) + "\n\n"
        for q in list(self.clients):
            try:
                q.put_nowait(msg)
            except queue.Full:
                pass

    def is_excluded(self, r):
        sp, dp, tr = r["sport"], r["dport"], r.get("tr")
        if self.is_own_trace(r):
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
        own = self.own_lookups.matches(r, self.self_ips) if self.own_lookups is not None else None
        if own:
            self.own_pkts += r.get("n", 1)
            if not self.include_own:
                self._note_own(r, own)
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
            if own:
                self.own_only.update(ip for ip in (src, dst) if ip not in self.hosts)
            elif self.own_only:
                self.own_only.difference_update((src, dst))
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
            if not own:
                if self.own_flows:
                    self.own_flows.discard(key)
            elif f is None:
                self.own_flows.add(key)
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
            hh = (self.own_hits if own else self.hits)[(sec // 60 * 60,) + k[:7] + (port,)]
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
            own = [k + tuple(v) for k, v in self.own_hits.items()]
            self.own_hits.clear()
            metas = [self.hosts[ip].meta() for ip in self.persist_meta if ip in self.hosts]
            self.persist_meta.clear()
            pairs = [(a, b, n, how, ts) for (a, b, n), (how, ts) in self.persist_pair_names.items()]
            self.persist_pair_names.clear()
        if pairs:
            self.store.upsert_pair_names(pairs)
        if rows:
            self.store.add_hits(rows)
        if own:
            self.store.add_hits(own, own=True)
        if metas:
            self.store.upsert_meta(metas)

    def snapshot(self):
        with self.lock:
            return {"hosts": [h.meta() if (e := h.hop_est()) is None else dict(h.meta(), hop_est=e) for h in self.hosts.values()],
                    "flows": [[a, b, self.flow_name(f)] for (a, b), f in self.flows.items()],
                    "self": sorted(self.self_ips), "gateway": self.gateway, "include_own": self.include_own}

    def host_detail(self, ip):
        with self.lock:
            h = self.hosts.get(ip)
            return h.detail() if h else None

    def host_traffic(self, ips, limit=200):
        """{ip: {in, out, pkts, last}} bytes received from / sent to each host (in = from it to us), for a panel that
        lists the hosts whose paths cross one router. hop_est (Host.hop_est) is there once it is known."""
        with self.lock:
            out = {ip: {"in": h.bytes_in, "out": h.bytes_out, "pkts": h.pkts, "last": h.last, "ports": h.port_states(4)}
                   for ip in list(ips)[:limit] if (h := self.hosts.get(ip))}
            for ip, row in out.items():
                if self.hosts[ip].apps:
                    row["apps"] = procs.ranked(self.hosts[ip].apps, 3)
                if (est := self.hosts[ip].hop_est()) is not None:
                    row["hop_est"] = est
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
            self.own_only &= self.hosts.keys()
            self.own_flows &= self.flows.keys()

    # ---- windowed "what's been hit"
    HIT_GROUPS = ("host", "asn", "country", "device", "service", "pair")

    def hits_report(self, window, group, direction="all", asn_resolver=None):
        since = int(time.time() - window) // 60 * 60
        self.persist()
        rows = self.store.query_hits(since, own=self.include_own)
        ips = {r[0] for r in rows} | {r[1] for r in rows}
        meta = self.store.get_meta(ips)
        meta.update(self.host_meta(ips))
        if self.include_own:   # traffic that was hidden when seen left no host record: place it now
            for ip in ips - meta.keys():
                if ip_kind(ip) == "remote":
                    meta[ip] = {"ip": ip, "kind": "remote", "geo": self.geo.lookup(ip)}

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
            lines += ["# HELP pewpew_own_packets_total Packets of pewpew's own lookups and downloads (elsewhere only when included).",
                      "# TYPE pewpew_own_packets_total counter", f"pewpew_own_packets_total {self.own_pkts}"]
        return "\n".join(lines) + "\n"


PROBE_TTL_MAX = 32              # traceroute probes start with a TTL up to the tracer's hop limit


UNSPECIFIED = {"0.0.0.0", "::"}


HOSTS_MAX = 50_000              # tracked hosts (each carries counters and packet rings): a scan or spoofed flood must not exhaust memory


PTR_BACKLOG_MAX = 1000          # reverse-DNS lookups queued or running


MAC_TABLE_MAX = 20_000          # MAC -> address ownership, learned from packets (forgeable)


GEO_BACKLOG_MAX = 2000         # addresses waiting for a registry (RDAP) lookup: one per 1.5 s, so a flood must not pile up


CLIENT_DNS_MAX = 50_000         # (client, answer) pairs remembered for naming connections


CLIENT_DNS_AGE = 6 * 3600       # a lookup older than this no longer names a new connection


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
