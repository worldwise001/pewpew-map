import contextlib
import io
import os
import tempfile
import threading
import time
import unittest
from unittest import mock

from pewpew.geoip.geo import Geo
from pewpew.lookup.lookups import Lookups
from pewpew.store import Store
from pewpew.trace import customtrace, tcptrace

DST = "8.8.4.4"
# A stand-in for the system traceroute: the UDP run stops at the third hop; a TCP run to port 443 (-T on this fake's "linux")
# reaches the target; the port argument and each run are logged, so a test can tell what was run. The logged line starts with a
# word because the arguments start with -n, which Linux's /bin/sh (dash) takes as echo's own flag: the runs would share a line.
SCRIPT = """#!/bin/sh
echo "run $*" >> "$LOG"
case "$*" in
  *-T*"-p 443"*)
    [ -n "$REFUSE" ] && { echo "You do not have enough privileges to use this traceroute method." >&2; exit 1; }
    echo ' 1  9.9.9.1  1.0 ms'; echo ' 2  *'; echo ' 3  9.9.9.3  3.0 ms'; echo ' 4  %(dst)s  4.0 ms' ;;
  *-T*"-p 80"*) echo ' 1  9.9.9.1  1.0 ms' ;;
  *) echo ' 1  9.9.9.1  1.0 ms'; echo ' 2  9.9.9.2  2.0 ms'; echo ' 3  *'; echo ' 4  *' ;;
esac
"""


class FallbackTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.lk = Lookups(Geo(None, None), Store(os.path.join(self.tmp.name, "f.sqlite")), offline=True, shodan=False)
        self.log = os.path.join(self.tmp.name, "runs.log")
        self.script(SCRIPT % {"dst": DST})
        self.lk.asn_for = lambda ips: {}
        self.lk._owner = lambda ip: ""
        self.lk._hop_name = lambda hop: None
        self.lk._annotate_bgp = lambda t: None
        for p in (mock.patch.object(tcptrace.sys, "platform", "linux"), mock.patch.dict(os.environ, {"LOG": self.log}),
                  mock.patch.object(Lookups, "_enrich", lambda self, t, namers: None)):
            p.start()
            self.addCleanup(p.stop)

    def script(self, text):
        path = os.path.join(self.tmp.name, "traceroute")
        with open(path, "w") as fh:
            fh.write(text)
        os.chmod(path, 0o755)
        self.lk.tool4 = path

    def runs(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log) as fh:
            return fh.read().splitlines()

    def trace(self, ip=DST, custom=False):
        t = self.lk.running[ip] = {"ip": ip, "status": "running", "hops": [], "started": time.time(), "finished": None, "error": ""}
        if custom:
            t["custom"] = True
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.lk._run_trace(t, 4, 30)
        return t, err.getvalue()

    def test_a_trace_that_stops_early_is_retried_with_tcp_and_replaced_when_it_reaches_further(self):
        t, err = self.trace()
        self.assertEqual(len(self.runs()), 2)
        self.assertIn("-T -p 443", self.runs()[1])
        self.assertEqual([h["ip"] for h in t["hops"]], ["9.9.9.1", "9.9.9.2", "9.9.9.3", DST])
        self.assertEqual([h["method"] for h in t["hops"]], ["udp", "udp", "tcp", "tcp"])   # a UDP answer stays where TCP got none
        self.assertEqual((t["method"], t["tcp_port"], t["status"]), ("tcp", 443, "done"))
        self.assertIn("working", err)
        self.assertTrue(self.lk.tcp_ok[4])

    def test_a_trace_that_reached_the_target_is_not_retried(self):
        self.script("#!/bin/sh\necho \"run $*\" >> \"$LOG\"\necho ' 1  9.9.9.1  1.0 ms'\necho ' 2  %s  2.0 ms'\n" % DST)
        t, _ = self.trace()
        self.assertEqual(len(self.runs()), 1)
        self.assertNotIn("method", t)
        self.assertEqual({h["method"] for h in t["hops"]}, {"udp"})

    def test_port_80_is_tried_when_443_got_no_further_and_a_run_that_does_not_reach_further_changes_nothing(self):
        self.script(SCRIPT.replace("*-T*\"-p 443\"*)", "*-T*\"-p 4430\"*)") % {"dst": DST})   # 443 now answers like UDP does
        t, _ = self.trace()
        self.assertEqual([r.split()[-1] for r in self.runs()], [DST, DST, DST])
        self.assertIn("-p 443", self.runs()[1])
        self.assertIn("-p 80", self.runs()[2])
        self.assertEqual([h["method"] for h in t["hops"]], ["udp", "udp", "udp", "udp"])
        self.assertEqual([h["ip"] for h in t["hops"]], ["9.9.9.1", "9.9.9.2", "", ""])
        self.assertEqual(len(t["tried"]), 2)

    def test_where_tcp_cannot_be_sent_the_trace_stays_udp_and_one_line_says_so(self):
        with mock.patch.dict(os.environ, {"REFUSE": "1"}):
            t, err = self.trace()
            self.assertEqual(len(self.runs()), 2)   # the one TCP try that found out
            self.assertEqual([h["ip"] for h in t["hops"]], ["9.9.9.1", "9.9.9.2", "", ""])
            self.assertEqual(t["status"], "done")
            self.assertIs(self.lk.tcp_ok[4], False)
            self.assertEqual(err.count("not available here"), 1)
            self.assertIn("privileges", err)
            self.assertIn("nothing is run with sudo", err)
            _, err2 = self.trace("8.8.8.8")   # later traces do not try again, and do not repeat the line
            self.assertEqual(len(self.runs()), 3)
            self.assertEqual(err2, "")

    def test_automatic_traces_retry_one_prefix_once_but_the_trace_tool_may_always(self):
        self.trace(DST)
        self.assertEqual(len(self.runs()), 2)
        self.trace("8.8.4.5")   # same /24, within the gap: UDP only
        self.assertEqual(len(self.runs()), 3)
        self.trace("8.8.4.6", custom=True)   # the user asked: UDP, TCP 443 and ICMP at once, then TCP 80
        self.assertEqual(len(self.runs()), 7)
        self.trace("1.1.1.1")   # another prefix
        self.assertEqual(len(self.runs()), 9)

    def test_private_and_unreachable_destinations_are_never_retried_with_tcp(self):
        self.trace("192.168.1.5")
        self.trace("198.51.100.9")
        self.assertEqual(len(self.runs()), 2)   # one UDP run each

    def test_a_cancelled_trace_is_not_retried(self):
        self.script("#!/bin/sh\necho \"run $*\" >> \"$LOG\"\necho ' 1  9.9.9.1  1.0 ms'\n")
        t = self.lk.running[DST] = {"ip": DST, "status": "running", "hops": [], "started": time.time(), "finished": None, "error": "", "cancel": True}
        self.lk._run_trace(t, 4, 30)
        self.assertLessEqual(len(self.runs()), 1)
        self.assertEqual(t["status"], "cancelled")

    def test_ipv6_on_macos_has_no_tcp_option_and_says_so(self):
        with mock.patch.object(tcptrace.sys, "platform", "darwin"):
            t = {"ip": "2001:4860:4860::8888", "hops": [], "status": "running"}
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.lk._tcp_fallback(t, 6, 30, [])
            self.assertIn("no TCP probes for IPv6", err.getvalue())
            self.assertIs(self.lk.tcp_ok[6], False)
            self.assertEqual(self.lk.tcp_ok[4], None)


