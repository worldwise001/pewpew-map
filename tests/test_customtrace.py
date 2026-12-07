import json
import os
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest import mock

from pewpew.geoip.geo import Geo
from pewpew.lookup.lookups import Lookups
from pewpew.store import Store
from pewpew.trace import customtrace
from tests.test_http import HTTPTest


class Fake:
    """Just enough Lookups for customtrace.start: the traces it was asked to start."""

    def __init__(self, running=()):
        self.running = {ip: {"custom": True} for ip in running}
        self.started = []

    def start_trace(self, ip, custom=False):
        self.started.append((ip, custom))
        return {"ok": True}


class TargetTest(unittest.TestCase):
    def test_parse_target_cuts_a_pasted_url_down_to_its_host(self):
        for text, want in [("example.com", "example.com"), ("  Example.com. ", "Example.com"),
                           ("https://example.com/a/b?x=1", "example.com"), ("example.com:8080", "example.com"),
                           ("user@example.com", "example.com"), ("[2001:db8::1]:443", "2001:db8::1"),
                           ("2001:db8::1", "2001:db8::1"), ("", ""), (None, ""), ("x" * 300, "")]:
            self.assertEqual(customtrace.parse_target(text), want, text)

    def test_only_global_addresses_pass(self):
        for ip in ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"]:
            self.assertTrue(customtrace.classify(ip)[0], ip)
        for ip, kind in [("10.1.2.3", "private"), ("192.168.0.1", "private"), ("172.16.0.1", "private"),
                         ("127.0.0.1", "loopback"), ("::1", "loopback"), ("169.254.1.1", "link-local"),
                         ("fe80::1", "link-local"), ("224.0.0.1", "multicast"), ("100.64.0.1", "carrier-grade"),
                         ("0.0.0.0", "unspecified"), ("::ffff:10.0.0.1", "private"), ("192.0.2.1", "private"),
                         ("fc00::1", "private")]:
            ok, why = customtrace.classify(ip)
            self.assertFalse(ok, ip)
            self.assertIn(kind, why, ip)


class StartTest(unittest.TestCase):
    def go(self, body, lk=None, resolver=None, gate=None):
        lk = lk or Fake()
        return customtrace.start(lk, gate or customtrace.Gate(), body, resolver or (lambda h: ["93.184.216.34"])), lk

    def test_a_public_address_starts_a_custom_trace(self):
        (res, code), lk = self.go({"target": "1.1.1.1"})
        self.assertEqual((code, res["ip"], res["name"], res["family"]), (200, "1.1.1.1", "", 4))
        self.assertEqual(lk.started, [("1.1.1.1", True)])

    def test_a_name_is_resolved_on_the_server_and_the_first_answer_is_used(self):
        (res, code), lk = self.go({"target": "https://Example.com/x"}, resolver=lambda h: ["2606:2800::1", "93.184.216.34"])
        self.assertEqual((code, res["ip"], res["name"], res["family"]), (200, "2606:2800::1", "example.com", 6))
        self.assertEqual(res["addresses"], ["2606:2800::1", "93.184.216.34"])
        self.assertEqual(lk.started, [("2606:2800::1", True)])

    def test_private_and_local_targets_are_refused_with_a_reason(self):
        for target in ["192.168.1.1", "127.0.0.1", "::1", "169.254.0.1", "10.0.0.1", "100.64.0.9", "224.0.0.251"]:
            (res, code), lk = self.go({"target": target})
            self.assertEqual(code, 400, target)
            self.assertIn("only public addresses", res["error"])
            self.assertEqual(lk.started, [], target)

    def test_a_name_that_resolves_to_a_private_address_is_refused(self):
        (res, code), lk = self.go({"target": "router.example.com"}, resolver=lambda h: ["192.168.1.1"])
        self.assertEqual(code, 400)
        self.assertIn("private address", res["error"])
        self.assertEqual(lk.started, [])

    def test_bad_input(self):
        for body in [{}, {"target": ""}, {"target": "bad host!"}, {"target": 5}, {"target": "-x.example"}]:
            (res, code), lk = self.go(body)
            self.assertEqual(code, 400, body)
            self.assertEqual(lk.started, [])
        (res, code), _ = self.go({"target": "nope.example"}, resolver=lambda h: [])
        self.assertEqual((code, "does not resolve" in res["error"]), (400, True))

    def test_the_third_trace_waits_for_one_to_finish(self):
        (_, code), lk = self.go({"target": "1.1.1.1"}, lk=Fake(running=["9.9.9.9", "8.8.4.4"]))
        self.assertEqual(code, 429)
        self.assertEqual(lk.started, [])

    def test_starts_are_rate_limited(self):
        now = [1000.0]
        gate = customtrace.Gate(clock=lambda: now[0])
        self.assertIsNone(gate.allow())
        now[0] += 1
        self.assertAlmostEqual(gate.allow(), 1.0)   # one start per two seconds
        for _ in range(customtrace.PER_HOUR - 1):
            now[0] += customtrace.MIN_GAP
            self.assertIsNone(gate.allow())
        now[0] += customtrace.MIN_GAP
        self.assertGreater(gate.allow(), 3000)   # the hourly cap
        now[0] += 3600
        self.assertIsNone(gate.allow())
        (res, code), _ = self.go({"target": "1.1.1.1"}, gate=gate)
        self.assertEqual(code, 429)   # that start was too soon after the last
        self.assertIn("retry_after", res)


