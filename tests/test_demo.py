import collections
import ipaddress
import re
import unittest

from pewpew import state
from pewpew.geoip.geo import Geo
from pewpew.packets import classify, demo, demoworld, hopest, netaddr
from pewpew.store import Store

N = 40000


def records(seed=7, n=N, watch="192.0.2.99"):
    t, ts, out = demo.Traffic(seed, watch=watch), 1000.0, []
    for _ in range(n):
        d, r = t.next(ts)
        ts += d
        out.append(r)
    return out, ts - 1000.0


class TrafficTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.recs, cls.secs = records()

    def test_same_seed_same_packets_and_another_seed_differs(self):
        a, _ = records(7, 500)
        b, _ = records(7, 500)
        c, _ = records(8, 500)
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)

    def test_every_remote_address_is_documentation_only(self):
        for r in self.recs:
            for ip in (r["src"], r["dst"]):
                a = ipaddress.ip_address(ip)
                if a.is_multicast or a.is_private or a.is_link_local or ip == "255.255.255.255":
                    continue   # the LAN, and its broadcast addresses
                self.assertTrue(netaddr.in_doc(a), ip)

    def test_lan_is_private_with_generic_names(self):
        for ip, name, _ in demo.LAN:
            self.assertTrue(ipaddress.ip_address(ip).is_private)
            self.assertRegex(name, r"^demo-[a-z]+$")
        names = {r["qname"] for r in self.recs if r["qname"].endswith(".local")}
        self.assertTrue(names and all(re.fullmatch(r"demo-[a-z]+\.local", n) for n in names), names)

    def test_protocol_mix(self):
        c = collections.Counter(r["proto"] for r in self.recs)
        n = len(self.recs)
        self.assertGreater(c["TCP"] / n, 0.5)
        self.assertGreater((c["TLSv1.2"] + c["TLSv1.3"]) / n, 0.25)
        for p in ("QUIC", "DNS", "MDNS", "ARP", "SSHv2", "STUN", "NTP", "WireGuard", "ICMP"):
            self.assertGreater(c[p], 0, p)
        self.assertLess((c["QUIC"] + c["DNS"] + c["MDNS"] + c["ARP"]) / n, 0.08)

    def test_sizes_and_rate(self):
        ls = sorted(r["len"] for r in self.recs)
        n = len(ls)
        self.assertEqual(ls[int(n * 0.05)], 54)
        self.assertLessEqual(ls[int(n * 0.5)], 100)
        self.assertGreater(ls[int(n * 0.95)], 1200)
        self.assertLessEqual(max(ls), 1514)
        self.assertAlmostEqual(len(self.recs) / self.secs, demo.RATE, delta=6)

    def test_mostly_encrypted(self):
        enc = collections.Counter()
        for r in self.recs:
            r = dict(r)
            classify.classify(r)
            enc[r["enc"]] += r["len"]
        total = sum(enc.values())
        self.assertGreater(enc["enc"] / total, 0.9)
        self.assertLess(enc["plain"] / total, 0.05)

    def test_error_shares_are_small(self):
        tcp = [r for r in self.recs if r["tr"] == "tcp" and "[SYN]" not in r["info"]]
        retx = sum("Retransmission" in r["info"] for r in tcp) / len(tcp)
        self.assertTrue(0.005 < retx < 0.025, retx)
        dns = [r for r in self.recs if r["proto"] == "DNS" and r["sport"] == 53]
        bad = sum(r.get("rcode", 0) != 0 for r in dns) / len(dns)
        self.assertTrue(0.03 < bad < 0.2, bad)
        self.assertLess(sum(r["proto"] == "ICMP" and r.get("icmp_type") == 3 for r in self.recs) / len(self.recs), 0.002)

    def test_a_few_destinations_carry_most_bytes(self):
        by = collections.Counter()
        for r in self.recs:
            for ip in (r["src"], r["dst"]):
                if ip in demoworld.world().by_ip:
                    by[ip] += r["len"]
        s = sorted(by.values(), reverse=True)
        total = sum(s)
        self.assertGreater(sum(s[:5]) / total, 0.6)
        self.assertGreater(len(s), 40)   # and a long tail

    def test_inbound_ttls_give_the_hop_estimate(self):
        by = collections.defaultdict(list)
        for r in self.recs:
            if r.get("ttl") and r["dst"] == demo.ME:
                by[r["src"]].append(r["ttl"])
        w = demoworld.world()
        checked = 0
        for ip, ttls in by.items():
            est = hopest.estimate(ttls)
            if est is not None:
                checked += 1
                self.assertLessEqual(abs(est - w.dest_for(ip).hops), 2, ip)
        self.assertGreater(checked, 20)

    def test_scanners_aim_at_the_watched_address_only(self):
        scans = [r for r in self.recs if r.get("syn")]
        self.assertTrue(scans)
        self.assertTrue(all(r["dst"] == "192.0.2.99" and r["src"] in demo.SCANNERS for r in scans))
        self.assertFalse(any(r.get("syn") for r in records(7, 2000, watch=None)[0]))

    def test_scanner_addresses_never_collide_with_the_world(self):
        w = demoworld.world()
        self.assertFalse(set(demo.SCANNERS) & {ip for ip in w.by_ip})


class IngestTest(unittest.TestCase):
    def test_state_takes_the_traffic_and_places_nothing_at_home(self):
        st = state.State(Geo(None, None), Store(":memory:"), {demo.ME}, "192.168.1.1", {"udp": set(), "tcp_self": set()})
        netaddr.set_demo(True)
        try:
            for r in records(7, 3000)[0]:
                st.ingest(r)
        finally:
            netaddr.set_demo(False)
        kinds = collections.Counter(h.kind for h in st.hosts.values())
        self.assertGreater(kinds["remote"], 30)
        self.assertEqual(kinds["self"], 1)
        self.assertTrue(any(h.ttls for h in st.hosts.values()))


if __name__ == "__main__":
    unittest.main()
