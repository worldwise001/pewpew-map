import calendar
import os
import tempfile
import unittest
from unittest import mock

from pewpew.geoip import ipinfo
from pewpew.geoip.geo import MMDB, Geo
from pewpew.geoip.ipinfo import IpinfoApi, IpinfoCache, RateLimited, Rejected, eligible, parse, stated_network
from tests.helpers import build_mmdb, city

PUBLIC = "93.184.216.34"     # a real public address that is not anycast (the documentation ranges are not "global")
FLAT = {"ip": PUBLIC, "city": "Springfield", "region": "Exampleshire", "country": "XL", "loc": "50.25,8.5",
        "org": "AS64500 Example Net", "postal": "00000", "timezone": "Etc/UTC"}
SENTINEL = "SENTINEL-NOT-A-REAL-TOKEN"
DEC1 = calendar.timegm((2026, 12, 1, 12, 0, 0))


class Clock:
    def __init__(self, t=DEC1):
        self.t = t

    def __call__(self):
        return self.t


class Fetch:
    def __init__(self, *answers):
        self.answers, self.calls, self.tokens = list(answers), [], []

    def __call__(self, ip, token):
        self.calls.append(ip)
        self.tokens.append(token)
        a = self.answers.pop(0) if self.answers else {**FLAT, "ip": ip}
        if isinstance(a, type) and issubclass(a, Exception):
            raise a
        if isinstance(a, Exception):
            raise a
        return a


