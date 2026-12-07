import os
import tempfile
import unittest

from pewpew import ipinfo
from pewpew.geo import MMDB, Geo
from pewpew.ipinfo import IpinfoApi, RateLimited, Rejected, eligible, parse
from pewpew.store import Store
from tests.helpers import build_mmdb, city

PUBLIC = "93.184.216.34"   # a real public address, not anycast (the documentation ranges are not "global")
FLAT = {"ip": PUBLIC, "city": "Springfield", "region": "Exampleshire", "country": "XL", "loc": "50.25,8.5",
        "org": "AS64500 Example Net", "postal": "00000", "timezone": "Etc/UTC"}


class Clock:
    t = 1_800_000_000.0

    def __call__(self):
        return self.t


class Fetch:
    def __init__(self, *answers):
        self.answers, self.calls, self.tokens = list(answers), [], []

    def __call__(self, ip, token):
        self.calls.append(ip)
        self.tokens.append(token)
        a = self.answers.pop(0) if self.answers else FLAT
        if isinstance(a, type) and issubclass(a, Exception):
            raise a
        return a


class ParseTest(unittest.TestCase):
    def test_flat_and_nested_answers(self):
        r = parse(FLAT)
        self.assertEqual((r["location"], r["city"]["names"]["en"], r["country"]["iso_code"]),
                         ({"latitude": 50.25, "longitude": 8.5}, "Springfield", "XL"))
        r = parse({"city": "Town", "geo": {"latitude": 1.0, "longitude": 2.0, "country_code": "XL", "radius": 12}})
        self.assertEqual((r["location"]["accuracy_radius"], r["country"]["iso_code"]), (12, "XL"))

    def test_no_location_is_empty(self):
        for js in ({"ip": PUBLIC, "bogon": True}, {"ip": PUBLIC, "country": "XL"}, {"loc": "garbage"}, [], None):
            self.assertEqual(parse(js), {}, js)

    def test_only_public_unicast_addresses_are_eligible(self):
        for ip in ("10.0.0.1", "192.168.1.5", "127.0.0.1", "169.254.1.1", "100.64.0.1", "224.0.0.251", "fe80::1", "::1", "ff02::1", "x"):
            self.assertFalse(eligible(ip), ip)
        self.assertTrue(eligible(PUBLIC))
        self.assertTrue(eligible("2606:4700:4700::1111"))


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(os.path.join(self.tmp.name, "s.sqlite"))
        self.clock, self.logs, self.got = Clock(), [], []

    def api(self, *answers, **kw):
        self.fetch = Fetch(*answers)
        return IpinfoApi(self.store, "YOUR_TOKEN", fetch=self.fetch, clock=self.clock, log=self.logs.append,
                         on_result=self.got.append, **kw)

    def drain(self, a):
        while a.work_one():
            pass

    def test_ask_once_cache_the_answer_and_say_so(self):
        a = self.api()
        self.assertIsNone(a.fill(PUBLIC))                 # unknown: queued
        self.assertFalse(a.request(PUBLIC))               # not queued twice
        self.drain(a)
        self.assertEqual((self.fetch.calls, self.got), ([PUBLIC], [PUBLIC]))
        self.assertEqual(a.fill(PUBLIC)["location"]["latitude"], 50.25)
        self.assertEqual(a.describe(), "ipinfo api (1 cached)")
        self.assertFalse(a.pending)
        self.assertEqual(a.used_today(), 1)

    def test_negative_answers_are_cached_too(self):
        a = self.api({"bogon": True})
        a.fill(PUBLIC)
        self.drain(a)
        self.assertIsNone(a.fill(PUBLIC))
        self.assertEqual((a.cached(PUBLIC), len(self.fetch.calls)), ({}, 1))   # asked once, and "no location" remembered

    def test_the_cache_expires_after_thirty_days(self):
        a = self.api()
        a.fill(PUBLIC)
        self.drain(a)
        self.store.db.execute("UPDATE cache SET fetched = fetched - ? WHERE kind = 'ipinfo'", (31 * 86400,))
        self.assertIsNone(a.cached(PUBLIC))

    def test_private_and_own_addresses_are_never_sent(self):
        a = self.api(skip=lambda ip: ip == "8.8.8.8")
        for ip in ("10.1.1.1", "192.168.0.9", "100.64.0.2", "224.0.0.1", "8.8.8.8", "not-an-ip"):
            self.assertFalse(a.request(ip), ip)
        self.assertEqual(self.fetch.calls, [])

    def test_daily_cap_is_hard_and_resets_the_next_day(self):
        a = self.api(daily_cap=2)
        for ip in ("8.8.4.4", "8.8.8.8", "1.1.1.1"):
            a.request(ip)
        self.drain(a)
        self.assertEqual(len(self.fetch.calls), 2)
        self.assertEqual(sum("daily cap" in m for m in self.logs), 1)
        self.assertEqual(len(a.pending), 1)                # the third waits
        self.clock.t += 86400 + 700
        self.drain(a)
        self.assertEqual(len(self.fetch.calls), 3)

    def test_rate_limit_backs_off_and_retries_later(self):
        a = self.api(RateLimited)
        a.request(PUBLIC)
        self.drain(a)                                       # the 429 puts it back and blocks
        self.assertEqual(len(self.fetch.calls), 1)
        self.assertEqual(a.blocked_until, self.clock.t + ipinfo.BACKOFF_MIN)
        self.drain(a)
        self.assertEqual(len(self.fetch.calls), 1)          # still blocked: no new request
        self.clock.t += ipinfo.BACKOFF_MIN + 1
        self.drain(a)
        self.assertEqual((len(self.fetch.calls), self.got), (2, [PUBLIC]))
        self.assertEqual(a.backoff, ipinfo.BACKOFF_MIN)     # a good answer resets the backoff

    def test_errors_give_up_after_a_few_tries_without_caching(self):
        a = self.api(OSError, OSError, OSError)
        a.request(PUBLIC)
        for _ in range(ipinfo.TRIES):
            self.clock.t += ipinfo.BACKOFF_MAX + 1
            self.drain(a)
        self.assertEqual(len(self.fetch.calls), 3)
        self.assertIsNone(a.cached(PUBLIC))
        self.assertFalse(a.pending)

    def test_a_refused_token_turns_it_off_and_nothing_logs_the_token(self):
        a = self.api(Rejected)
        a.request(PUBLIC)
        self.drain(a)
        self.assertTrue(a.disabled)
        self.assertFalse(a.request("8.8.8.8"))
        self.assertNotIn("YOUR_TOKEN", " ".join(self.logs) + repr(a) + a.describe())
        self.assertEqual(self.fetch.tokens, ["YOUR_TOKEN"])
        rows = self.store.db.execute("SELECT kind, key, value FROM cache").fetchall()
        self.assertNotIn("YOUR_TOKEN", repr(rows))

    def test_the_token_is_not_in_the_url_or_errors_of_the_real_fetch(self):
        import urllib.error
        from unittest import mock
        seen = {}

        def fake_open(req, timeout):
            seen["url"], seen["auth"] = req.full_url, req.get_header("Authorization")
            raise urllib.error.URLError("boom")
        with mock.patch("urllib.request.urlopen", fake_open):
            with self.assertRaises(OSError) as cm:
                ipinfo.http_fetch(PUBLIC, "YOUR_TOKEN")
        self.assertNotIn("YOUR_TOKEN", seen["url"])
        self.assertEqual(seen["auth"], "Bearer YOUR_TOKEN")
        self.assertNotIn("YOUR_TOKEN", str(cm.exception))
        self.assertEqual(seen["url"], f"https://ipinfo.io/{PUBLIC}/json")


class GeoWithApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(os.path.join(self.tmp.name, "s.sqlite"))

    def test_gap_filled_from_the_api_and_the_source_is_named(self):
        g = Geo(None)
        api = IpinfoApi(self.store, "YOUR_TOKEN", fetch=Fetch(), clock=Clock(), log=lambda m: None, on_result=lambda ip: g.cache.pop(ip, None))
        g.api = api
        self.assertNotIn("lat", g.lookup(PUBLIC))           # nothing yet: asked for
        self.assertEqual(api.q.qsize(), 1)
        api.work_one()                                       # the answer lands and clears the cached placement
        r = g.lookup(PUBLIC)
        self.assertEqual((r["lat"], r["lon"], r["city"], r["cc"], r["loc_src"]), (50.25, 8.5, "Springfield", "XL", "ipinfo"))
        self.assertEqual(r["geo_votes"][0]["db"], "ipinfo api")
        self.assertIn("ipinfo api (1 cached)", g.describe())

    def test_a_host_a_database_already_places_is_not_sent(self):
        db = MMDB(build_mmdb(os.path.join(self.tmp.name, "c.mmdb"), [("93.184.216.0/24", city(1, 2, "XL", "Exampleland", "Town", 20))]))
        g = Geo(db)
        g.api = IpinfoApi(self.store, "YOUR_TOKEN", fetch=Fetch(), clock=Clock(), log=lambda m: None)
        self.assertEqual(g.lookup(PUBLIC)["city"], "Town")
        self.assertEqual(g.api.q.qsize(), 0)

    def test_hints_cdn_and_anycast_hosts_are_not_sent(self):
        g = Geo(None)
        g.api = IpinfoApi(self.store, "YOUR_TOKEN", fetch=Fetch(), clock=Clock(), log=lambda m: None)
        g.lookup("1.1.1.1")                                  # a well-known anycast resolver
        self.assertEqual(g.api.q.qsize(), 0)


if __name__ == "__main__":
    unittest.main()
