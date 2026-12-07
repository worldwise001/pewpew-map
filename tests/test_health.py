import collections
import os
import tempfile
import unittest

from pewpew import health, server
from pewpew.geo import Geo
from pewpew.store import Store

BASE = {"smac": "", "vendor": "", "sni": "", "dhcp_name": "", "answers": (), "qname": "", "dmac": "", "ipproto": 0,
        "sport": 50000, "dport": 443, "tr": "tcp", "proto": "TCP", "info": "", "len": 100}


def pkt(**kw):
    return server.classify({**BASE, **kw})


class ClassifyTest(unittest.TestCase):
    def kind(self, **kw):
        r = pkt(**kw)
        return r["err"], r["errk"]

    def test_the_marks_each_class_is_built_from(self):
        self.assertEqual(self.kind(rst=True), (2, "TCP reset"))
        self.assertEqual(self.kind(icmp_type=3, proto="ICMP", tr=None, ipproto=1), (2, "ICMP unreachable"))
        self.assertEqual(self.kind(icmp_type=1, icmp6=True, proto="ICMPv6", tr=None), (2, "ICMP unreachable"))
        self.assertEqual(self.kind(icmp_type=11, proto="ICMP", tr=None, ipproto=1), (1, "TTL exceeded"))
        self.assertEqual(self.kind(rcode=3, proto="DNS", tr="udp"), (2, "DNS NXDOMAIN"))
        self.assertEqual(self.kind(info="[Malformed Packet]"), (2, "malformed"))
        self.assertEqual(self.kind(info="[TCP Retransmission] 1 > 2"), (1, "TCP Retransmission"))
        self.assertEqual(self.kind(info="[TCP Dup ACK 12#1] 1 > 2"), (1, "TCP Dup ACK"))
        self.assertEqual(self.kind(proto="TLSv1.3", info="Alert (Level: Fatal, Description: Handshake Failure)"), (2, "TLS fatal alert"))
        self.assertEqual(self.kind(proto="TLSv1.2", info="Alert (Level: Warning, Description: Unrecognized Name)"), (1, "TLS warning alert"))
        self.assertEqual(self.kind(proto="TLSv1.2", info="Alert (Level: Warning, Description: Close Notify) close_notify"), (0, ""))
        self.assertEqual(self.kind(proto="IPv4", info="Fragmented IP protocol (proto=UDP 17, off=0, ID=1)"), (1, "IP fragment"))
        self.assertEqual(self.kind(info="ordinary data"), (0, ""))

    def test_every_kind_classify_writes_has_a_class_of_its_own(self):
        kinds = [(2, k) for k in ("TCP reset", "ICMP unreachable", "ICMP parameter problem", "DNS SERVFAIL", "DNS NXDOMAIN",
                                  "DNS REFUSED", "DNS rcode 4", "malformed", "TLS fatal alert")]
        kinds += [(1, w.strip("[]")) for w in server.WARN_INFO] + [(1, k) for k in ("TTL exceeded", "IP fragment", "TLS warning alert")]
        for err, k in kinds:
            cid = health.class_of(k, err)
            self.assertNotIn(cid, ("other_error", "other_warning"), k)
            self.assertEqual(health.level_of(cid), health.ERROR if err == 2 else health.WARNING, k)
        self.assertEqual(health.class_of("something new", 2), "other_error")
        self.assertEqual(health.class_of("something new", 1), "other_warning")


class FeedTest(unittest.TestCase):
    def test_a_feed_that_cannot_see_a_class_says_so(self):
        by = {c["id"]: c for c in health.classes_for("tshark")}
        self.assertTrue(by["tcp_reset"]["measurable"] and by["retransmission"]["measurable"])
        self.assertFalse(by["bad_checksum"]["measurable"] or by["slow_handshake"]["measurable"])   # no feed has these
        flow = [c["id"] for c in health.classes_for("flow") if c["measurable"]]
        self.assertEqual(flow, ["tcp_reset"])                       # flow records: resets only
        self.assertEqual([c for c in health.classes_for("unknown-feed") if c["measurable"]], [])
        self.assertTrue(health.payload(health.Health(feed="flow"), [])["feed_note"])


class Clock:
    t = 6000.0

    def __call__(self):
        return self.t


