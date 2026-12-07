import collections
import os
import tempfile
import unittest

from pewpew import state
from pewpew.geoip.geo import Geo
from pewpew.packets import classify, health
from pewpew.store import Store

BASE = {"smac": "", "vendor": "", "sni": "", "dhcp_name": "", "answers": (), "qname": "", "dmac": "", "ipproto": 0,
        "sport": 50000, "dport": 443, "tr": "tcp", "proto": "TCP", "info": "", "len": 100}


def pkt(**kw):
    return classify.classify({**BASE, **kw})


class ClassifyTest(unittest.TestCase):
    def kind(self, **kw):
        r = pkt(**kw)
        return r["err"], r["errk"]

    def test_the_marks_each_class_is_built_from(self):
        self.assertEqual(self.kind(rst=True), (2, "TCP reset"))
        self.assertEqual(self.kind(icmp_type=3, proto="ICMP", tr=None, ipproto=1), (2, "ICMP unreachable"))
        self.assertEqual(self.kind(icmp_type=1, icmp6=True, proto="ICMPv6", tr=None), (2, "ICMP unreachable"))
        self.assertEqual(self.kind(icmp_type=11, proto="ICMP", tr=None, ipproto=1), (1, "TTL exceeded"))
        self.assertEqual(self.kind(rcode=3, proto="DNS", tr="udp"), (1, "DNS NXDOMAIN"))      # normal: a warning at most
        self.assertEqual(self.kind(rcode=2, proto="DNS", tr="udp"), (2, "DNS SERVFAIL"))
        self.assertEqual(self.kind(rcode=5, proto="DNS", tr="udp"), (2, "DNS REFUSED"))
        self.assertEqual(self.kind(info="[Malformed Packet]"), (2, "malformed"))
        self.assertEqual(self.kind(info="[TCP Retransmission] 1 > 2"), (1, "TCP Retransmission"))
        self.assertEqual(self.kind(info="[TCP ZeroWindow] 1 > 2"), (1, "TCP ZeroWindow"))
        # capture artifacts and flow control are notes, not warnings
        for info, note in (("[TCP Dup ACK 12#1] 1 > 2", "TCP Dup ACK"), ("[TCP Out-Of-Order] 1 > 2", "TCP Out-Of-Order"),
                           ("[TCP Previous segment not captured] 1 > 2", "TCP Previous segment not captured"),
                           ("[TCP Window Full] 1 > 2", "TCP Window Full")):
            r = pkt(info=info)
            self.assertEqual((r["err"], r["errk"], r["note"]), (0, "", note), info)
        self.assertEqual(self.kind(proto="TLSv1.3", info="Alert (Level: Fatal, Description: Handshake Failure)"), (2, "TLS fatal alert"))
        self.assertEqual(self.kind(proto="TLSv1.2", info="Alert (Level: Warning, Description: Unrecognized Name)"), (1, "TLS warning alert"))
        self.assertEqual(self.kind(proto="TLSv1.2", info="Alert (Level: Warning, Description: Close Notify) close_notify"), (0, ""))
        self.assertEqual(self.kind(proto="IPv4", info="Fragmented IP protocol (proto=UDP 17, off=0, ID=1)"), (1, "IP fragment"))
        self.assertEqual(self.kind(info="ordinary data"), (0, ""))

    def test_every_kind_classify_writes_has_a_class_of_its_own(self):
        kinds = [(2, k) for k in ("TCP reset", "TCP refused", "ICMP unreachable", "ICMP parameter problem", "DNS SERVFAIL",
                                  "DNS REFUSED", "DNS rcode 4", "malformed", "TLS fatal alert")]
        kinds += [(1, w.strip("[]")) for w in classify.WARN_INFO]
        kinds += [(1, k) for k in ("TTL exceeded", "IP fragment", "TLS warning alert", "DNS NXDOMAIN")]
        for err, k in kinds:
            cid = health.class_of(k, err)
            self.assertNotIn(cid, ("other_error", "other_warning"), k)
            self.assertEqual(health.level_of(cid), health.ERROR if err == 2 else health.WARNING, k)
        for w in classify.NOTE_INFO:   # the notes name classes of their own, at the info level
            self.assertEqual(health.level_of(health._kind_class(w.strip("[]"))), health.INFO, w)
        self.assertEqual(health.level_of(health._kind_class("TCP reset (benign)")), health.INFO)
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
        h.note(10, 2, "DNS SERVFAIL")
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


class ConnsTest(unittest.TestCase):
    def pk(self, t, c2s=True, **kw):
        a, b = ("10.0.0.2", 50000), ("93.184.216.34", 443)
        (s, sp), (d, dp) = (a, b) if c2s else (b, a)
        return {"ts": t, "src": s, "dst": d, "sport": sp, "dport": dp, **kw}

    def test_a_reset_that_ends_a_connection_still_carrying_data_is_an_error(self):
        c = health.Conns()
        c.see(self.pk(0, syn=True))
        c.see(self.pk(1, False, syn=True, ack=True))
        c.see(self.pk(5, tlen=300))
        self.assertEqual(c.see(self.pk(9, False, rst=True)), "killed")

    def test_a_reset_that_answers_a_syn_is_a_refusal(self):
        c = health.Conns()
        c.see(self.pk(0, syn=True))
        self.assertEqual(c.see(self.pk(0.1, False, rst=True)), "refused")

    def test_resets_after_a_fin_on_idle_or_unknown_connections_are_routine(self):
        c = health.Conns()
        c.see(self.pk(0, tlen=100))
        c.see(self.pk(2, False, fin=True))
        self.assertEqual(c.see(self.pk(3, rst=True)), "benign")                  # after the teardown began
        c.see(self.pk(100, tlen=100))
        self.assertEqual(c.see(self.pk(100 + health.Conns.ACTIVE_S + 1, False, rst=True)), "benign")   # gone quiet
        self.assertEqual(c.see(self.pk(500, rst=True)), "benign")                 # first seen mid-stream
        c.see(self.pk(600, syn=True))
        c.see(self.pk(601, False, syn=True, ack=True))
        self.assertEqual(c.see(self.pk(602, False, rst=True)), "benign")          # dropped right after the handshake, no data
        self.assertIsNone(c.see(self.pk(700, tlen=1)))                            # an ordinary packet has no verdict

    def test_memory_is_bounded(self):
        c = health.Conns(cap=100)
        for i in range(1000):
            c.see({"ts": i, "src": "a", "dst": "b", "sport": i + 1, "dport": 443, "tlen": 1})
        self.assertEqual(len(c.conns), 100)


