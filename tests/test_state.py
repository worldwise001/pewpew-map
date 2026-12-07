import argparse
import collections
import ipaddress
import os
import tempfile
import time
import unittest

from pewpew import cli, state
from pewpew.api import places as api_places
from pewpew.geoip.geo import Geo
from pewpew.packets import capture, classify
from pewpew.store import Store


def rec(src, dst, sport=0, dport=0, proto="TCP", tr="tcp", n=1, length=100, **kw):
    r = {"ts": time.time(), "len": length, "n": n, "src": src, "dst": dst, "smac": "", "vendor": "", "proto": proto,
         "info": "", "sport": sport, "dport": dport, "sni": "", "dhcp_name": "", "answers": (), "qname": "", "tr": tr}
    r.update(kw)
    return r


class ClassifyTest(unittest.TestCase):
    def c(self, **kw):
        base = {"proto": "TCP", "sport": 50000, "dport": 443, "info": ""}
        base.update(kw)
        return classify.classify(base)

    def test_categories_and_encryption(self):
        self.assertEqual((self.c()["cat"], self.c()["enc"]), ("tls", "enc"))
        self.assertEqual(self.c(proto="HTTP", dport=80)["enc"], "plain")
        self.assertEqual(self.c(proto="DNS", dport=53, tr="udp")["cat"], "dns")
        self.assertEqual(self.c(proto="QUIC", tr="udp")["cat"], "quic")
        self.assertEqual(self.c(proto="SSH", dport=22)["cat"], "ssh")
        self.assertEqual(self.c(proto="ARP", sport=0, dport=0)["tr"], "l2")
        self.assertEqual(self.c(proto="ICMP", sport=0, dport=0, ipproto=1)["enc"], "ctl")

    def test_errors(self):
        self.assertEqual(self.c(rst=True)["errk"], "TCP reset")
        self.assertEqual(self.c(proto="ICMP", icmp_type=3)["err"], 2)
        self.assertEqual(self.c(proto="ICMP", icmp_type=11)["err"], 1)
        self.assertEqual(self.c(proto="ICMPv6", icmp_type=1, icmp6=True)["errk"], "ICMP unreachable")
        self.assertEqual(self.c(proto="DNS", rcode=3)["errk"], "DNS NXDOMAIN")
        self.assertEqual(self.c(info="[Malformed Packet]")["errk"], "malformed")
        self.assertEqual(self.c(info="[TCP Retransmission] x")["err"], 1)
        self.assertEqual(self.c()["err"], 0)

    def test_helpers(self):
        self.assertEqual(classify.cast_of("10.0.0.255"), "b")
        self.assertEqual(classify.cast_of("10.0.0.5", "ff:ff:ff:ff:ff:ff"), "b")
        self.assertEqual(classify.cast_of("224.0.0.251"), "m")
        self.assertEqual(classify.cast_of("10.0.0.5", "01:00:5e:00:00:fb"), "m")
        self.assertEqual(classify.cast_of("10.0.0.5"), "u")
        self.assertEqual(classify.ip_kind("192.168.1.5"), "local")
        self.assertEqual(classify.ip_kind("239.255.255.250"), "multicast")
        self.assertEqual(classify.ip_kind("1.1.1.1"), "remote")
        self.assertTrue(classify.server_is_dst(50000, 443))
        self.assertFalse(classify.server_is_dst(22, 50000))
        self.assertEqual(classify.port_label(443), "443")
        self.assertEqual(classify.port_label(40000), "other")
        self.assertEqual(cli.parse_duration("7d"), 7 * 86400)
        self.assertEqual(cli.parse_duration("90m"), 5400)
        with self.assertRaises(argparse.ArgumentTypeError):
            cli.parse_duration("soon")

    def test_parse_line(self):
        vals = dict.fromkeys(classify.FIELDS, "")
        vals.update({"frame.time_epoch": "1700000000.5", "frame.len": "120", "ip.src": "192.168.1.10",
                     "ip.dst": "93.184.216.34", "tcp.srcport": "50000", "tcp.dstport": "443", "ip.proto": "6",
                     "_ws.col.protocol": "TLSv1.3", "tls.handshake.extensions_server_name": "example.com",
                     "tcp.flags.syn": "1", "tcp.flags.ack": "0", "eth.src": "02:00:00:00:00:01"})
        r = classify.parse_line("\t".join(vals[f] for f in classify.FIELDS))
        self.assertEqual((r["src"], r["dport"], r["tr"], r["sni"], r["syn"], r["ack"]),
                         ("192.168.1.10", 443, "tcp", "example.com", True, False))
        self.assertIsNone(classify.parse_line("\t" * 5))
        dns = dict.fromkeys(classify.FIELDS, "")
        dns.update({"ip.src": "192.168.1.1", "ip.dst": "192.168.1.10", "udp.srcport": "53", "udp.dstport": "5000",
                    "dns.flags.response": "1", "dns.qry.name": "example.com", "dns.a": "93.184.216.34",
                    "icmp.type": "", "frame.time_epoch": "x"})
        r = classify.parse_line("\t".join(dns[f] for f in classify.FIELDS))
        self.assertEqual((r["qname"], list(r["answers"]), r["tr"]), ("example.com", ["93.184.216.34"], "udp"))


class StateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(os.path.join(self.tmp.name, "t.sqlite"))
        self.st = state.State(Geo(None, None), self.store, {"192.168.1.10"}, "192.168.1.1",
                               {"udp": {2055}, "tcp_self": {8765}},
                               [(ipaddress.ip_network("203.0.113.10/32"), "web-vm")])

    def ingest(self, *recs):
        for r in recs:
            self.st.ingest(r)
        return self.st.flush()

    def test_every_remote_host_is_queued_for_its_network(self):
        from unittest import mock
        self.st.lookups = mock.Mock(offline=False)
        self.ingest(rec("192.168.1.10", "8.8.4.4", 50000, 443))
        h = self.st.hosts["8.8.4.4"]
        while not self.st.geo_queue.empty():
            self.st.geo_queue.get_nowait()
        h.geo = {"anycast": True}          # anycast and CDN hosts used to be skipped
        self.st._refine_geo(h)
        self.assertEqual(self.st.geo_queue.get_nowait(), "8.8.4.4")
        h.asn = {"asn": 15169, "name": "Google"}
        self.st._refine_geo(h)
        self.assertTrue(self.st.geo_queue.empty())

    def test_a_named_precisely_placed_host_is_queued_and_asked_again_when_made_again(self):
        from unittest import mock
        self.st.geo = mock.Mock()
        self.st.geo.lookup.return_value = {"lat": 40.0, "lon": -83.0, "radius": 50, "city": "Columbus", "cc": "US", "loc_src": "cloud"}
        self.st.lookups = mock.Mock(offline=False)
        self.st.lookups.asn_for.return_value = {"8.8.4.4": {"asn": 64500, "name": "EXAMPLE"}}
        self.st.dns_map["8.8.4.4"] = "app.example.com"
        seen = set()   # 8.8.4.4: a documentation address counts as local, and only remote hosts are looked up
        for _ in range(2):
            self.ingest(rec("192.168.1.10", "8.8.4.4", 50000, 443))
            self.assertFalse(self.st.geo_queue.empty())
            self.st._geo_round(seen, collections.deque())
            self.assertEqual(self.st.hosts["8.8.4.4"].asn, {"asn": 64500, "name": "EXAMPLE"})
            del self.st.hosts["8.8.4.4"]   # dropped for being idle

    def test_ports_say_whether_they_were_encrypted(self):
        from unittest import mock
        self.ingest(rec("192.168.1.10", "198.51.100.5", 50000, 443, proto="TLS"),
                    rec("192.168.1.10", "198.51.100.5", 50001, 80, proto="HTTP"),
                    rec("192.168.1.10", "198.51.100.5", 50002, 5222, proto="XMPP"))
        got = {p: s for p, _n, s in self.st.hosts["198.51.100.5"].port_states()}
        self.assertEqual((got[443], got[80], got[5222]), ("enc", "plain", "unk"))
        self.assertEqual(self.st.host_traffic(["198.51.100.5"])["198.51.100.5"]["ports"][0][0], 443)
        self.assertNotIn("hop_est", self.st.host_traffic(["198.51.100.5"])["198.51.100.5"])
        with mock.patch.object(state.Host, "hop_est", return_value=9):
            self.assertEqual(self.st.host_traffic(["198.51.100.5"])["198.51.100.5"]["hop_est"], 9)

    def test_host_table_is_bounded_and_keeps_the_important_hosts(self):
        from unittest import mock
        with mock.patch.object(state, "HOSTS_MAX", 50):
            self.ingest(rec("192.168.1.10", "192.168.1.1", 50000, 443))   # this machine and the gateway
            for i in range(200):   # a scan from many addresses
                self.ingest(rec(f"198.51.100.{i}", "203.0.113.10", 40000, 22, ts=1000.0 + i))
        self.assertLessEqual(len(self.st.hosts), 50)
        self.assertIn("192.168.1.10", self.st.hosts)
        self.assertIn("192.168.1.1", self.st.hosts)
        self.assertIn("203.0.113.10", self.st.hosts)           # the watched address
        self.assertIn("198.51.100.199", self.st.hosts)         # newest stays, oldest goes
        self.assertNotIn("198.51.100.0", self.st.hosts)
        self.assertTrue(all(k[0] in self.st.hosts and k[1] in self.st.hosts for k in self.st.flows))
        self.assertIsNone(self.st.flow_detail("198.51.100.0", "203.0.113.10"))

    def test_shodan_name_is_the_weakest_name(self):
        from unittest import mock
        self.ingest(rec("192.168.1.10", "198.51.100.7", 50000, 443))
        ip = "198.51.100.7"
        h = self.st.hosts[ip]
        h.kind = "remote"   # documentation space classifies as local; the point here is the naming rule
        self.st.apply_shodan_name(ip, "www.example.org")                      # no name yet: used, and labelled
        self.assertEqual(self.st.host_detail(ip)["name_src"], "shodan")
        self.assertEqual(self.st.host_detail(ip)["names"][-1], "www.example.org")
        with mock.patch("socket.gethostbyaddr", return_value=("198-51-100-7.example.net", [], [])):
            self.st._ptr(ip)                                                  # a generic PTR does not displace it
        self.assertEqual(list(h.names), ["www.example.org"])
        with mock.patch("socket.gethostbyaddr", return_value=("mail.example.net", [], [])):
            self.st._ptr(ip)                                                  # a real PTR does
        self.assertEqual(list(h.names)[-1], "mail.example.net")
        self.assertNotIn("name_src", self.st.host_detail(ip))
        self.st.apply_shodan_name(ip, "other.example.org")                    # a real name is never replaced
        self.assertNotIn("other.example.org", h.names)

    def test_shodan_name_replaces_only_a_generic_ptr(self):
        self.ingest(rec("192.168.1.10", "198.51.100.8", 50000, 443))
        ip = "198.51.100.8"
        self.st.hosts[ip].kind = "remote"
        self.st.hosts[ip].add_name("198-51-100-8.example.net")
        self.st.apply_shodan_name(ip, "www.example.org")
        self.assertEqual(list(self.st.hosts[ip].names)[-1], "www.example.org")
        self.st.apply_shodan_name("192.168.1.10", "x.example.org")           # LAN host: ignored
        self.assertNotIn("name_src", self.st.host_detail("192.168.1.10"))

    def test_reverse_lookups_are_capped(self):
        from unittest import mock
        submitted = []

        class Pool:
            def submit(self, fn, ip):
                submitted.append((fn, ip))
        self.st.rdns = Pool()
        with mock.patch.object(state, "PTR_BACKLOG_MAX", 5):
            for i in range(20):
                self.ingest(rec("192.168.1.10", f"198.51.100.{i}", 50000, 443))
        self.assertEqual(len(submitted), 5)
        fn, ip = submitted[0]
        with mock.patch("socket.gethostbyaddr", side_effect=OSError):
            fn(ip)   # finishing a lookup frees its slot
        self.assertEqual(self.st.ptr_pending, 4)

    def test_connection_names_from_dns_then_sni(self):
        me, cdn, other = "192.168.1.10", "104.16.1.1", "192.168.1.44"
        # the resolver answers *me*: github.com -> cdn
        self.ingest(rec("192.168.1.1", me, 53, 50001, proto="DNS", tr="udp", qname="github.com", answers=[cdn]))
        self.ingest(rec(me, cdn, 50000, 443, proto="TLSv1.3"))
        self.assertEqual(self.st.flush_flow_names(), [[cdn, me, "github.com"]])  # pairs are sorted
        self.assertEqual(self.st.flow_detail(me, cdn)["names"], [["github.com", "dns"]])
        # someone else talking to the same CDN address didn't look github.com up: no name for that pair
        self.ingest(rec(other, cdn, 50000, 443, proto="TLSv1.3"))
        self.assertEqual(self.st.flow_detail(other, cdn)["names"], [])
        # the TLS name the client actually sent wins over the lookup, and is listed first
        self.ingest(rec(me, cdn, 50002, 443, proto="TLSv1.3", sni="api.github.com"))
        self.assertEqual(self.st.flow_detail(me, cdn)["names"], [["api.github.com", "sni"], ["github.com", "dns"]])
        self.assertEqual(self.st.flush_flow_names(), [[cdn, me, "api.github.com"]])
        self.assertIn([cdn, me, "api.github.com"], self.st.snapshot()["flows"])
        # persisted for the hits page's pair view
        self.st.persist()
        self.assertEqual(self.store.get_pair_names([(cdn, me)])[(cdn, me)], [["api.github.com", "sni"], ["github.com", "dns"]])
        rows = self.st.hits_report(3600, "pair")["rows"]
        self.assertEqual(next(r for r in rows if cdn in r["ips"] and me in r["ips"])["names"][0], ["api.github.com", "sni"])

    def test_stale_or_mdns_lookups_dont_name_connections(self):
        me, ip = "192.168.1.10", "93.184.216.34"
        old = time.time() - state.CLIENT_DNS_AGE - 60
        self.ingest(rec("192.168.1.1", me, 53, 50001, proto="DNS", tr="udp", qname="old.example", answers=[ip], ts=old))
        self.ingest(rec(me, ip, 50000, 443))
        self.assertEqual(self.st.flow_detail(me, ip)["names"], [])
        self.ingest(rec("192.168.1.44", me, 5353, 5353, proto="MDNS", tr="udp", qname="tv.local", answers=["192.168.1.44"]))
        self.assertNotIn((me, "192.168.1.44"), self.st.client_dns)

    def test_own_traceroute_packets_are_left_off_the_map(self):
        me, target, hop = "192.168.1.10", "93.184.216.34", "198.51.100.7"
        probe = rec(me, target, 50000, 33435, proto="UDP", tr="udp")
        reply = rec(hop, me, proto="ICMP", tr=None, icmp_type=11)
        done = rec(target, me, proto="ICMP", tr=None, icmp_type=3)

        class Lk:
            targets = set()
            offline = True

            def tracing_targets(self):
                return self.targets
        self.st.lookups = Lk()
        self.ingest(probe, reply, done)               # no trace running: ordinary traffic
        self.assertIn(hop, self.st.hosts)
        self.st = state.State(Geo(None, None), self.store, {me}, "192.168.1.1", {"udp": set(), "tcp_self": set()}, [])
        Lk.targets = {target}
        self.st.lookups = Lk()
        self.ingest(probe, reply, done)
        self.assertEqual((self.st.excluded, sorted(self.st.hosts)), (3, []))
        self.ingest(rec(me, target, 50001, 443, proto="TLSv1.3"))   # real traffic to the same host still counts
        self.assertIn(target, self.st.hosts)

    def test_own_ping_echo_and_reply_are_left_off_the_map(self):
        me, target = "192.168.1.10", "93.184.216.34"

        class Lk:
            offline = True

            def tracing_targets(self):
                return {target}
        self.st.lookups = Lk()
        self.ingest(rec(me, target, proto="ICMP", tr=None, icmp_type=8), rec(target, me, proto="ICMP", tr=None, icmp_type=0))
        self.assertEqual((self.st.excluded, sorted(self.st.hosts)), (2, []))

    def test_router_is_not_named_by_a_dhcp_reply_and_its_mac_owns_nobody_else(self):
        me, gw, tv, routed = "192.168.1.10", "192.168.1.1", "192.168.1.44", "192.168.50.7"
        rmac = "02:00:00:00:00:99"
        # the DHCP server's reply echoes the client's hostname: that names the client, not the router
        self.ingest(rec(gw, tv, 67, 68, proto="DHCP", tr="udp", smac=rmac, dhcp_name="speaker"))
        self.assertEqual(self.st.hosts[gw].hostname, "")
        self.ingest(rec(tv, gw, 68, 67, proto="DHCP", tr="udp", dhcp_name="speaker"))
        self.assertEqual(self.st.hosts[tv].hostname, "speaker")
        # a host on another subnet arrives with the router's MAC: it doesn't become that MAC's owner
        self.ingest(rec(routed, me, 50000, 443, smac=rmac))
        self.assertNotIn(rmac, self.st.mac_owner)
        self.assertEqual((self.st.hosts[routed].mac, self.st.hosts[routed].vendor), ("", ""))
        # one that took the router's MAC before it was known to be the router's gives it back
        self.st = state.State(Geo(None, None), self.store, {me}, gw, {"udp": set(), "tcp_self": set()}, [])
        self.ingest(rec(routed, me, 50000, 443, smac=rmac, vendor="Qotom"))
        self.assertEqual(self.st.hosts[routed].vendor, "Qotom")
        self.ingest(rec(gw, me, 50001, 443, smac=rmac, vendor="Qotom"))
        self.assertEqual((self.st.hosts[routed].mac, self.st.hosts[gw].vendor), ("", "Qotom"))

    def test_a_device_mac_that_changes_is_followed_but_never_the_routers(self):
        me, gw, dev = "192.168.1.10", "192.168.1.1", "192.168.1.44"
        rmac, m1, m2 = "02:00:00:00:00:99", "a4:83:e7:00:00:01", "02:11:22:33:44:55"
        self.ingest(rec(gw, me, 53, 50000, smac=rmac, vendor="Qotom"), rec(dev, me, 50000, 443, smac=m1, vendor=""))
        h = self.st.hosts[dev]
        self.assertEqual((h.mac, self.st.mac_owner.get(m1)), (m1, dev))
        self.ingest(*[rec(dev, me, 50000, 443, smac=rmac, vendor="Qotom")] * 5)   # routed through the router: not its MAC
        self.assertEqual(h.mac, m1)
        self.ingest(*[rec(dev, me, 50000, 443, smac=m2, vendor="")] * 3)   # it now shows a private address
        self.assertEqual(h.mac, m2)
        self.assertNotIn(m1, self.st.mac_owner)
        self.assertEqual(self.st.mac_owner.get(m2), dev)
        d = h.detail()
        self.assertEqual([(e["oui"], e["private"]) for e in d["macs"]], [("a4:83:e7", False), ("02:11:22", True)])

    def test_unspecified_source_is_the_device_that_owns_the_mac(self):
        mac = "02:00:00:00:00:01"
        self.ingest(rec("192.168.1.10", "93.184.216.34", 50000, 443, smac=mac))
        self.ingest(rec("0.0.0.0", "255.255.255.255", 68, 67, proto="DHCP", tr="udp", smac=mac, dhcp_name="laptop"))
        self.assertNotIn("0.0.0.0", self.st.hosts)
        self.assertEqual(self.st.hosts["192.168.1.10"].pkts, 2)
        # a brand-new device: nothing is drawn for its DHCP request, but its name is kept for its address
        new = "02:00:00:00:00:99"
        self.ingest(rec("0.0.0.0", "255.255.255.255", 68, 67, proto="DHCP", tr="udp", smac=new, dhcp_name="kitchen-tv"))
        self.assertNotIn("0.0.0.0", self.st.hosts)
        self.ingest(rec("192.168.1.77", "192.168.1.1", 5353, 53, proto="DNS", tr="udp", smac=new))
        self.assertEqual(self.st.hosts["192.168.1.77"].hostname, "kitchen-tv")
        self.ingest(rec("::", "ff02::1:ff00:1", proto="ICMPv6", tr="icmp", smac="02:00:00:00:00:aa"))
        self.assertNotIn("::", self.st.hosts)

    def test_outbound_and_kinds(self):
        ev, meta, stats = self.ingest(rec("192.168.1.10", "93.184.216.34", 50000, 443, proto="TLSv1.3", n=3, length=900))
        _s, _d, cat, n, nbytes, tr, enc, _err, direction, cast = ev[0]
        self.assertEqual((cat, n, nbytes, tr, enc, direction, cast), ("tls", 3, 900, "tcp", "enc", "out", "u"))
        kinds = {m["ip"]: m["kind"] for m in meta}
        self.assertEqual(kinds, {"192.168.1.10": "self", "93.184.216.34": "remote"})
        self.assertEqual(stats["pkts"], 3)

    def test_watch_inbound_scan_and_service(self):
        ev, meta, _ = self.ingest(rec("45.33.32.7", "203.0.113.10", 40000, 22, syn=True, ack=False))
        self.assertEqual(ev[0][8], "scan")
        owned = next(m for m in meta if m["ip"] == "203.0.113.10")
        self.assertEqual((owned["kind"], owned["label"]), ("owned", "web-vm"))
        ev, _, _ = self.ingest(rec("45.33.32.8", "203.0.113.10", 40001, 443, syn=True, ack=True))
        self.assertEqual(ev[0][8], "in")
        report = self.st.hits_report(3600, "service", "in")
        keys = {r["key"] for r in report["rows"]}
        self.assertIn("203.0.113.10:22/tcp", keys)
        self.assertIn("203.0.113.10:443/tcp", keys)

    def test_exclusions(self):
        self.ingest(rec("192.168.1.1", "192.168.1.10", 40000, 2055, proto="UDP", tr="udp"),     # flow feed
                    rec("192.168.1.20", "192.168.1.10", 50000, 8765))                            # our own UI
        ev, _, stats = self.st.flush()
        self.assertEqual((ev, stats["excluded"]), ([], 2))
        ev, _, _ = self.ingest(rec("192.168.1.20", "192.168.1.30", 50000, 8765))  # UI port between others: kept
        self.assertEqual(len(ev), 1)

    def test_lan_broadcast_transit(self):
        ev, _, _ = self.ingest(rec("192.168.1.20", "192.168.1.255", 137, 137, proto="NBNS", tr="udp"))
        self.assertEqual((ev[0][8], ev[0][9]), ("lan", "b"))
        ev, _, _ = self.ingest(rec("1.2.3.4", "5.6.7.8", 1000, 80))
        self.assertEqual(ev[0][8], "transit")

    def test_names_detail_and_snapshot(self):
        self.ingest(rec("192.168.1.10", "93.184.216.34", 50000, 443, sni="example.com"),
                    rec("192.168.1.20", "192.168.1.255", 68, 67, proto="DHCP", tr="udp", dhcp_name="printer",
                        smac="02:00:00:00:00:20"),
                    rec("192.168.1.1", "192.168.1.10", 53, 5000, proto="DNS", tr="udp", qname="cdn.example.net",
                        answers=["93.184.216.40"]))
        self.ingest(rec("192.168.1.10", "93.184.216.40", 50001, 443))
        snap = self.st.snapshot()
        by = {h["ip"]: h for h in snap["hosts"]}
        self.assertIn("example.com", by["93.184.216.34"]["names"])
        self.assertIn("cdn.example.net", by["93.184.216.40"]["names"])
        self.assertEqual(by["192.168.1.20"]["hostname"], "printer")
        self.assertEqual(by["192.168.1.20"]["mac"], "02:00:00:00:00:20")
        self.assertEqual(by["192.168.1.1"]["kind"], "gateway")
        self.assertIsNotNone(self.st.host_detail("93.184.216.34"))
        self.assertIsNone(self.st.host_detail("9.9.9.9"))
        self.assertIsNotNone(self.st.flow_detail("93.184.216.34", "192.168.1.10"))
        self.assertIsNone(self.st.flow_detail("1.1.1.1", "2.2.2.2"))

    def test_hostname_priority_and_topology(self):
        self.ingest(rec("192.168.1.30", "192.168.1.10", 5000, 22, smac="02:00:00:00:00:30"))
        self.st.set_hostname("192.168.1.30", "from-dhcp", 2)
        self.st.set_hostname("192.168.1.30", "from-rdns", 1)          # weaker: ignored
        self.assertEqual(self.st.host_meta(["192.168.1.30"])["192.168.1.30"]["hostname"], "from-dhcp")
        self.st.apply_topology({"names": {"02:00:00:00:00:30": "nas"}, "ip_mac": {}, "switches": [], "attach": {}})
        self.assertEqual(self.st.host_meta(["192.168.1.30"])["192.168.1.30"]["hostname"], "nas")

    def test_hits_groups_persist_and_metrics(self):
        self.ingest(rec("192.168.1.10", "93.184.216.34", 50000, 443, n=2, length=500),
                    rec("45.33.32.7", "203.0.113.10", 40000, 22, syn=True, ack=False))
        for g in state.State.HIT_GROUPS:
            with self.subTest(group=g):
                rep = self.st.hits_report(3600, g)
                self.assertGreater(rep["total_rows"], 0)
        self.assertEqual(self.st.hits_report(3600, "host", "scan")["rows"][0]["key"], "45.33.32.7")
        info = {"source": "test"}
        m = self.st.metrics(info)
        self.assertIn("pewpew_packets_total", m)
        self.assertIn("pewpew_inbound_packets_total", m)
        self.st.prune(max_age=-1)
        self.assertNotIn("93.184.216.34", {h["ip"] for h in self.st.snapshot()["hosts"]})