class TrackerTest(unittest.TestCase):
    def test_windows_slide_and_totals_stay(self):
        c = Clock()
        h = health.Health(clock=c)
        h.note(100, 0, "")
        h.note(2, 2, "TCP reset")
        h.note(3, 1, "TCP Retransmission")
        c.t += 6 * 60                                   # six minutes on: out of the 5 minute window, in the hour
        h.note(10, 2, "DNS NXDOMAIN")
        w = h.report()["windows"]
        self.assertEqual((w["5m"]["total"], w["5m"]["errors"], w["5m"]["warnings"]), (10, 10, 0))
        self.assertEqual((w["1h"]["total"], w["1h"]["errors"], w["1h"]["warnings"]), (115, 12, 3))
        self.assertEqual(w["1h"]["classes"], {"tcp_reset": 2, "retransmission": 3, "dns_error": 10})
        c.t += 2 * 3600
        w = h.report()["windows"]
        self.assertEqual((w["1h"]["total"], w["all"]["total"], w["all"]["errors"]), (0, 115, 12))

    def test_the_series_is_an_hour_of_minutes_with_zeros(self):
        c = Clock()
        h = health.Health(clock=c)
        h.note(5, 2, "TCP reset")
        c.t += 3 * 60
        h.note(7, 1, "TTL exceeded")
        s = h.report()["series"]
        self.assertEqual(len(s), 60)
        self.assertEqual(s[-1][1:], [7, 0, 7])
        self.assertEqual(s[-4][1:], [5, 5, 0])
        self.assertEqual(s[-2][1:], [0, 0, 0])

    def test_memory_is_bounded(self):
        c = Clock()
        h = health.Health(clock=c)
        for _ in range(500):
            h.note(1, 1, "TCP Retransmission")
            c.t += 60
        self.assertEqual(len(h.buckets), health.MINUTES)

    def test_top_hosts_are_ranked_by_errors_and_leave_out_clean_ones(self):
        hosts = [("a", 1000, collections.Counter({"TCP reset": 5, "TCP Retransmission": 50})),
                 ("b", 10, collections.Counter({"TCP reset": 9})),
                 ("c", 99, collections.Counter({"TCP Retransmission": 99})),    # only warnings: not an error host
                 ("d", 5, collections.Counter())]
        top = health.top_hosts(hosts, limit=5)
        self.assertEqual([(r["ip"], r["errors"], r["warnings"], r["packets"]) for r in top], [("b", 9, 0, 10), ("a", 5, 50, 1000)])
        self.assertEqual(len(health.top_hosts(hosts, limit=1)), 1)


class StateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.st = server.State(Geo(None, None), Store(os.path.join(self.tmp.name, "h.sqlite")), {"192.168.1.10"}, "192.168.1.1",
                               {"udp": set(), "tcp_self": set()})

    def rec(self, src, dst, **kw):
        return {**BASE, "ts": 1e9, "src": src, "dst": dst, **kw}

    def test_only_this_machines_packets_are_counted_and_once_each(self):
        self.st.ingest(self.rec("192.168.1.10", "93.184.216.34"))
        self.st.ingest(self.rec("93.184.216.34", "192.168.1.10", rst=True))
        self.st.ingest(self.rec("192.168.1.10", "192.168.1.10", info="[TCP Retransmission]"))      # both ends this machine
        self.st.ingest(self.rec("93.184.216.34", "93.184.216.35", rst=True))                       # not this machine's
        a = self.st.health.report()["windows"]["all"]
        self.assertEqual((a["total"], a["errors"], a["warnings"]), (3, 1, 1))

    def test_per_host_errors_feed_the_top_list(self):
        self.st.ingest(self.rec("192.168.1.10", "93.184.216.34"))
        for _ in range(3):
            self.st.ingest(self.rec("93.184.216.34", "192.168.1.10", rst=True))
        rows = [(ip, h.pkts, h.errs) for ip, h in self.st.hosts.items() if h.kind == "remote" and h.errs]
        top = health.payload(self.st.health, rows)["top"]
        self.assertEqual([(r["ip"], r["errors"]) for r in top], [("93.184.216.34", 3)])


if __name__ == "__main__":
    unittest.main()