class PresenterKeepsUpTest(unittest.TestCase):
    """When the TCP run replaces hops in place, the Trace tool shows the new ones after their lookups and does not show the kept ones twice."""

    def test_replaced_hops_are_looked_up_and_shown_and_kept_ones_are_not_pinged_again(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lk = Lookups(Geo(None, None), Store(os.path.join(tmp.name, "p.sqlite")), offline=False, shodan=False)
        lk.rdns_cached = lambda ip: ""
        lk.asn_for = lambda ips: {}
        lk._owner = lambda ip: ""
        lk._fresh_geo = lambda hops: None
        pinged = []
        lk._ping_once = lambda ip, v, count=3, timeout=12: pinged.append(ip) or 5.0
        for name, val in [("REVEAL_GAP", 0.02), ("MAX_LAG", 0.1), ("PING_SPACE", 0.0), ("PREP_WAIT", 1.0), ("PINGS", 1)]:
            p = mock.patch.object(customtrace, name, val)
            p.start()
            self.addCleanup(p.stop)
        ip = DST
        t = lk.running[ip] = {"ip": ip, "status": "running", "hops": [], "started": time.time(), "finished": None, "error": "", "custom": True}
        with mock.patch.object(Lookups, "_hop_name", lambda self, hop: None):
            th = threading.Thread(target=customtrace.present, args=(lk, t, 4), daemon=True)
            th.start()
            lk._hop_line(t, " 1  9.9.9.1  1.0 ms")
            lk._hop_line(t, " 2  *")
            time.sleep(0.4)
            kept = t["hops"][0]
            self.assertTrue(kept.get("ready"))
            new = []
            lk._hop_line(t, " 2  9.9.9.2  2.0 ms", None, "tcp", new)
            lk._hop_line(t, " 3  193.0.0.1  3.0 ms", None, "tcp", new)
            with lk.lock:
                t["hops"][:] = tcptrace.combine(new, t["hops"], t["ip"])
            time.sleep(0.6)
            self.assertIs(t["hops"][0], kept)
            self.assertEqual([h.get("ready") for h in t["hops"]], [True, True, True])
            lk._finish(t, "done")
            th.join(5)
        time.sleep(0.2)
        self.assertEqual(sorted(pinged), ["193.0.0.1", "9.9.9.1", "9.9.9.2"])   # each hop pinged once, the kept one not again

    def test_a_retry_that_reaches_sooner_drops_the_rows_past_the_destination(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lk = Lookups(Geo(None, None), Store(os.path.join(tmp.name, "q.sqlite")), offline=False, shodan=False)
        lk.rdns_cached = lambda ip: ""   # offline=False so hops are presented: stub every lookup that would leave the machine
        lk.asn_for = lambda ips: {}
        lk._owner = lambda ip: ""
        lk._fresh_geo = lambda hops: None
        lk._ping_once = lambda ip, v, count=3, timeout=12: None
        for name, val in [("REVEAL_GAP", 0.0), ("MAX_LAG", 0.1), ("PING_SPACE", 0.0), ("PINGS", 1)]:
            p = mock.patch.object(customtrace, name, val)
            p.start()
            self.addCleanup(p.stop)
        t = lk.running[DST] = {"ip": DST, "status": "running", "hops": [], "started": time.time(), "finished": None, "error": "", "custom": True}
        th = threading.Thread(target=customtrace.present, args=(lk, t, 4), daemon=True)
        th.start()
        for n in range(1, 31):
            lk._hop_line(t, f" {n}  *")
        time.sleep(0.4)
        self.assertEqual(len(lk.custom_trace(DST)["hops"]), 30)
        new = []
        lk._hop_line(t, f" 1  {DST}  3.0 ms", None, "tcp", new)
        lk._hop_line(t, " 2  *", None, "tcp", new)   # printed after the destination answered: not part of the path
        self.assertEqual(len(new), 1)
        with lk.lock:
            t["hops"][:] = tcptrace.combine(new, t["hops"], DST)
        time.sleep(0.3)
        lk._finish(t, "done")
        th.join(5)
        self.assertFalse(th.is_alive())
        self.assertEqual([h["ip"] for h in lk.custom_trace(DST)["hops"]], [DST])


if __name__ == "__main__":
    unittest.main()
