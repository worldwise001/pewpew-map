"""Shodan helpers, the automatic worker and the lookups path, with the network stubbed.
Only documentation addresses (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32) and example names."""
import os
import tempfile
import threading
import unittest
from collections import OrderedDict
from types import SimpleNamespace
from unittest import mock

from pewpew.geoip.geo import Geo
from pewpew.lookup import lookups, shodan
from pewpew.lookup import registry as lookup_registry
from pewpew.lookup.lookups import Lookups
from pewpew.store import Store

A, B, C = "192.0.2.10", "198.51.100.20", "203.0.113.30"
ANS = {"found": True, "ports": [53, 80, 443, 22, 25], "hostnames": ["WWW.Example.org", "ec2-192-0-2-10.compute-1.amazonaws.com", "mail.example.org"],
       "tags": ["cloud", "self-signed"], "cpes": ["cpe:/a:nginx:nginx:1.18.0", "cpe:2.3:a:isc:bind:9.16:*:*:*:*:*:*:*"],
       "vulns": ["CVE-2099-0001"]}


class PureTest(unittest.TestCase):
    def test_generic_ptr(self):
        g = shodan.is_generic_ptr
        self.assertTrue(g(A, "ec2-192-0-2-10.compute-1.amazonaws.com"))
        self.assertTrue(g(A, "192-0-2-10.example.net"))
        self.assertTrue(g(A, "10.2.0.192.in-addr.example.net"))                 # reversed octets
        self.assertTrue(g(A, "vm1.example.cloudapp.azure.com."))
        self.assertTrue(g("2001:db8::1234:5678", "host-12345678.example.net"))
        self.assertFalse(g(A, "www.example.org"))
        self.assertFalse(g(A, "ec2-198-51-100-20.example.org"))                  # another address: not this host's default
        self.assertFalse(g(A, ""))

    def test_registrable(self):
        self.assertEqual(shodan.registrable("a.b.example.org"), "example.org")
        self.assertEqual(shodan.registrable("www.example.co.uk"), "example.co.uk")

    def test_summarize(self):
        s = shodan.summarize(ANS, A)
        self.assertEqual(s["useful_names"], ["www.example.org", "mail.example.org"])   # the generic PTR is not an identity
        self.assertEqual(s["domains"], ["example.org"])
        self.assertEqual(s["service"], "example.org")
        self.assertEqual(s["products"], ["nginx 1.18.0", "isc bind 9.16"])
        self.assertIn("DNS server", s["summary"])
        self.assertIn("web: www.example.org", s["summary"])
        self.assertEqual(shodan.summarize({"found": False}), {})

    def test_summary_lines(self):
        f = lambda **kw: shodan.summarize({"found": True, **kw}, A)["summary"]
        self.assertEqual(f(ports=[22]), "SSH only")
        self.assertEqual(f(ports=[]), "no open ports seen")
        self.assertEqual(f(ports=[9999, 9998]), "2 open ports")
        self.assertEqual(f(ports=[443]), "web")
        self.assertEqual(f(ports=[3306]), "database")

    def test_no_dns_record_is_invented(self):
        s = shodan.summarize(ANS, A)
        self.assertFalse({"cname", "a", "records"} & set(s))

    def test_badges(self):
        labels = {b["label"]: b for b in shodan.badges(ANS, A)}
        self.assertIn("serves DNS", labels)
        self.assertIn("web: www.example.org", labels)
        self.assertIn("mail", labels)
        self.assertIn("1 CVE listed", labels)
        self.assertEqual(labels["1 CVE listed"]["tone"], "caution")
        self.assertTrue(all(b["kind"] == "shodan" and b["confidence"] == "low" and b["title"] for b in labels.values()))
        self.assertEqual(shodan.badges({"found": False}, A), [])
        self.assertEqual(shodan.best_name(ANS, A), "www.example.org")
        self.assertEqual(shodan.best_name({"found": True, "hostnames": ["ec2-192-0-2-10.compute-1.amazonaws.com"]}, A), "")


class FakeState:
    def __init__(self, hosts):
        self.lock = threading.Lock()
        self.hosts = {ip: SimpleNamespace(kind=kind, bytes_in=b, bytes_out=0, names=OrderedDict((n, True) for n in names),
                                          hostname="", hn_prio=0, shodan_name="") for ip, kind, b, names in hosts}
        self.applied = {}

    def apply_shodan_name(self, ip, name):
        self.applied[ip] = name


class WorkerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(os.path.join(self.tmp.name, "s.sqlite"))
        self.lk = Lookups(Geo(None, None), self.store, offline=False, shodan=True, shodan_auto=True)
        self.now = [1000.0]
        self.calls = []
        for p in (mock.patch.object(lookup_registry, "valid_ip", lambda ip: SimpleNamespace(is_global=True)),
                  mock.patch.object(shodan, "is_global", lambda ip: not ip.startswith("10.")),
                  mock.patch.object(lookups.ShodanGate, "wait", lambda: None),
                  mock.patch.object(lookup_registry, "_http_json", self.fake_http)):
            p.start()
            self.addCleanup(p.stop)
        self.reply = ANS

    def fake_http(self, url, *a, **kw):
        self.calls.append(url)
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply

    def worker(self, **kw):
        return shodan.AutoShodan(self.lk, clock=lambda: self.now[0], sleep=lambda s: None, **kw)

    def test_busiest_unknown_first_one_per_step_and_only_the_ip_is_sent(self):
        st = FakeState([(A, "remote", 10, []), (B, "remote", 500, ["ec2-198-51-100-20.compute-1.amazonaws.com"]),
                        (C, "remote", 900, ["www.example.org"]),          # has a useful name: skipped
                        ("10.1.2.3", "remote", 999, []),                  # not global: skipped
                        ("192.168.1.5", "local", 999, [])])
        w = self.worker()
        self.assertEqual(w.step(st), B)
        self.assertEqual(st.applied[B], "www.example.org")
        self.assertEqual(self.calls, [f"https://internetdb.shodan.io/{B}"])   # nothing but the address
        self.assertEqual(w.step(st), A)
        self.assertEqual(w.step(st), "")                                      # nothing left to ask about
        self.assertEqual(len(self.calls), 2)

    def test_hourly_budget_survives_a_restart_and_frees_after_an_hour(self):
        st = FakeState([(A, "remote", 3, []), (B, "remote", 2, []), (C, "remote", 1, [])])
        w = self.worker(per_hour=2)
        w.step(st), w.step(st)
        self.assertEqual(w.step(st), "")
        self.assertEqual(self.worker(per_hour=2).step(st), "")                # a new worker, same database
        self.assertEqual(len(self.calls), 2)
        self.now[0] += 3601
        self.assertEqual(self.worker(per_hour=2).step(st), C)

    def test_seven_day_dedupe_from_either_path(self):
        st = FakeState([(A, "remote", 3, [])])
        self.lk.shodan(A)                                                     # a click first
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.worker().step(st), "")                          # the click's answer is reused, and names the host
        self.assertEqual(st.applied[A], "www.example.org")
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.lk.shodan_peek(A, 7 * 86400)["origin"], "click")

    def test_error_pauses_the_whole_worker_with_growing_backoff(self):
        st = FakeState([(A, "remote", 3, []), (B, "remote", 2, [])])
        w = self.worker()
        self.reply = lookups.LookupError_("HTTP 429 Too Many Requests")
        self.assertEqual(w.step(st), A)
        self.assertEqual(w.step(st), "")                                      # paused: no second request
        self.assertEqual(len(self.calls), 1)
        self.now[0] += 301
        w.step(st)
        self.assertEqual(w.backoff, 1200.0)                                   # 300 -> 600 -> 1200
        self.assertEqual(w.status()["errors"], 2)

    def test_not_found_is_cached_not_retried(self):
        st = FakeState([(A, "remote", 3, [])])
        self.reply = None                                                     # InternetDB 404: nothing known
        w = self.worker()
        w.step(st)
        self.assertEqual(w.step(st), "")
        self.assertEqual(len(self.calls), 1)
        self.assertFalse(self.lk.shodan_peek(A, 86400)["found"])

    def test_never_without_both_flags_or_when_offline(self):
        self.assertFalse(Lookups(Geo(None, None), self.store, shodan=True).shodan_auto)
        self.assertFalse(Lookups(Geo(None, None), self.store, shodan=False, shodan_auto=True).shodan_auto)
        self.assertFalse(Lookups(Geo(None, None), self.store, offline=True, shodan=True, shodan_auto=True).shodan_auto)
        self.assertIsNone(Lookups(Geo(None, None), self.store, shodan=False).shodan_peek(A, 86400))


class RefusalTest(unittest.TestCase):
    def test_non_global_is_refused_without_a_request(self):
        with tempfile.TemporaryDirectory() as d:
            lk = Lookups(Geo(None, None), Store(os.path.join(d, "s.sqlite")), shodan=True)
            with mock.patch.object(lookup_registry, "_http_json") as http:
                for ip in ("192.168.1.5", "10.0.0.1", "127.0.0.1", "100.64.0.1", "192.0.2.1", "2001:db8::1", "bogus"):
                    self.assertIn("public", lk.shodan(ip)["error"], ip)
                http.assert_not_called()


if __name__ == "__main__":
    unittest.main()