if __name__ == "__main__":
    unittest.main()


class BroadcastTickTest(unittest.TestCase):
    def test_failing_housekeeping_does_not_escape(self):
        import queue
        import sys
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        st = state.State(Geo(None, None), Store(os.path.join(tmp.name, "b.sqlite")), {"192.168.1.10"}, None,
                          {"udp": set(), "tcp_self": set()})
        st.ingest(rec("192.168.1.10", "198.51.100.1", 50000, 443))
        q = queue.Queue()
        st.clients.append(q)
        with (mock.patch.object(st, "persist", side_effect=OSError("disk full")),
              mock.patch.object(st.store, "prune", side_effect=OSError("database is locked")),
              mock.patch.object(sys, "stderr")):
            state.broadcast_tick(st, 6000, 86400)   # n is a multiple of both 100 and 6000
        self.assertIn("198.51.100.1", q.get_nowait())   # the batch went out before housekeeping ran


class LoadHintsTest(unittest.TestCase):
    def test_wrong_shape_file_is_a_clean_error_not_a_traceback(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = os.path.join(tmp.name, "h.json")
        with open(path, "w") as fh:
            fh.write('{"asn": [1, 2]}')
        with self.assertRaises(SystemExit) as cm:
            cli.load_hints([path])
        self.assertIn("--hints", str(cm.exception))
        self.assertIsNotNone(cli.load_hints([]))


class CaptureGlueTest(unittest.TestCase):
    def test_bpf_and_tshark_cmd(self):
        from types import SimpleNamespace
        from unittest import mock
        a = SimpleNamespace(filter="not port 22", no_exclude=False, exclude_udp={2055, 4739}, pcap=None)
        self.assertEqual(capture.build_bpf(a), "(not port 22) and not (udp port 2055 or udp port 4739)")
        self.assertEqual(capture.build_bpf(SimpleNamespace(filter="", no_exclude=True, exclude_udp={1})), "")
        with mock.patch.object(capture, "find_tool", return_value="/usr/bin/tshark"):
            cmd = capture.tshark_cmd(a, "en0")
            self.assertEqual(cmd[0], "/usr/bin/tshark")
            self.assertIn("-f", cmd)
            self.assertEqual(cmd[cmd.index("-i") + 1], "en0")
            self.assertEqual(cmd[cmd.index("-M") + 1], str(capture.TSHARK_RESET))  # bounded memory on live capture
            a.pcap = "x.pcapng"
            self.assertEqual(capture.tshark_cmd(a)[-2:], ["-r", "x.pcapng"])
            self.assertNotIn("-M", capture.tshark_cmd(a))
        with mock.patch.object(capture, "find_tool", return_value=None), self.assertRaises(SystemExit):
            capture.tshark_cmd(a)

    def test_pump_paces_replay(self):
        from types import SimpleNamespace
        vals = dict.fromkeys(classify.FIELDS, "")
        vals.update({"frame.time_epoch": "1700000000", "frame.len": "60", "ip.src": "10.0.0.1", "ip.dst": "10.0.0.2",
                     "udp.srcport": "1", "udp.dstport": "2"})
        line = "\t".join(vals[f] for f in classify.FIELDS) + "\n"
        got = []
        capture.pump(SimpleNamespace(ingest=got.append), SimpleNamespace(stdout=[line, "junk\n", line]), pace=100)
        self.assertEqual(len(got), 2)
        self.assertGreater(got[0]["ts"], 1700000000 + 1e6)   # replayed packets are re-stamped to now


    def test_pump_survives_a_record_that_cannot_be_ingested(self):
        import sys
        from types import SimpleNamespace
        from unittest import mock
        vals = dict.fromkeys(classify.FIELDS, "")
        vals.update({"frame.time_epoch": "1700000000", "frame.len": "60", "ip.src": "10.0.0.1", "ip.dst": "10.0.0.2",
                     "udp.srcport": "1", "udp.dstport": "2"})
        line = "\t".join(vals[f] for f in classify.FIELDS) + "\n"
        got = []

        def ingest(r):
            got.append(r)
            if len(got) == 1:
                raise KeyError("smac")   # some record shape nobody planned for
        with mock.patch.object(sys, "stderr"):
            capture.pump(SimpleNamespace(ingest=ingest), SimpleNamespace(stdout=[line, line]))
        self.assertEqual(len(got), 2)   # the second one still arrived: the capture thread lived


class GeoHintStateTest(unittest.TestCase):
    def test_regeo_ip_takes_only_an_ipinfo_placement(self):
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        geo = mock.Mock()
        geo.lookup.return_value = {"cc": "US", "country": "United States"}
        st = state.State(geo, Store(os.path.join(tmp.name, "r.sqlite")), {"192.168.1.10"}, None,
                          {"udp": set(), "tcp_self": set()})
        st.ingest(rec("192.168.1.10", "93.184.216.34", 50000, 443))
        geo.lookup.return_value = {"lat": 50.0, "lon": 8.0, "radius": 25, "city": "Springfield", "loc_src": "ipinfo"}
        st.regeo_ip("93.184.216.34")
        self.assertEqual(st.hosts["93.184.216.34"].geo["city"], "Springfield")
        self.assertIn("93.184.216.34", st.dirty_meta)
        geo.lookup.return_value = {"lat": 1.0, "lon": 2.0, "radius": 5, "city": "Elsewhere"}   # not IPinfo: left alone
        st.regeo_ip("93.184.216.34")
        self.assertEqual(st.hosts["93.184.216.34"].geo["city"], "Springfield")
        st.regeo_ip("203.0.113.9")   # an unknown host is no error

    def test_a_late_ipinfo_answer_replaces_the_whole_old_record(self):
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        geo = mock.Mock()
        geo.lookup.return_value = {"lat": 43.65, "lon": -79.62, "radius": 100, "city": "Exampleton", "cc": "CA", "geo_fix": "GeoLite2"}
        st = state.State(geo, Store(os.path.join(tmp.name, "l.sqlite")), {"192.168.1.10"}, None,
                          {"udp": set(), "tcp_self": set()})
        st.ingest(rec("192.168.1.10", "93.184.216.34", 50000, 443))
        self.assertEqual(st.hosts["93.184.216.34"].geo["city"], "Exampleton")
        geo.lookup.return_value = {"lat": 43.65, "lon": -79.38, "radius": 25, "radius_assumed": True, "city": "Toronto", "cc": "CA",
                                   "geo_fix": "IPinfo (live, today)", "loc_src": "ipinfo"}
        st.regeo_ip("93.184.216.34")
        g = st.hosts["93.184.216.34"].geo
        self.assertEqual((g["city"], g["radius"], g["geo_fix"]), ("Toronto", 25, "IPinfo (live, today)"))   # nothing of Exampleton left
        geo.forget.assert_called_with("93.184.216.34")

    def test_ptr_name_moves_coarse_host(self):
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        geo = mock.Mock()
        geo.lookup.return_value = {"lat": 37.751, "lon": -97.822, "radius": 1000, "cc": "US", "country": "United States"}
        st = state.State(geo, Store(os.path.join(tmp.name, "g.sqlite")), {"192.168.1.10"}, None,
                          {"udp": set(), "tcp_self": set()})
        st.ingest(rec("192.168.1.10", "52.84.150.11", 50000, 443))
        with mock.patch("socket.gethostbyaddr", return_value=("server-52-84-150-11.yto50.r.cloudfront.net", [], [])):
            st._ptr("52.84.150.11")
        g = st.host_meta(["52.84.150.11"])["52.84.150.11"]["geo"]
        self.assertEqual((g["city"], g["loc_src"]), ("Toronto", "hostname"))
        self.assertEqual(geo.lookup.return_value["radius"], 1000)   # the shared GeoIP cache entry is untouched

    def test_he_router_lands_in_toronto_not_florida(self):
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        geo = mock.Mock()
        geo.lookup.return_value = {"lat": 26.139, "lon": -80.121, "radius": 5, "cc": "US", "city": "Fort Lauderdale"}
        st = state.State(geo, Store(os.path.join(tmp.name, "he.sqlite")), {"192.168.1.10"}, None,
                          {"udp": set(), "tcp_self": set()})
        st.ingest(rec("192.168.1.10", "216.66.24.130", 50000, 443))
        with mock.patch("socket.gethostbyaddr", return_value=("hundredgige0-0-0-7.core3.tor2.he.net", [], [])):
            st._ptr("216.66.24.130")
        self.assertEqual(st.host_meta(["216.66.24.130"])["216.66.24.130"]["geo"]["city"], "Toronto")

    def test_strong_ptr_name_beats_precise_wrong_geoip(self):
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        geo = mock.Mock()
        geo.lookup.return_value = {"lat": 26.139, "lon": -80.121, "radius": 5, "cc": "US", "city": "Fort Lauderdale"}
        st = state.State(geo, Store(os.path.join(tmp.name, "g2.sqlite")), {"192.168.1.10"}, None,
                          {"udp": set(), "tcp_self": set()})
        st.ingest(rec("192.168.1.10", "52.84.150.12", 50000, 443))
        with mock.patch("socket.gethostbyaddr", return_value=("core3.yto2.example.net", [], [])):
            st._ptr("52.84.150.12")
        self.assertEqual(st.host_meta(["52.84.150.12"])["52.84.150.12"]["geo"]["city"], "Toronto")


class PlaceEvidenceTest(unittest.TestCase):
    """The stored host record goes to pewpath.place as evidence: the server keeps no placement rule of its own."""
    LAUDERDALE = {"lat": 26.139, "lon": -80.121, "radius": 5, "cc": "US", "city": "Fort Lauderdale"}

    def state(self, lookup):
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        geo = mock.Mock()
        geo.lookup.return_value = lookup
        return state.State(geo, Store(os.path.join(tmp.name, "p.sqlite")), {"192.168.1.10"}, None, {"udp": set(), "tcp_self": set()})

    def named(self, name, lookup):
        from unittest import mock
        st = self.state(lookup)
        st.ingest(rec("192.168.1.10", "216.66.24.130", 50000, 443))
        with mock.patch("socket.gethostbyaddr", return_value=(name, [], [])):
            st._ptr("216.66.24.130")
        return st.host_meta(["216.66.24.130"])["216.66.24.130"]["geo"]

    def test_a_name_placed_record_keeps_the_name_and_the_answer_it_replaced(self):
        g = self.named("hundredgige0-0-0-7.core3.tor2.he.net", self.LAUDERDALE)
        self.assertEqual((g["city"], g["loc_src"], g["loc_name"]), ("Toronto", "hostname", "hundredgige0-0-0-7.core3.tor2.he.net"))
        self.assertEqual(g["loc_raw"]["city"], "Fort Lauderdale")
        self.assertTrue(g["loc_how"].startswith("hint"))
        ev = api_places.place_evidence(g, 6939)
        self.assertEqual((ev["name"], ev["geo"]["city"], ev["asn"]), (g["loc_name"], "Fort Lauderdale", 6939))
        self.assertNotIn("loc_src", ev["geo"])

    def test_a_ping_can_rule_out_what_the_name_said(self):
        import pewpath
        g = self.named("ae1.syd1.example.net", {"lat": 37.75, "lon": -97.82, "radius": 1000, "cc": "US"})
        self.assertEqual(g["city"], "Sydney")
        ev = api_places.place_evidence(g, 64500)
        self.assertEqual(pewpath.place(ev)["value"]["city"], "Sydney")
        v = pewpath.place(dict(ev, rtt=5, home=[-79.38, 43.65]))["value"]
        self.assertEqual((v["at"], v["ping_bad"]), (None, True))

    def test_a_reverse_dns_name_from_a_panel_lookup_places_the_host_too(self):
        st = self.state(self.LAUDERDALE)
        st.ingest(rec("192.168.1.10", "216.66.24.130", 50000, 443))
        st.set_names("216.66.24.130", (), {"asn": 6939, "name": "HURRICANE"}, ptr="hundredgige0-0-0-7.core3.tor2.he.net")
        h = st.hosts["216.66.24.130"]
        self.assertEqual((h.geo["city"], h.geo["loc_src"]), ("Toronto", "hostname"))
        self.assertIn("hundredgige0-0-0-7.core3.tor2.he.net", h.names)

    def test_a_name_in_the_next_city_beats_geoip_as_it_does_for_a_router(self):
        # Montreal by GeoIP, Toronto by name: about 500 km apart, which the old host rule let stand
        g = self.named("core3.yto2.example.net", {"lat": 45.50, "lon": -73.57, "radius": 5, "cc": "CA", "city": "Montreal"})
        self.assertEqual(g["city"], "Toronto")

    def test_an_edge_mark_from_an_older_version_is_not_evidence(self):
        ev = api_places.place_evidence({"lat": 37.75, "lon": -97.82, "radius": 1000, "cc": "US", "edge": True, "loc_src": "edge"}, 20940)
        self.assertEqual(ev["geo"], {"lat": 37.75, "lon": -97.82, "radius": 1000, "cc": "US"})
        self.assertEqual(api_places.place_evidence(None, None), {"geo": {}, "asn": None, "name": None})

    def test_the_geo_worker_no_longer_marks_an_edge_network(self):
        st = self.state({"lat": 37.751, "lon": -97.822, "radius": 1000, "cc": "US"})
        st.ingest(rec("192.168.1.10", "23.32.10.7", 50000, 443))
        asked = []

        class Lk:
            def asn_for(self, ips):
                return {ip: {"asn": 20940, "name": "AKAMAI"} for ip in ips}

            def registry_place(self, ip, cc):
                asked.append(ip)

        st.lookups = Lk()
        st.geo_queue.put("23.32.10.7")
        st._geo_round(set(), collections.deque())
        g = st.hosts["23.32.10.7"].geo
        self.assertEqual(g["cc"], "US")
        self.assertNotIn("edge", g)
        self.assertNotIn("loc_src", g)
        self.assertEqual(asked, [])   # and its registrant's address is not asked for either


class GeoWorkerTest(unittest.TestCase):
    def test_worker_survives_a_lookup_that_raises(self):
        import threading
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        geo = mock.Mock()
        geo.lookup.return_value = {"lat": 37.751, "lon": -97.822, "radius": 1000, "cc": "US", "country": "United States"}
        st = state.State(geo, Store(os.path.join(tmp.name, "w.sqlite")), {"192.168.1.10"}, None,
                          {"udp": set(), "tcp_self": set()})
        for ip in ("198.51.100.1", "198.51.100.2"):
            st.ingest(rec("192.168.1.10", ip, 50000, 443))
        calls, second = [], threading.Event()

        class Lk:
            def asn_for(self, ips):
                return {}

            def registry_place(self, ip, cc):
                calls.append(ip)
                if len(calls) == 1:
                    raise AttributeError("RDAP entity was not an object")   # malformed upstream reply
                second.set()

        st.lookups = Lk()
        for ip in ("198.51.100.1", "198.51.100.2"):
            st.geo_queue.put(ip)
        threading.Thread(target=st.geo_worker, daemon=True).start()
        self.assertTrue(second.wait(10), "geo worker died after one bad lookup")