class ParseTest(unittest.TestCase):
    def test_flat_and_nested_answers(self):
        r = parse(FLAT)
        self.assertEqual(r["subdivisions"], [{"iso_code": "", "names": {"en": "Exampleshire"}}])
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

    def test_stated_network_is_trusted_only_when_it_holds_the_address_and_is_not_absurd(self):
        self.assertEqual(str(stated_network({"network": "93.184.216.0/24"}, PUBLIC)), "93.184.216.0/24")
        self.assertEqual(str(stated_network({"range": "93.184.216.0/22"}, PUBLIC)), "93.184.216.0/22")
        for js in ({}, {"network": "93.184.0.0/8"}, {"network": "8.8.8.0/24"}, {"network": "nonsense"}, {"network": "2001:db8::/48"}):
            self.assertEqual(str(stated_network(js, PUBLIC)), PUBLIC + "/32", js)
        self.assertEqual(str(stated_network({"network": "2606:4700::/32"}, "2606:4700:4700::1111")), "2606:4700::/32")


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.c = IpinfoCache(":memory:", clock=self.clock)

    def test_a_stated_network_answers_for_its_neighbours(self):
        self.c.put(PUBLIC, {**FLAT, "network": "93.184.216.0/24"})
        self.assertEqual(self.c.get("93.184.216.200")["rec"]["city"]["names"]["en"], "Springfield")
        self.assertIsNone(self.c.get("93.184.217.1"))
        self.assertEqual(self.c.count(), 1)

    def test_without_a_network_the_answer_is_for_one_address(self):
        self.c.put(PUBLIC, FLAT)
        self.assertIsNotNone(self.c.get(PUBLIC))
        self.assertIsNone(self.c.get("93.184.216.35"))

    def test_the_longest_covering_prefix_wins(self):
        self.c.put(PUBLIC, {**FLAT, "network": "93.184.216.0/22", "city": "Wide"})
        self.c.put(PUBLIC, {**FLAT, "network": "93.184.216.0/24", "city": "Narrow"})
        self.assertEqual(self.c.get(PUBLIC)["rec"]["city"]["names"]["en"], "Narrow")
        self.assertEqual(self.c.get("93.184.218.1")["rec"]["city"]["names"]["en"], "Wide")

    def test_ipv6_prefixes(self):
        self.c.put("2606:4700:4700::1111", {"loc": "1.0,2.0", "country": "XL", "network": "2606:4700:4700::/48"})
        self.assertIsNotNone(self.c.get("2606:4700:4700::2222"))
        self.assertIsNone(self.c.get("2606:4700:4701::1"))
        self.assertIsNone(self.c.get(PUBLIC))        # a v4 address never matches a v6 row

    def test_negative_answers_are_kept_and_say_so(self):
        self.c.put(PUBLIC, {"ip": PUBLIC, "bogon": True})
        a = self.c.get(PUBLIC)
        self.assertEqual((a["neg"], a["rec"]), (True, {}))

    def test_ttl_expiry_and_a_changed_ttl(self):
        self.c.put(PUBLIC, FLAT)
        self.clock.t += 29 * 86400
        self.assertIsNotNone(self.c.get(PUBLIC, ipinfo.TTL))
        self.clock.t += 2 * 86400
        self.assertIsNone(self.c.get(PUBLIC, ipinfo.TTL))
        self.assertIsNotNone(self.c.get(PUBLIC, 90 * 86400))   # the same row, under a longer setting

    def test_the_whole_response_is_kept(self):
        self.c.put(PUBLIC, {**FLAT, "hostname": "h.example", "privacy": {"vpn": False}})
        raw = self.c.get(PUBLIC)["raw"]
        self.assertEqual((raw["org"], raw["hostname"], raw["privacy"]), ("AS64500 Example Net", "h.example", {"vpn": False}))

    def test_it_survives_a_restart_as_its_own_file(self):
        with tempfile.TemporaryDirectory() as d:
            path = ipinfo.default_cache_path(os.path.join(d, "pewpew.sqlite"))
            self.assertEqual(os.path.basename(path), "ipinfo-cache.sqlite")
            IpinfoCache(path, clock=self.clock).put(PUBLIC, FLAT)
            self.assertIsNotNone(IpinfoCache(path, clock=self.clock).get(PUBLIC))
        self.assertEqual(ipinfo.default_cache_path(":memory:"), ":memory:")

    def test_budget_pacing_and_ceiling(self):
        # 1000/month -> ceiling 950; December has 31 days -> day one may use ceil(950/31) = 31
        self.assertEqual([self.c.spend(1000) for _ in range(32)], ["ok"] * 31 + ["day"])
        self.clock.t += 86400                       # day two: (950 - 31) / 30 -> 31 more
        self.assertEqual([self.c.spend(1000) for _ in range(32)], ["ok"] * 31 + ["day"])
        self.assertEqual(self.c.used("2026-12"), 62)
        tiny = IpinfoCache(":memory:", clock=self.clock)
        self.assertEqual([tiny.spend(20) for _ in range(20)].count("ok"), 1)   # ceiling 19 over 30 days left: one a day...
        for p in ("2026-12",):
            tiny.db.execute("UPDATE used SET n = 19 WHERE period = ?", (p,))
        tiny.db.execute("DELETE FROM used WHERE length(period) = 10")
        self.assertEqual(tiny.spend(20), "month")     # ...and the ceiling is a hard stop

    def test_a_quiet_day_leaves_more_for_the_rest(self):
        self.c.spend(1000)
        self.clock.t += 5 * 86400                     # day six: 949 left over 26 days -> 37
        self.assertEqual([self.c.spend(1000) for _ in range(38)].count("ok"), 37)

    def test_month_rollover_starts_a_fresh_count(self):
        while self.c.spend(1000) == "ok":
            pass
        self.assertEqual(self.c.used("2026-12"), 31)
        self.clock.t = calendar.timegm((2027, 1, 1, 0, 5, 0))
        self.assertEqual(self.c.spend(1000), "ok")
        self.assertEqual((self.c.used("2027-01"), self.c.used("2026-12")), (1, 31))
        self.assertEqual(self.c.next_month(), calendar.timegm((2027, 2, 1, 0, 0, 0)))
        self.clock.t = calendar.timegm((2026, 12, 31, 23, 0, 0))
        self.assertEqual(self.c.next_month(), calendar.timegm((2027, 1, 1, 0, 0, 0)))


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.clock, self.logs, self.got = Clock(), [], []
        self.cache = IpinfoCache(":memory:", clock=self.clock)

    def api(self, *answers, **kw):
        self.fetch = Fetch(*answers)
        kw.setdefault("monthly_limit", 150000)
        return IpinfoApi(self.cache, SENTINEL, fetch=self.fetch, clock=self.clock, log=self.logs.append, on_result=self.got.append, **kw)

    def drain(self, a):
        while a.work_one():
            pass

    def test_ask_once_cache_the_answer_and_count_it(self):
        a = self.api()
        self.assertIsNone(a.fill(PUBLIC))                 # unknown: queued
        self.assertFalse(a.request(PUBLIC))               # not queued twice
        self.drain(a)
        self.assertEqual((self.fetch.calls, self.got), ([PUBLIC], [PUBLIC]))
        self.assertEqual(a.fill(PUBLIC)["location"]["latitude"], 50.25)
        s = a.status()
        self.assertEqual((s["used"], s["limit"], s["ceiling"], s["cached"], s["hit_rate"], s["today"]), (1, 150000, 142500, 1, 0.5, 1))
        self.assertEqual(a.describe(), "ipinfo api (1 cached)")
        self.assertIn("1 of 150,000 requests this month", a.summary())

    def test_a_prefix_answer_saves_the_neighbours_a_request(self):
        a = self.api({**FLAT, "network": "93.184.216.0/24"})
        a.fill(PUBLIC)
        self.drain(a)
        a.fill("93.184.216.99")
        self.assertEqual((len(self.fetch.calls), a.q.__len__()), (1, 0))

    def test_negative_answers_are_not_asked_twice(self):
        a = self.api({"bogon": True})
        a.fill(PUBLIC)
        self.drain(a)
        self.assertIsNone(a.fill(PUBLIC))
        self.assertEqual(len(self.fetch.calls), 1)
        self.assertTrue(self.cache.get(PUBLIC)["neg"])

    def test_an_expired_answer_is_asked_again(self):
        a = self.api(ttl=86400)
        a.fill(PUBLIC)
        self.drain(a)
        self.clock.t += 2 * 86400
        a.fill(PUBLIC)
        self.drain(a)
        self.assertEqual(len(self.fetch.calls), 2)

    def test_newest_address_is_asked_first(self):
        a = self.api()
        for ip in ("93.184.216.1", "93.184.216.2", "93.184.216.3"):
            a.request(ip)
        self.drain(a)
        self.assertEqual(self.fetch.calls, ["93.184.216.3", "93.184.216.2", "93.184.216.1"])

    def test_the_queue_is_bounded_and_forgets_its_oldest(self):
        a = self.api()
        with mock.patch.object(ipinfo, "QUEUE_MAX", 2):
            a = IpinfoApi(self.cache, SENTINEL, fetch=self.fetch, clock=self.clock, log=self.logs.append)
        for ip in ("93.184.216.1", "93.184.216.2", "93.184.216.3"):
            a.request(ip)
        self.assertEqual(len(a.q), 2)
        self.assertNotIn("93.184.216.1", a.pending)

    def test_private_and_own_addresses_are_never_sent(self):
        a = self.api(skip=lambda ip: ip == "93.184.216.9")
        for ip in ("10.1.1.1", "192.168.0.9", "100.64.0.2", "224.0.0.1", "93.184.216.9", "not-an-ip"):
            self.assertFalse(a.request(ip), ip)
        self.assertEqual(self.fetch.calls, [])

    def test_the_daily_share_holds_requests_until_tomorrow(self):
        a = self.api(monthly_limit=1000)                  # 31 a day in December
        for i in range(40):
            a.request(f"93.184.216.{i + 1}")
        self.drain(a)
        self.assertEqual(len(self.fetch.calls), 31)
        self.assertTrue(any("budget for today" in m for m in self.logs))
        self.assertEqual(len(a.pending), 9)
        self.clock.t += 86400 + 1
        self.drain(a)
        self.assertEqual(len(self.fetch.calls), 40)

    def test_the_monthly_ceiling_stops_requests_until_next_month(self):
        a = self.api(monthly_limit=100)                   # ceiling 95
        self.cache.db.execute("INSERT INTO used (period, n) VALUES ('2026-12', 95)")
        a.request(PUBLIC)
        self.drain(a)
        self.assertEqual(self.fetch.calls, [])
        self.assertTrue(any("monthly budget" in m for m in self.logs))
        self.clock.t = calendar.timegm((2027, 1, 1, 1, 0, 0))
        self.drain(a)
        self.assertEqual(self.fetch.calls, [PUBLIC])

    def test_a_429_stops_everything_until_the_next_month_even_after_a_restart(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "ipinfo-cache.sqlite")
            cache = IpinfoCache(path, clock=self.clock)
            a = IpinfoApi(cache, SENTINEL, fetch=Fetch(RateLimited), clock=self.clock, log=self.logs.append)
            a.request(PUBLIC)
            self.drain(a)
            self.assertEqual(len(a.fetch.calls), 1)
            self.assertTrue(any("429" in m for m in self.logs))
            self.assertIsNotNone(a.status()["paused_until"])
            again = IpinfoApi(IpinfoCache(path, clock=self.clock), SENTINEL, fetch=Fetch(), clock=self.clock, log=self.logs.append)
            again.request("93.184.216.7")
            self.drain(again)
            self.assertEqual(again.fetch.calls, [])               # a new process still holds off
            self.clock.t = calendar.timegm((2027, 1, 1, 0, 1, 0))
            self.drain(again)
            self.assertEqual(again.fetch.calls, ["93.184.216.7"])

    def test_errors_back_off_then_give_up_without_caching(self):
        a = self.api(OSError("x"), OSError("x"), OSError("x"))
        a.request(PUBLIC)
        for _ in range(ipinfo.TRIES):
            self.clock.t += ipinfo.BACKOFF_MAX + 1
            self.drain(a)
        self.assertEqual(len(self.fetch.calls), 3)
        self.assertIsNone(self.cache.get(PUBLIC))
        self.assertFalse(a.pending)

    def test_a_refused_token_turns_it_off(self):
        a = self.api(Rejected)
        a.request(PUBLIC)
        self.drain(a)
        self.assertEqual(a.status()["off"], "token refused")
        self.assertFalse(a.request("93.184.216.8"))

    # ---- the token is a secret
    def test_the_token_never_appears_in_logs_status_repr_or_the_cache(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "ipinfo-cache.sqlite")
            cache = IpinfoCache(path, clock=self.clock)
            leaky = Exception(f"GET https://ipinfo.io/{PUBLIC}/json Authorization: Bearer {SENTINEL}")
            a = IpinfoApi(cache, SENTINEL, fetch=Fetch(leaky, FLAT, Rejected), clock=self.clock, log=self.logs.append)
            for ip in (PUBLIC, "93.184.216.2", "93.184.216.3"):
                a.request(ip)
            for _ in range(4):
                self.clock.t += ipinfo.BACKOFF_MAX + 1
                self.drain(a)
            a.log(f"a message that carries {SENTINEL} by mistake")
            text = " ".join(self.logs) + repr(a) + str(a.status()) + a.summary() + a.describe()
            self.assertNotIn(SENTINEL, text)
            self.assertIn("[token]", " ".join(self.logs))
            cache.db.close()
            blob = b""
            for f in os.listdir(d):
                with open(os.path.join(d, f), "rb") as fh:
                    blob += fh.read()
            self.assertNotIn(SENTINEL.encode(), blob)

    def test_the_real_fetch_sends_the_token_in_a_header_and_leaks_nothing_on_failure(self):
        import urllib.error
        seen = {}

        def fail_with(exc):
            def fake_open(req, timeout):
                seen["url"], seen["auth"] = req.full_url, req.get_header("Authorization")
                raise exc
            return fake_open
        for exc in (urllib.error.URLError(f"boom {SENTINEL}"), TimeoutError(SENTINEL), ConnectionResetError(SENTINEL),
                    urllib.error.HTTPError(f"https://x/?token={SENTINEL}", 500, SENTINEL, {}, None)):
            with mock.patch("urllib.request.urlopen", fail_with(exc)), self.assertRaises(OSError) as cm:
                ipinfo.http_fetch(PUBLIC, SENTINEL)
            self.assertNotIn(SENTINEL, str(cm.exception) + repr(cm.exception))
            self.assertIsNone(cm.exception.__cause__)
        self.assertNotIn(SENTINEL, seen["url"])
        self.assertEqual(seen["auth"], f"Bearer {SENTINEL}")
        self.assertEqual(seen["url"], f"https://ipinfo.io/{PUBLIC}/json")
        for code, kind in ((401, Rejected), (403, Rejected), (429, RateLimited)):
            err = urllib.error.HTTPError("https://x", code, "m", {}, None)
            with mock.patch("urllib.request.urlopen", fail_with(err)), self.assertRaises(kind):
                ipinfo.http_fetch(PUBLIC, SENTINEL)
        with mock.patch("urllib.request.urlopen", fail_with(urllib.error.HTTPError("https://x", 404, "m", {}, None))):
            self.assertEqual(ipinfo.http_fetch(PUBLIC, SENTINEL), {"bogon": True})


class GeoWithApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.clock = Clock()
        self.cache = IpinfoCache(":memory:", clock=self.clock)

    def geo(self, db=None, answer=None, order="fresh"):
        g = Geo(db, clock=self.clock, order=order)
        g.api = IpinfoApi(self.cache, SENTINEL, fetch=Fetch(answer or FLAT), clock=self.clock, log=lambda m: None, on_result=g.forget)
        return g

    def fresh_cache(self):
        self.cache = IpinfoCache(":memory:", clock=self.clock)

    def local(self, lat, lon, cty, age_days=10):
        return MMDB(build_mmdb(os.path.join(self.tmp.name, "c.mmdb"), [("93.184.216.0/24", city(lat, lon, "XL", "Exampleland", cty, 20))],
                               build_epoch=int(DEC1 - age_days * 86400)))

    def test_with_no_local_city_the_api_sets_the_place_and_is_named(self):
        g = self.geo()
        self.assertNotIn("lat", g.lookup(PUBLIC))           # nothing yet: asked for
        self.assertEqual(len(g.api.q), 1)
        g.api.work_one()                                     # the answer lands and clears the cached placement
        r = g.lookup(PUBLIC)
        self.assertEqual((r["lat"], r["lon"], r["city"], r["cc"], r["loc_src"]), (50.25, 8.5, "Springfield", "XL", "ipinfo"))
        self.assertEqual((r["geo_votes"][0]["db"], r["geo_votes"][0]["label"]), ("ipinfo api", "IPinfo (live, today)"))
        self.assertEqual(r["geo_fix"], "IPinfo (live, today)")
        self.assertIn("ipinfo api (1 cached), live", g.describe())

    def test_a_fresh_live_answer_outranks_a_fresh_file_which_still_votes(self):
        g = self.geo(self.local(50.3, 8.6, "Town"))          # ~10 km from the API's answer: agrees
        g.lookup(PUBLIC)
        g.api.work_one()
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r["loc_src"], r["radius"]), ("Springfield", "ipinfo", 25))   # IPinfo gave none: the city default
        self.assertEqual([v["db"] for v in r["geo_votes"]], ["ipinfo api", "c.mmdb"])

    def test_the_record_is_all_one_source_the_chosen_one(self):
        # IPinfo says Toronto (no radius); GeoLite2, 19 km away, says Exampleton with 100 km: none of Exampleton leaks in
        g = self.geo(self.local(43.65, -79.62, "Exampleton"),
                     answer={"city": "Toronto", "region": "Ontario", "country": "CA", "loc": "43.65,-79.38"})
        g.lookup(PUBLIC)
        g.api.work_one()
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r["lat"], r["lon"], r["radius"], r["geo_src_name"], r["geo_fix"]),
                         ("Toronto", 43.65, -79.38, 25, "IPinfo API", "IPinfo (live, today)"))
        self.assertIs(r["radius_assumed"], True)
        chosen = next(v for v in r["geo_votes"] if v["chosen"])
        self.assertEqual((chosen["city"], chosen["radius"], chosen.get("radius_assumed")), ("Toronto", 25, True))
        other = next(v for v in r["geo_votes"] if not v["chosen"])
        self.assertEqual((other["city"], other["radius"], "radius_assumed" in other), ("Exampleton", 20, False))

    def test_a_chosen_source_without_a_city_does_not_borrow_the_files(self):
        g = self.geo(self.local(43.65, -79.62, "Exampleton"), answer={"loc": "43.65,-79.38", "country": "CA"})
        g.lookup(PUBLIC)
        g.api.work_one()
        r = g.lookup(PUBLIC)
        self.assertNotIn("city", r)                       # no city of IPinfo's own: none shown, not Exampleton
        self.assertEqual((r["radius"], r["cc"]), (100, "CA"))

    def test_order_file_keeps_the_files_first_and_the_api_a_vote(self):
        g = self.geo(self.local(50.3, 8.6, "Town"), order="file")
        g.lookup(PUBLIC)
        g.api.work_one()
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r.get("loc_src"), r["radius"]), ("Town", None, 20))
        self.assertEqual([v["db"] for v in r["geo_votes"]], ["c.mmdb", "ipinfo api"])
        g = self.geo(self.local(50.3, 8.6, "Town"), order="api")
        g.lookup(PUBLIC)
        g.api.work_one()
        self.assertEqual(g.lookup(PUBLIC)["city"], "Springfield")

    def test_a_fresh_live_answer_is_not_blurred_by_a_file_that_disagrees(self):
        g = self.geo(self.local(40.7, -74.0, "Elsewhere"))   # an ocean from the API's answer, both fresh
        g.lookup(PUBLIC)
        g.api.work_one()
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r["radius"]), ("Springfield", 25))      # city-level, not continental
        self.assertGreater(r["geo_disagree_km"], 5000)                       # the disagreement stays visible
        self.assertEqual([v["chosen"] for v in r["geo_votes"]], [True, False])

    def test_the_api_radius_is_kept_when_it_gives_one(self):
        g = self.geo(answer={"city": "Town", "geo": {"latitude": 50.0, "longitude": 8.0, "country_code": "XL", "radius": 7}})
        g.lookup(PUBLIC)
        g.api.work_one()
        self.assertEqual(g.lookup(PUBLIC)["radius"], 7)
        self.fresh_cache()
        g2 = self.geo(answer={"loc": "50.0,8.0", "country": "XL"})           # no city in the answer: an area, not a city
        g2.lookup(PUBLIC)
        g2.api.work_one()
        self.assertEqual(g2.lookup(PUBLIC)["radius"], 100)

    def test_files_that_disagree_still_widen_when_there_is_no_api_answer(self):
        a = self.local(50.3, 8.6, "A")
        b = MMDB(build_mmdb(os.path.join(self.tmp.name, "b.mmdb"), [("93.184.216.0/24", city(40.7, -74.0, "XL", "Exampleland", "B", 20))],
                            build_epoch=int(DEC1 - 5 * 86400)))
        r = Geo([a, b], clock=self.clock).lookup(PUBLIC)
        self.assertGreaterEqual(r["radius"], 500)
        self.assertEqual(r["geo_disagree_km"], int(r["radius"]))

    def test_a_stale_api_answer_does_not_get_the_fresh_answer_treatment(self):
        class Stale:
            ttl = 30 * 86400

            def answer(self, ip):
                rec = parse(FLAT)
                return {"rec": rec, "fetched": DEC1 - 35 * 86400}      # past its TTL: weighs under a new file

        g = Geo(self.local(40.7, -74.0, "Elsewhere"), clock=self.clock)
        g.api = Stale()
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r["geo_votes"][0]["source"]), ("Elsewhere", "GeoLite2-City"))   # the file outranks it
        self.assertGreaterEqual(r["radius"], 500)                                                  # and the disagreement widens

    # ---- no API answer: the files decide exactly as before, and the host is placed again when one arrives
    def files_only(self):
        return Geo(self.local(50.3, 8.6, "Town"), clock=self.clock).lookup(PUBLIC)

    def test_every_way_of_having_no_api_answer_leaves_the_files_in_charge(self):
        base = self.files_only()
        self.assertEqual((base["city"], base["radius"], base["geo_src_kind"]), ("Town", 20, "file"))
        # 1. pending: asked for, nothing back yet
        g = self.geo(self.local(50.3, 8.6, "Town"))
        self.assertEqual({k: v for k, v in g.lookup(PUBLIC).items() if k != "geo_votes"}, {k: v for k, v in base.items() if k != "geo_votes"})
        self.assertEqual(len(g.api.q), 1)
        # 2. a negative answer: no location
        self.fresh_cache()
        g = self.geo(self.local(50.3, 8.6, "Town"), answer={"bogon": True})
        g.lookup(PUBLIC)
        g.api.work_one()
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r["radius"], r["geo_src_kind"], len(r["geo_votes"])), ("Town", 20, "file", 1))
        # 3. a 429: nothing is fetched, the cache stays empty, the file stands
        self.fresh_cache()
        g = self.geo(self.local(50.3, 8.6, "Town"), answer=RateLimited)
        g.lookup(PUBLIC)
        g.api.work_one()
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r["radius"], g.api.status()["paused_until"] is not None), ("Town", 20, True))
        self.fresh_cache()
        # 4. budget used up
        g = self.geo(self.local(50.3, 8.6, "Town"))
        g.api.monthly_limit = 100
        self.cache.db.execute("INSERT INTO used (period, n) VALUES ('2026-12', 95)")
        g.lookup(PUBLIC)
        g.api.work_one()
        self.assertEqual(g.lookup(PUBLIC)["city"], "Town")
        self.assertIsNone(g.api.cached(PUBLIC))
        # 5. no token at all: no API object
        self.assertIsNone(Geo(self.local(50.3, 8.6, "Town"), clock=self.clock).api)

    def test_the_host_is_placed_again_when_the_answer_arrives(self):
        g = self.geo(self.local(50.3, 8.6, "Town"))
        self.assertEqual(g.lookup(PUBLIC)["city"], "Town")                                 # the files decide meanwhile
        g.api.work_one()                                                                   # on_result forgets the cached placement
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r["geo_src_name"], r["geo_src_kind"]), ("Springfield", "IPinfo API", "live"))



    def test_a_stale_file_that_disagrees_loses(self):
        g = self.geo(self.local(40.7, -74.0, "Elsewhere", age_days=800))
        g.lookup(PUBLIC)
        g.api.work_one()
        r = g.lookup(PUBLIC)
        self.assertEqual((r["city"], r["radius"]), ("Springfield", 25))   # it did not make the place imprecise
        self.assertEqual([v["db"] for v in r["geo_votes"]], ["ipinfo api", "c.mmdb"])   # but it is still listed
        self.assertEqual(r["geo_votes"][1]["weight"], 0.05)

    def test_an_expired_answer_is_not_a_vote_and_the_file_sets_the_place(self):
        g = self.geo(self.local(50.3, 8.6, "Town"))
        g.lookup(PUBLIC)
        g.api.work_one()
        self.clock.t += 31 * 86400
        g.clear_cache()
        r = g.lookup(PUBLIC)                                 # the answer is past its TTL: asked again, the file speaks
        self.assertEqual(r["city"], "Town")
        self.assertEqual(len(g.api.q), 1)

    def test_anycast_and_unlocated_answers_change_nothing(self):
        g = self.geo()
        g.api.request("1.1.1.1")
        g.api.work_one()
        r = g.lookup("1.1.1.1")                              # a well-known anycast resolver: no place from a vote
        self.assertEqual((r.get("loc_src"), "lat" in r), ("anycast", False))
        g2 = self.geo(answer={"bogon": True})
        g2.lookup(PUBLIC)
        g2.api.work_one()
        self.assertNotIn("lat", g2.lookup(PUBLIC))

    def test_every_public_address_is_asked_about_not_only_gaps(self):
        g = self.geo(self.local(50.3, 8.6, "Town"))
        g.lookup(PUBLIC)
        self.assertEqual(len(g.api.q), 1)                    # cached for later features even though a database placed it
        g.lookup("10.0.0.1")
        self.assertEqual(len(g.api.q), 1)


if __name__ == "__main__":
    unittest.main()