class FlowShareTest(unittest.TestCase):
    def test_flows_are_counted_once_and_bad_when_they_first_have_an_error(self):
        h = health.Health(clock=Clock())
        for _ in range(100):
            h.note(1, 0, "", flow=1)                      # one chatty clean connection
        for _ in range(3):
            h.note(1, 1, "TCP Retransmission", flow=2)    # one connection with many errors
        h.note(1, 0, "", flow=3)
        h.note(1, 2, "TCP reset", flow=3)                 # a clean one that later errors: counted bad once
        h.note(1, 2, "TCP reset", flow=3)
        h.note(1, 0, "", flow=None)                       # no connection: packets only
        w = h.report()["windows"]
        self.assertEqual((w["all"]["flows"], w["all"]["flows_bad"]), (3, 2))
        self.assertEqual((w["1h"]["flows"], w["1h"]["flows_bad"]), (3, 2))
        self.assertEqual(w["all"]["total"], 107)

    def test_the_connection_memory_is_bounded(self):
        h = health.Health(clock=Clock())
        for i in range(health.FLOWS_MAX + 500):
            h.note(1, 0, "", flow=i)
        self.assertEqual(len(h.flows), health.FLOWS_MAX)

    def test_notes_are_counted_in_their_class_and_not_as_errors_or_warnings(self):
        h = health.Health(clock=Clock())
        h.note(4, 0, "", "TCP Dup ACK")
        h.note(2, 0, "", "TCP reset (benign)")
        h.note(1, 0, "", "no such kind")
        h.note(100, 0, "")
        w = h.report()["windows"]["all"]
        self.assertEqual((w["errors"], w["warnings"], w["total"]), (0, 0, 107))
        self.assertEqual(w["classes"], {"capture_gap": 4, "reset_benign": 2})


class StateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.st = state.State(Geo(None, None), Store(os.path.join(self.tmp.name, "h.sqlite")), {"192.168.1.10"}, "192.168.1.1",
                               {"udp": set(), "tcp_self": set()})

    def rec(self, src, dst, **kw):
        return {**BASE, "ts": 1e9, "src": src, "dst": dst, **kw}

    def test_only_this_machines_packets_are_counted_and_once_each(self):
        self.st.ingest(self.rec("192.168.1.10", "93.184.216.34", tlen=500))
        self.st.ingest(self.rec("93.184.216.34", "192.168.1.10", sport=443, dport=50000, rst=True))   # kills a flow with data
        self.st.ingest(self.rec("192.168.1.10", "192.168.1.10", info="[TCP Retransmission]"))      # both ends this machine
        self.st.ingest(self.rec("93.184.216.34", "93.184.216.35", rst=True))                       # not this machine's
        a = self.st.health.report()["windows"]["all"]
        self.assertEqual((a["total"], a["errors"], a["warnings"]), (3, 1, 1))

    def test_resets_are_judged_by_their_connection(self):
        me, far = "192.168.1.10", "93.184.216.34"

        def rst(sport):
            self.st.ingest(self.rec(far, me, sport=443, dport=sport, rst=True))

        def got(sport, **kw):
            self.st.ingest(self.rec(me, far, sport=sport, dport=443, **kw))
        got(50001, tlen=900)
        rst(50001)                                          # data a moment ago: an error
        got(50002, syn=True)
        rst(50002)                                          # answered a SYN: refused
        got(50003, tlen=10)
        self.st.ingest(self.rec(far, me, sport=443, dport=50003, fin=True))
        rst(50003)                                          # after a FIN: routine
        rst(50004)                                          # a connection first seen mid-stream: routine
        a = self.st.health.report()["windows"]["all"]
        self.assertEqual((a["errors"], a["classes"]), (2, {"tcp_reset": 2, "reset_benign": 2}))
        self.assertEqual(self.st.hosts[far].errs, {"TCP reset": 1, "TCP refused": 1})   # the host counters agree

    def test_per_host_errors_feed_the_top_list(self):
        for i in range(3):   # three connections, each reset while carrying data
            self.st.ingest(self.rec("192.168.1.10", "93.184.216.34", sport=50000 + i, tlen=100))
            self.st.ingest(self.rec("93.184.216.34", "192.168.1.10", sport=443, dport=50000 + i, rst=True))
        rows = [(ip, h.pkts, h.errs) for ip, h in self.st.hosts.items() if h.kind == "remote" and h.errs]
        top = health.payload(self.st.health, rows)["top"]
        self.assertEqual([(r["ip"], r["errors"]) for r in top], [("93.184.216.34", 3)])


if __name__ == "__main__":
    unittest.main()