class CustomRunTest(unittest.TestCase):
    """A fake tracer: hops are fed as traceroute would print them, then the run is finished."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(os.path.join(self.tmp.name, "c.sqlite"))
        self.lk = Lookups(Geo(None, None), self.store, offline=True, shodan=False)

    def run_trace(self, ip, custom):
        with mock.patch("pewpew.lookup.lookups.threading.Thread"):   # no real process: the thread is never started
            self.lk.offline = False
            self.assertEqual(self.lk.start_trace(ip, custom=custom), {"ok": True})
        t = self.lk.running[ip]
        self.lk._hop_line(t, " 1  198.51.100.1  1.2 ms")
        self.lk._hop_line(t, " 2  * ")
        self.lk._hop_line(t, " 3  203.0.113.7  9.9 ms")
        for h in t["hops"]:
            h["ready"] = True   # shown already (customtrace.present does that on a schedule)
        return t

    def test_a_custom_trace_is_never_saved_and_is_served_from_memory(self):
        t = self.run_trace("203.0.113.7", True)
        self.assertTrue(t["custom"])
        self.assertEqual(self.lk.trace("203.0.113.7")["status"], "running")   # the live one is the same dict either way
        self.lk._finish(t, "done")
        self.assertIsNone(self.store.last_trace("203.0.113.7"))   # nothing in the traces table
        self.assertEqual(self.store.trace_rows(), [])
        self.assertNotIn("203.0.113.7", self.lk.running)
        d = self.lk.custom_trace("203.0.113.7")
        self.assertEqual((d["status"], d["custom"], [h["ttl"] for h in d["hops"]]), ("done", True, [1, 2, 3]))
        self.assertEqual(set(d["route"]), {"path", "hops", "tail", "full", "chain"})   # what the page draws, as a saved route
        self.assertEqual(self.lk.trace("203.0.113.7")["status"], "none")   # the map's trace endpoint never sees it

    def test_an_ordinary_trace_is_still_saved_and_never_reads_as_custom(self):
        t = self.run_trace("203.0.113.8", False)
        self.lk._finish(t, "done")
        self.assertEqual(self.store.last_trace("203.0.113.8")["status"], "done")
        self.assertEqual(self.lk.custom_trace("203.0.113.8")["status"], "none")

    def test_a_custom_start_does_not_take_over_an_automatic_trace(self):
        self.run_trace("203.0.113.9", False)
        self.assertIn("error", self.lk.start_trace("203.0.113.9", custom=True))

    def test_cancel_marks_only_a_custom_trace(self):
        self.run_trace("203.0.113.10", True)
        self.run_trace("203.0.113.11", False)
        self.assertTrue(self.lk.cancel_custom("203.0.113.10"))
        self.assertTrue(self.lk.running["203.0.113.10"]["cancel"])
        self.assertFalse(self.lk.cancel_custom("203.0.113.11"))
        self.assertFalse(self.lk.cancel_custom("203.0.113.99"))

    def test_only_a_few_finished_custom_traces_are_kept(self):
        for i in range(20):
            t = self.run_trace(f"203.0.113.{i + 20}", True)
            self.lk._finish(t, "done")
        self.assertEqual(len(self.lk.custom_done), 16)
        self.assertNotIn("203.0.113.20", self.lk.custom_done)


class TraceEndpointTest(HTTPTest):
    def post(self, path, body, headers=None):
        h = {"Content-Type": "application/json", **({"X-Pewpew": "1"} if headers is None else headers)}
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode(), headers=h, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def setUp(self):
        self.handler = self.httpd.RequestHandlerClass
        self.handler.trace_gate = customtrace.Gate()

    def test_a_start_needs_the_header(self):
        code, _ = self.post("/api/trace", {"target": "1.1.1.1"}, headers={"Content-Type": "application/json"})
        self.assertEqual(code, 403)

    def test_a_cross_origin_post_is_refused(self):
        code, _ = self.post("/api/trace", {"target": "1.1.1.1"},
                            headers={"X-Pewpew": "1", "Origin": "http://evil.example", "Content-Type": "application/json"})
        self.assertEqual(code, 403)

    def test_private_target_is_a_400_with_a_message(self):
        code, d = self.post("/api/trace", {"target": "192.168.1.1"})
        self.assertEqual(code, 400)
        self.assertIn("private address", d["error"])

    def test_a_public_target_starts_through_start_trace_with_custom_set(self):
        with mock.patch.object(Lookups, "start_trace", return_value={"ok": True}) as st:
            code, d = self.post("/api/trace", {"target": "1.1.1.1"})
            self.assertEqual((code, d["ip"]), (200, "1.1.1.1"))
            st.assert_called_once_with("1.1.1.1", custom=True)
            code, d = self.post("/api/trace", {"target": "8.8.8.8"})   # inside the two second gap
            self.assertEqual(code, 429)

    def test_the_custom_read_is_its_own_endpoint(self):
        code, _, body = self.get("/api/trace/custom?ip=203.0.113.50")
        self.assertEqual((code, json.loads(body)["status"]), (200, "none"))
        self.assertEqual(self.get("/api/trace/custom?ip=nope")[0], 400)

    def test_cancel_and_a_bad_body(self):
        code, d = self.post("/api/trace", {"cancel": "203.0.113.50"})
        self.assertEqual((code, d), (200, {"ok": False}))
        req = urllib.request.Request(self.base + "/api/trace", data=b"not json", headers={"X-Pewpew": "1"}, method="POST")
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(cm.exception.code, 400)
        cm.exception.close()
        self.assertEqual(self.post("/api/nothing", {"a": 1})[0], 404)


if __name__ == "__main__":
    unittest.main()


class ScheduleTest(unittest.TestCase):
    def test_hops_come_a_gap_apart_and_never_late_or_early(self):
        # the first answers at 0, then three at once, then one a long time later
        got = customtrace.schedule([0, 0, 0, 0, 30], gap=0.7, max_lag=4.0)
        self.assertEqual([round(x, 6) for x in got], [0, 0.7, 1.4, 2.1, 30])
        self.assertTrue(all(r >= a for r, a in zip(got, [0, 0, 0, 0, 30], strict=True)))   # never before it answered

    def test_a_long_backlog_is_shown_at_most_max_lag_late(self):
        arrivals = [0.0] * 20   # twenty hops found at once
        got = customtrace.schedule(arrivals, gap=0.7, max_lag=4.0)
        self.assertEqual(max(got), 4.0)   # capped: not 14 seconds
        self.assertEqual(got, sorted(got))   # still in order
        self.assertEqual([round(x, 6) for x in got[:6]], [0, 0.7, 1.4, 2.1, 2.8, 3.5])

    def test_the_defaults_are_the_module_constants(self):
        self.assertEqual(customtrace.reveal_at(10, 10), 10 + customtrace.REVEAL_GAP)
        self.assertEqual(customtrace.reveal_at(10, 0), 10)
        self.assertEqual(customtrace.schedule([]), [])


class PresentTest(unittest.TestCase):
    """present() with a fake tracer and a fake pinger: lookups before a hop is shown, pacing, pings, caps, cancel."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.lk = Lookups(Geo(None, None), Store(os.path.join(self.tmp.name, "p.sqlite")), offline=True, shodan=False)
        self.order = []
        self.lk.rdns_cached = lambda ip: self.order.append(("name", ip)) or "r" + ip.replace(".", "-")
        self.lk.asn_for = lambda ips: {ips[0]: {"asn": 64500, "name": "Example Net", "prefix": "203.0.113.0/24"}}
        self.lk._owner = lambda ip: ""
        self.lk._fresh_geo = lambda hops: None
        self.pinged = []
        self.lk._ping_once = lambda ip, v, count=3, timeout=12: self.pinged.append(ip) or (10.0 + len(self.pinged) if ip != "9.9.9.9" else None)
        for name, val in [("REVEAL_GAP", 0.05), ("MAX_LAG", 0.3), ("PING_SPACE", 0.01), ("PREP_WAIT", 1.0)]:
            p = mock.patch.object(customtrace, name, val)
            p.start()
            self.addCleanup(p.stop)

    def run_present(self, lines, **kw):
        ip = "203.0.113.50"
        self.lk.offline = False
        t = self.lk.running[ip] = {"ip": ip, "status": "running", "hops": [], "started": time.time(), "finished": None, "error": "", "custom": True}
        th = threading.Thread(target=customtrace.present, args=(self.lk, t, 4), daemon=True)
        th.start()
        for line in lines:
            self.lk._hop_line(t, line)
            time.sleep(0.02)
        return t, th

    def finish(self, t, th):
        self.lk._finish(t, "done")
        th.join(5)
        for _ in range(100):
            if not t.get("pinging"):
                break
            time.sleep(0.02)

    def test_a_hop_is_looked_up_before_it_is_shown_and_pinged_after(self):
        with mock.patch.object(Lookups, "_hop_name", lambda self, hop: None):
            t, th = self.run_present([" 1  198.51.100.1  1.0 ms", " 2  *", " 3  8.8.8.8  9.0 ms"])
            self.finish(t, th)
        hops = t["hops"]
        self.assertTrue(all(h["ready"] for h in hops))
        self.assertEqual(hops[2]["name"], "r8-8-8-8")   # the lookups landed before the reveal
        self.assertEqual(hops[2]["asn"], 64500)
        self.assertEqual(hops[0].get("asn"), None)   # a private hop gets no network lookup
        self.assertEqual(sorted(set(self.pinged)), ["8.8.8.8"])   # never the private hop, never the silent one
        self.assertEqual(len(hops[2]["pings"]), customtrace.PINGS)
        self.assertEqual(hops[1]["pings"], [])
        self.assertFalse(t["presenting"])
        self.assertEqual(t["pinging"], 0)

    def test_the_page_sees_only_shown_hops_and_the_run_is_running_until_pings_end(self):
        with mock.patch.object(Lookups, "_hop_name", lambda self, hop: None):
            t, th = self.run_present([" 1  8.8.8.8  1.0 ms"])
            t["hops"][0]["ready"] = False   # not shown yet
            d = self.lk.custom_trace("203.0.113.50")
            self.assertEqual((d["hops"], d["status"]), ([], "running"))
            self.finish(t, th)
        d = self.lk.custom_trace("203.0.113.50")
        self.assertEqual(d["status"], "done")
        self.assertEqual(len(d["hops"]), 1)
        self.assertEqual(d["hops"][0]["pings"], t["hops"][0]["pings"])

    def test_no_reply_pings_are_kept_as_none(self):
        with mock.patch.object(Lookups, "_hop_name", lambda self, hop: None):
            t, th = self.run_present([" 1  9.9.9.9  1.0 ms"])
            self.finish(t, th)
        self.assertEqual(t["hops"][0]["pings"], [None] * customtrace.PINGS)

    def test_pings_are_capped_per_trace(self):
        with mock.patch.object(customtrace, "PING_CAP", 6), mock.patch.object(Lookups, "_hop_name", lambda self, hop: None):
            t, th = self.run_present([f" {i}  8.8.8.{i}  1.0 ms" for i in range(1, 6)])
            self.finish(t, th)
        self.assertLessEqual(len(self.pinged), 6)

    def test_cancel_stops_showing_and_pinging(self):
        with mock.patch.object(Lookups, "_hop_name", lambda self, hop: None):
            t, th = self.run_present([" 1  8.8.8.8  1.0 ms"])
            self.assertTrue(self.lk.cancel_custom("203.0.113.50"))
            th.join(5)
            self.assertFalse(t["presenting"])
            n = len(self.pinged)
            self.lk._finish(t, "cancelled")
            time.sleep(0.2)
        self.assertLessEqual(len(self.pinged) - n, 1)   # at most the one already in flight

    def test_cancel_still_works_while_the_hops_are_being_shown(self):
        with mock.patch.object(Lookups, "_hop_name", lambda self, hop: None):
            t, th = self.run_present([" 1  8.8.8.8  1.0 ms"])
            self.finish(t, th)
            t["presenting"] = True   # pretend it is still being shown
        self.assertTrue(self.lk.cancel_custom("203.0.113.50"))
