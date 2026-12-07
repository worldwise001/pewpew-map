"""The Trace tool's probes side by side: how their hops are merged, which processes run, and that they all stop."""
import contextlib
import io
import os
import tempfile
import threading
import time
import unittest

from pewpew.geoip.geo import Geo
from pewpew.lookup.lookups import Lookups
from pewpew.store import Store
from pewpew.trace import multitrace

DST = "203.0.113.9"
R1, R2, R3 = "192.0.2.1", "198.51.100.2", "198.51.100.3"


def hop(ttl, ip="", method="udp"):
    return {"ttl": ttl, "ip": ip, "rtt": float(ttl) if ip else None, "name": "", "method": method}


def run_of(method, *ips, over=False):
    return {"method": method, "hops": [hop(n, ip, method) for n, ip in enumerate(ips, 1)], "over": over}


class MergeTest(unittest.TestCase):
    def test_tcp_takes_a_row_over_and_the_other_addresses_are_listed_with_their_methods(self):
        rows = []
        udp, tcp, icmp = run_of("udp", R1, R2), run_of("tcp", R1), run_of("icmp")
        multitrace.merge(rows, [udp, tcp, icmp], DST)
        self.assertEqual([r["ip"] for r in rows], [R1, R2])           # UDP fills in where TCP has said nothing yet
        self.assertEqual((rows[0]["methods"], rows[1]["methods"]), (["udp", "tcp"], ["udp"]))
        first = rows[0]
        tcp["hops"].append(hop(2, R3, "tcp"))
        icmp["hops"] = [hop(1, R1, "icmp"), hop(2, R3, "icmp")]
        multitrace.merge(rows, [udp, tcp, icmp], DST)
        self.assertIs(rows[0], first)                                  # the same address stays the same object
        self.assertEqual(rows[0]["methods"], ["udp", "tcp", "icmp"])
        self.assertEqual((rows[1]["ip"], rows[1]["methods"]), (R3, ["tcp", "icmp"]))
        self.assertEqual([(a["ip"], a["methods"]) for a in rows[1]["also"]], [(R2, ["udp"])])

    def test_where_tcp_got_no_answer_udp_then_icmp_fill_the_row(self):
        rows = []
        multitrace.merge(rows, [run_of("icmp", R2), run_of("udp", R1), run_of("tcp", "")], DST)
        self.assertEqual((rows[0]["ip"], rows[0]["methods"]), (R1, ["udp"]))

    def test_a_shorter_way_by_udp_does_not_cut_off_the_tcp_path(self):
        rows = []
        udp, tcp = run_of("udp", R1, DST, over=True), run_of("tcp", R1, R2)
        self.assertIsNone(multitrace.merge(rows, [udp, tcp], DST))
        self.assertEqual([r["ip"] for r in rows], [R1, R2])
        self.assertEqual([a["ip"] for a in rows[1]["also"]], [DST])
        tcp["hops"].append(hop(3, DST, "tcp"))
        self.assertEqual(multitrace.merge(rows, [udp, tcp], DST), 3)
        self.assertEqual([r["ip"] for r in rows], [R1, R2, DST])
        self.assertFalse(Lookups._far_enough({"ip": DST, "end_ttl": 2}, tcp["hops"][:2]))
        self.assertTrue(Lookups._far_enough({"ip": DST, "end_ttl": 2}, udp["hops"]))

    def test_a_ttl_is_silent_only_when_every_run_still_going_has_passed_it(self):
        rows = []
        udp, tcp = run_of("udp", R1, ""), run_of("tcp", R1)
        multitrace.merge(rows, [udp, tcp], DST)
        self.assertEqual(len(rows), 1)                       # tcp may still hear hop 2
        tcp["over"] = True
        multitrace.merge(rows, [udp, tcp], DST)
        self.assertEqual([r["ip"] for r in rows], [R1, ""])
        self.assertEqual(rows[1]["methods"], [])

    def test_the_list_ends_where_the_destination_answered(self):
        rows = []
        udp = run_of("udp", R1, R2, R3, "", "", over=True)
        multitrace.merge(rows, [udp], DST)
        self.assertEqual(len(rows), 5)
        tcp = run_of("tcp", R1, R2, DST, over=True)
        self.assertEqual(multitrace.merge(rows, [udp, tcp], DST), 3)
        self.assertEqual([r["ip"] for r in rows], [R1, R2, DST])
        self.assertEqual(rows[2]["methods"], ["tcp"])
        self.assertEqual([a["ip"] for a in rows[2]["also"]], [R3])


class RunTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.lk = Lookups(Geo(None, None), Store(os.path.join(self.tmp.name, "m.sqlite")), offline=True, shodan=False)
        self.lk._hop_name = lambda hop: None
        self.lk._probe_args = lambda method, version, port: [method, str(port)]
        self.asked = []

    def probe(self, answers):
        """A stand-in for _probe: `answers` maps a method (or "tcp80") to the addresses it prints, or to why it is refused."""
        def fake(t, into, version, max_hops, namers, method="udp", extra=(), wait=90):
            key = "tcp80" if extra[1] == "80" else method
            self.asked.append(key)
            got = answers.get(key, [])
            if isinstance(got, str):
                return 1, got
            into.extend(hop(n, ip, method) for n, ip in enumerate(got, 1))
            return 0, ""
        self.lk._probe = fake

    def trace(self):
        t = {"ip": DST, "hops": [], "status": "running"}
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            multitrace.run(self.lk, t, 4, 30, [])
        return t, err.getvalue()

    def test_three_methods_run_and_port_80_is_not_tried_once_the_destination_answered(self):
        self.probe({"udp": [R1, ""], "tcp": [R1, ""], "icmp": [R1, DST]})
        t, _ = self.trace()
        self.assertEqual(sorted(self.asked), ["icmp", "tcp", "udp"])
        self.assertEqual([h["ip"] for h in t["hops"]], [R1, DST])
        self.assertEqual({p["method"]: p["reached"] for p in t["probes"]}, {"udp": False, "tcp": False, "icmp": True})

    def test_port_80_follows_when_nothing_reached_it(self):
        self.probe({"udp": [R1], "tcp": [R1], "icmp": [R1], "tcp80": [R1, DST]})
        t, _ = self.trace()
        self.assertEqual(sorted(self.asked), ["icmp", "tcp", "tcp80", "udp"])
        self.assertEqual(t["hops"][-1]["ip"], DST)

    def test_a_refused_method_is_said_once_and_left_out_afterwards(self):
        self.probe({"udp": [DST], "tcp": [DST], "icmp": "socket: Operation not permitted"})
        t, err = self.trace()
        self.assertEqual(err.count("icmp traceroute (IPv4): not available here"), 1)
        self.assertIn({"method": "icmp", "unavailable": True}, t["probes"])
        self.asked.clear()
        t, err = self.trace()
        self.assertNotIn("icmp", self.asked)
        self.assertEqual(err, "")

    def test_when_nothing_gets_through_no_method_is_written_off(self):
        self.probe({k: "connect: No route to host" for k in ("udp", "tcp", "icmp")})
        with self.assertRaises(OSError):
            self.trace()
        self.assertEqual(self.lk.probe_ok, {})
        self.assertIsNone(self.lk.tcp_ok[4])

    def test_cancel_stops_every_process(self):
        script = os.path.join(self.tmp.name, "traceroute")
        with open(script, "w") as fh:
            fh.write("#!/bin/sh\nwhile :; do echo ' 1  192.0.2.1  1.0 ms'; sleep 0.1; done\n")
        os.chmod(script, 0o755)
        self.lk.tool4 = script
        del self.lk._probe_args
        t = self.lk.running[DST] = {"ip": DST, "hops": [], "status": "running", "custom": True, "started": time.time()}
        self.lk._enrich = lambda t, namers: None
        th = threading.Thread(target=self.lk._run_trace, args=(t, 4, 30), daemon=True)
        th.start()
        time.sleep(0.5)
        t["cancel"] = True
        th.join(10)
        self.assertFalse(th.is_alive())   # every run read its process to the end and killed it
        self.assertEqual(t["status"], "cancelled")


if __name__ == "__main__":
    unittest.main()
