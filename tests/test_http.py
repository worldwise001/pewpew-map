import base64
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

from pewpew import cli, server, state
from pewpew import store as store_mod
from pewpew.api import web
from pewpew.geoip.geo import Geo
from pewpew.lookup.lookups import Lookups
from pewpew.store import Store


class ResolveDbTest(unittest.TestCase):
    def test_demo_never_uses_the_real_history(self):
        self.assertEqual(cli.resolve_db(None, "demo"), ":memory:")
        self.assertEqual(cli.resolve_db("", "demo"), ":memory:")
        self.assertEqual(cli.resolve_db("/x/y.sqlite", "demo"), "/x/y.sqlite")   # unless asked for
        self.assertEqual(cli.resolve_db(None, "tshark"), store_mod.default_path())


class HTTPTest(unittest.TestCase):
    auth = None
    allowed_hosts = None

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        store = Store(os.path.join(cls.tmp.name, "h.sqlite"))
        cls.state = state.State(Geo(None, None), store, {"192.168.1.10"}, "192.168.1.1",
                                 {"udp": set(), "tcp_self": set()})
        cls.state.ingest({"ts": 1e9, "len": 100, "src": "192.168.1.10", "dst": "93.184.216.34", "smac": "",
                          "vendor": "", "proto": "TLSv1.3", "info": "", "sport": 50000, "dport": 443, "sni": "",
                          "dhcp_name": "", "answers": (), "qname": "", "tr": "tcp"})

        class H(server.Handler):
            pass
        H.state, H.lookups, H.auth = cls.state, Lookups(Geo(None, None), store, offline=True, shodan=False), cls.auth
        H.allowed_hosts = cls.allowed_hosts
        H.info = {"source": "test", "mode": "test", "retention": 86400}
        cls.httpd = web.QuietServer(("127.0.0.1", 0), H)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.tmp.cleanup()

    def get(self, path, headers=None):
        req = urllib.request.Request(self.base + path, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.headers, e.read()


class HealthEndpointTest(HTTPTest):
    def test_health_is_counts_and_a_capability_table(self):
        code, _, body = self.get("/api/health")
        d = json.loads(body)
        self.assertEqual(code, 200)
        self.assertEqual((d["feed"], d["synthetic"]), ("tshark", False))
        self.assertEqual(set(d["self"]["windows"]), {"5m", "1h", "all"})
        self.assertEqual(len(d["self"]["series"]), 60)
        self.assertFalse(next(c for c in d["classes"] if c["id"] == "bad_checksum")["measurable"])
        self.assertNotIn("93.184.216.34", json.dumps(d["self"]))   # no addresses in the self counters


class FailingEndpointTest(HTTPTest):
    def test_a_bug_in_an_endpoint_is_a_json_500_and_the_server_keeps_answering(self):
        import io
        from contextlib import redirect_stderr
        from unittest import mock
        err = io.StringIO()
        with mock.patch.object(server.probable, "annotate_routes", side_effect=IndexError("secret 203.0.113.9")), redirect_stderr(err):
            code, headers, body = self.get("/api/routes?x=203.0.113.9")
        self.assertEqual(code, 500)
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(json.loads(body), {"error": "internal error"})   # no exception text, no traceback
        self.assertIn("request failed: /api/routes: IndexError", err.getvalue())
        self.assertNotIn("203.0.113.9", err.getvalue())
        self.assertEqual(self.get("/api/snapshot")[0], 200)


class OpenServerTest(HTTPTest):
    def test_snapshot_and_host(self):
        code, _, body = self.get("/api/snapshot")
        snap = json.loads(body)
        self.assertEqual(code, 200)
        self.assertIn("93.184.216.34", {h["ip"] for h in snap["hosts"]})
        self.assertFalse(snap["caps"]["online"])
        self.assertEqual(self.get("/api/host?ip=93.184.216.34")[0], 200)
        # an address with no traffic (a router on a traceroute) still gets the host record, with zero traffic
        code, _, body = self.get("/api/host?ip=9.9.9.9")
        node = json.loads(body)
        self.assertEqual((code, node["ip"], node["node_only"], node["pkts"], node["peers"]), (200, "9.9.9.9", True, 0, []))
        self.assertIn("probable", node)
        self.assertEqual(node["peers_out"], {})
        self.assertEqual(self.get("/api/host?ip=192.168.1.99")[0], 404)   # private addresses are not looked up
        self.assertEqual(self.get("/api/host?ip=nope")[0], 404)
        self.assertEqual(self.get("/api/flow?a=192.168.1.10&b=93.184.216.34")[0], 200)

    def test_info_reports_autotrace_status(self):
        # the page (js/panel-queue.js) polls /api/info for the trace-queue button; without the route the button never appeared
        code, _, body = self.get("/api/info")
        self.assertEqual(code, 200)
        info = json.loads(body)
        self.assertTrue(info.pop("rev"))   # the page offers a reload when this changes
        self.assertEqual(info, {"autotrace": None, "shodan_auto": None, "sanity": None, "placement": None, "ipinfo": None, "sources": []})
        self.assertEqual(json.loads(self.get("/api/info")[2])["rev"], json.loads(body)["rev"])   # stable within one run

    def test_action_endpoints_need_header(self):
        for path in ("/api/ipinfo?ip=1.1.1.1", "/api/asn?asn=13335", "/api/trace?ip=1.1.1.1&start=1"):
            with self.subTest(path=path):
                self.assertEqual(self.get(path)[0], 403)
        code, _, body = self.get("/api/ipinfo?ip=10.0.0.1", {"X-Pewpew": "1"})
        self.assertEqual(code, 200)
        self.assertIn("private", json.loads(body)["note"])

    def test_asn_must_be_a_real_asn_number(self):
        for bad in ("-1", "0", "4294967296", "x", "AS"):
            with self.subTest(asn=bad):
                self.assertEqual(self.get(f"/api/asn?asn={bad}", {"X-Pewpew": "1"})[0], 400)
        self.assertEqual(self.get("/api/asn?asn=AS13335", {"X-Pewpew": "1"})[0], 200)

    def test_read_only_endpoints(self):
        for path in ("/api/routes", "/api/topology", "/api/pops", "/api/cities", "/api/providers", "/api/hits?window=3600&group=asn",
                     "/api/hits?group=bogus&dir=bogus&window=x", "/api/trace?ip=1.1.1.1"):
            with self.subTest(path=path):
                code, _, body = self.get(path)
                self.assertEqual(code, 200)
                json.loads(body)

    def test_through_carries_a_ping_on_file_and_probes_nothing(self):
        path = "/api/through?ips=93.184.216.34"
        self.assertNotIn("ping", json.loads(self.get(path)[2])["93.184.216.34"])
        self.state.store.put("ping", "93.184.216.34", {"rtt": 12.5})
        self.assertEqual(json.loads(self.get(path)[2])["93.184.216.34"]["ping"], 12.5)

    def test_about_is_served_and_empty_when_not_set_up(self):
        code, _, body = self.get("/api/about")
        self.assertEqual(code, 200)
        self.assertIsInstance(json.loads(body), dict)

    def test_suggestions_are_read_only_and_carry_no_addresses(self):
        code, _, body = self.get("/api/suggestions")
        self.assertEqual(code, 200)
        out = json.loads(body)
        self.assertEqual(sorted(out), ["entities", "names"])
        self.assertNotIn("93.184.216.34", body.decode())
        self.assertNotIn("192.168.1", body.decode())

    def test_placement_is_pewpaths_verdict(self):
        import urllib.parse
        q = urllib.parse.quote(json.dumps([["93.184.216.34", None, None], ["198.51.100.9", 5, None], ["x", 1, 2], 7]))
        code, _, body = self.get("/api/placement?q=" + q)
        self.assertEqual(code, 200)
        out = json.loads(body)
        self.assertEqual(list(out), ["93.184.216.34"])           # unknown hosts and junk entries are skipped
        v = out["93.184.216.34"]["value"]
        self.assertIn("via", v)
        self.assertTrue(v["unplaced"])                             # no GeoIP database here: nothing to draw
        self.assertEqual((v["via"], v["at"]), ("unplaced", None))   # pewpath.place's fact, not place_host's
        self.assertEqual(json.loads(self.get("/api/placement?q=nope")[2]), {})

    def test_metrics(self):
        code, headers, body = self.get("/metrics")
        self.assertEqual(code, 200)
        self.assertIn(b"pewpew_packets_total", body)
        self.assertTrue(headers["Content-Type"].startswith("text/plain"))

    def test_static_and_traversal(self):
        code, headers, body = self.get("/")
        self.assertEqual(code, 200)
        self.assertIn(b"pewpew", body)
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(self.get("/hits")[0], 200)
        self.assertEqual(self.get("/js/boot.js")[0], 200)
        self.assertEqual(self.get("/app.js")[0], 404)   # split into js/*.js
        for evil in ("/../server.py", "/%2e%2e/server.py", "/static/../../etc/passwd", "/nope.txt"):
            with self.subTest(path=evil):
                self.assertEqual(self.get(evil)[0], 404)


class LoopbackHostTest(HTTPTest):
    allowed_hosts = web.local_host_names("127.0.0.1")

    def test_rebound_hostnames_are_refused(self):
        self.assertEqual(self.get("/api/snapshot", {"Host": "evil.example"})[0], 421)
        self.assertEqual(self.get("/api/snapshot", {"Host": "evil.example:8765"})[0], 421)
        self.assertEqual(self.get("/api/snapshot", {"Host": "127.0.0.1.evil.example"})[0], 421)
        self.assertEqual(self.get("/api/providers", {"Host": "evil.example"})[0], 421)
        for ok in ("127.0.0.1:8765", "localhost", "LOCALHOST:8765", "[::1]:8765"):
            with self.subTest(host=ok):
                self.assertEqual(self.get("/api/snapshot", {"Host": ok})[0], 200)

    def test_only_loopback_binds_restrict_hosts(self):
        self.assertIsNone(web.local_host_names("0.0.0.0"))
        self.assertIsNone(web.local_host_names("192.0.2.10"))
        self.assertIn("localhost", web.local_host_names("localhost"))


class QuietServerTest(unittest.TestCase):
    def test_disconnects_are_silent_other_errors_are_not(self):
        import io
        from contextlib import redirect_stderr
        srv = web.QuietServer.__new__(web.QuietServer)
        for exc, loud in ((ConnectionResetError(54, "reset"), False), (BrokenPipeError(), False), (ValueError("bug"), True)):
            buf = io.StringIO()
            with redirect_stderr(buf):
                try:
                    raise exc
                except Exception:
                    srv.handle_error(None, ("127.0.0.1", 1))
            self.assertEqual(bool(buf.getvalue()), loud, exc)


class AuthServerTest(HTTPTest):
    auth = "admin:hunter2"

    def test_requires_basic_auth(self):
        code, headers, _ = self.get("/api/snapshot")
        self.assertEqual(code, 401)
        self.assertIn("Basic", headers["WWW-Authenticate"])
        bad = "Basic " + base64.b64encode(b"admin:wrong").decode()
        self.assertEqual(self.get("/api/snapshot", {"Authorization": bad})[0], 401)
        self.assertEqual(self.get("/api/snapshot", {"Authorization": "Basic !!!"})[0], 401)
        good = "Basic " + base64.b64encode(self.auth.encode()).decode()
        self.assertEqual(self.get("/api/snapshot", {"Authorization": good})[0], 200)
        self.assertEqual(self.get("/api/providers")[0], 401)
        self.assertEqual(self.get("/api/providers", {"Authorization": good})[0], 200)


class PewpathInfoTest(unittest.TestCase):
    def test_info_says_which_pewpath_runs(self):
        import pewpath
        i = cli.pewpath_info()
        self.assertEqual(i["version"], pewpath.__version__)
        self.assertEqual(i["path"], os.path.dirname(pewpath.__file__))
        self.assertIsInstance(i["published"], bool)


if __name__ == "__main__":
    unittest.main()


class RunsEndpointTest(HTTPTest):
    def test_stored_runs_newest_first_capped_with_a_few_fields_per_hop(self):
        for i in range(12):
            self.state.store.save_trace({"ip": "93.184.216.34", "started": 1000 + i, "finished": 1001 + i, "status": "done",
                                         "hops": [{"ttl": 1, "ip": "9.9.9.1", "rtt": 1.0 + i, "method": "udp", "name": "x", "geo": {"lat": 1}},
                                                  {"ttl": 2, "ip": "", "rtt": None}]})
        code, _, body = self.get("/api/runs?ip=93.184.216.34")
        d = json.loads(body)
        self.assertEqual(code, 200)
        self.assertEqual(len(d["runs"]), 10)
        self.assertEqual([r["started"] for r in d["runs"][:2]], [1011, 1010])
        self.assertEqual(d["runs"][0]["hops"][0], {"ttl": 1, "ip": "9.9.9.1", "rtt": 12.0, "method": "udp"})   # no name, no geo
        self.assertEqual(d["runs"][0]["hops"][1], {"ttl": 2})   # a silent hop keeps only its ttl

    def test_bad_and_unknown_addresses(self):
        self.assertEqual(self.get("/api/runs?ip=nope")[0], 400)
        code, _, body = self.get("/api/runs?ip=203.0.113.99")
        self.assertEqual((code, json.loads(body)["runs"]), (200, []))
