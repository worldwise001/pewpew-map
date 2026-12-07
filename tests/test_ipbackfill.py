import calendar
import json
import os
import tempfile
import unittest

from pewpew.geoip import ipbackfill
from pewpew.geoip.geo import Geo
from pewpew.geoip.ipbackfill import Backfill, hop_gap
from pewpew.geoip.ipinfo import IpinfoApi, IpinfoCache, RateLimited
from pewpew.store import Store
from pewpew.trace.autotrace import BUSY_BYTES

SENTINEL = "SENTINEL-NOT-A-REAL-TOKEN"
DEC1 = calendar.timegm((2026, 12, 1, 12, 0, 0))
D1, D2, D3 = "93.184.216.10", "93.184.217.10", "93.184.218.10"      # destinations (real public ranges, not anycast)
H1A, H1B, H2GAP, H2OK, H3DIS = "93.184.220.1", "93.184.220.2", "93.184.221.1", "93.184.222.1", "93.184.223.1"
META = "93.184.224.5"
CITY = {"lat": 50.0, "lon": 8.0, "radius": 20, "city": "Town"}


class Clock:
    def __init__(self, t=DEC1):
        self.t = t

    def __call__(self):
        return self.t


class Fetch:
    def __init__(self, *answers):
        self.answers, self.calls = list(answers), []

    def __call__(self, ip, token):
        self.calls.append(ip)
        a = self.answers.pop(0) if self.answers else {"ip": ip, "city": "Springfield", "country": "XL", "loc": "50.25,8.5"}
        if (isinstance(a, type) and issubclass(a, Exception)) or isinstance(a, Exception):
            raise a
        return a


def hop(ip, geo=None):
    return {"ttl": 1, "ip": ip, "rtt": 1.0, "name": "", "private": False, "geo": geo}


class BackfillTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(os.path.join(self.tmp.name, "s.sqlite"))
        self.clock, self.logs = Clock(), []
        self.cache = IpinfoCache(":memory:", clock=self.clock)
        self.fetch = Fetch()
        self.geo = Geo(None, clock=self.clock)
        self.landed = []
        self.api = IpinfoApi(self.cache, SENTINEL, fetch=self.fetch, clock=self.clock, log=self.logs.append, monthly_limit=1000,
                             skip=lambda ip: ip == "93.184.216.99", on_result=lambda ip: (self.geo.forget(ip), self.landed.append(ip)))
        self.geo.api = self.api
        self.usage = {D1: (True, 5_000_000), D2: (False, 0), D3: (False, 10)}
        self.bf = Backfill(self.store, self.api, self.geo, usage=lambda: self.usage, share=0.3, clock=self.clock, log=self.logs.append)

    def trace(self, dest, hops, age=100, status="done"):
        self.store.save_trace({"ip": dest, "started": self.clock() - age, "finished": self.clock() - age, "status": status, "hops": hops})

    def routes(self):
        self.trace(D1, [hop("10.0.0.1"), hop(H1A, CITY), hop(H1B, CITY), hop(D1, CITY)])
        self.trace(D2, [hop(H2GAP, {"lat": 1, "lon": 2, "radius": 20}), hop(H2OK, CITY)])
        self.trace(D3, [hop(H3DIS, {**CITY, "geo_votes": [{"lat": 50.0, "lon": 8.0}, {"lat": 40.7, "lon": -74.0}]})])
        self.store.upsert_meta([{"ip": META, "kind": "remote", "geo": {}}])

    # ---- what needs asking
    def test_gap_detection(self):
        self.assertTrue(hop_gap(None))
        self.assertTrue(hop_gap({"lat": 1, "lon": 2}))                                  # no city
        self.assertTrue(hop_gap({**CITY, "radius": 1000}))                               # country-sized
        self.assertTrue(hop_gap({**CITY, "geo_votes": [{"lat": 50, "lon": 8}, {"lat": 40.7, "lon": -74.0}]}))
        self.assertFalse(hop_gap({**CITY, "geo_votes": [{"lat": 50, "lon": 8}, {"lat": 50.1, "lon": 8.1}]}))
        self.assertFalse(hop_gap(CITY))

    def test_priority_traffic_first_then_gaps_then_the_rest(self):
        self.routes()
        counts, ask = self.bf.plan()
        self.assertEqual(ask[:3], [D1, H1A, H1B])                                        # the busy route, however good its places are
        self.assertEqual(set(ask[3:8]), {H2GAP, H3DIS, D2, D3, META})                    # then places that say little
        self.assertEqual(ask[8], H2OK)                                                   # a good place, a quiet route: last
        self.assertLess(ask.index(H2GAP), ask.index(H2OK))                               # a gap before a good place
        self.assertLess(ask.index(H3DIS), ask.index(H2OK))                               # disagreeing sources count as a gap
        self.assertNotIn("10.0.0.1", ask)                                                # private: never
        self.assertEqual(counts, {"total": 9, "covered": 0, "ask": 9})

    def test_the_busiest_destination_goes_before_a_quieter_one(self):
        self.routes()
        self.usage[D2] = (True, 9_000_000)
        _, ask = self.bf.plan()
        self.assertLess(ask.index(H2GAP), ask.index(H1A))                                # more bytes, both active

    def test_a_covering_prefix_answer_counts_as_covered(self):
        self.routes()
        self.cache.put(H1A, {"loc": "1.0,2.0", "country": "XL", "network": "93.184.220.0/24"})   # also holds H1B
        counts, ask = self.bf.plan()
        self.assertEqual((counts["covered"], counts["ask"]), (2, 7))
        self.assertNotIn(H1B, ask)

    def test_negative_answers_and_expired_ones(self):
        self.routes()
        self.cache.put(D1, {"bogon": True})
        self.assertEqual(self.bf.plan()[0]["covered"], 1)
        self.clock.t += 31 * 86400
        self.trace(D2, [hop(H2GAP)])                                                     # keeps a trace inside the 30 day horizon
        counts, _ = self.bf.plan()
        self.assertEqual(counts["covered"], 0)                                           # the answer is past its TTL

    def test_only_the_newest_trace_per_destination_and_only_finished_ones_count(self):
        self.trace(D1, [hop("93.184.230.1")], age=5000)
        self.trace(D1, [hop("93.184.230.2")], age=10)
        self.trace(D2, [hop("93.184.230.3")], age=5, status="error")
        _, ask = self.bf.plan()
        self.assertIn("93.184.230.2", ask)
        self.assertNotIn("93.184.230.1", ask)
        self.assertNotIn("93.184.230.3", ask)

    def test_the_machine_itself_is_skipped(self):
        self.trace("93.184.216.99", [hop(H1A)])
        _, ask = self.bf.plan()
        self.assertNotIn("93.184.216.99", ask)

    def test_the_sweep_logs_counts_only(self):
        self.routes()
        self.cache.put(H1A, {"loc": "1.0,2.0", "country": "XL"})
        self.bf.sweep()
        line = next(m for m in self.logs if m.startswith("backfill:"))
        self.assertEqual(line, "backfill: 9 addresses in saved traces, 1 covered by cache, 8 to ask for")
        self.assertNotIn("93.184", " ".join(self.logs))
        self.assertNotIn(SENTINEL, " ".join(self.logs))

    # ---- every address ever seen, not only hops
    def hit(self, src, dst, nbytes, age=60):
        self.store.add_hits([(int(self.clock() - age) // 60 * 60, src, dst, "web", "tcp", "tls", 0, "out", 443, 10, nbytes)])

    def test_the_union_of_every_place_an_address_was_seen(self):
        self.hit("192.168.1.10", "93.184.230.1", 5000)                                 # traffic history, either end
        self.hit("93.184.230.2", "192.168.1.10", 10)
        self.store.upsert_meta([{"ip": "93.184.230.3", "kind": "remote", "geo": CITY}])         # host list
        self.store.upsert_pair_names([("93.184.230.4", "93.184.230.5", "x.example", "sni", self.clock())])   # connection names
        self.store.put("rdns", "93.184.230.6", {"name": "h.example"})                  # lookup caches (and a non-address key)
        self.store.put("rdap", "AS64500", {"x": 1})
        self.trace(D1, [hop("93.184.230.7")])
        counts, ask = self.bf.plan()
        for ip in ("93.184.230.1", "93.184.230.2", "93.184.230.3", "93.184.230.4", "93.184.230.5", "93.184.230.6", "93.184.230.7", D1):
            self.assertIn(ip, ask)
        for ip in ("192.168.1.10", "AS64500"):
            self.assertNotIn(ip, ask)
        self.assertEqual(counts["total"], len(ask))

    def test_priority_traffic_history_then_busy_routes_then_gaps_then_the_rest_newest_first(self):
        self.usage = {D1: (True, 5_000_000)}
        self.hit("192.168.1.10", "93.184.231.1", 9000)
        self.hit("192.168.1.10", "93.184.231.2", 100)
        self.trace(D1, [hop("93.184.231.3", CITY)])                                        # a busy route's hop
        self.store.upsert_meta([{"ip": "93.184.231.4", "kind": "remote", "geo": {"lat": 1, "lon": 2}}])   # no city: a gap
        self.store.upsert_meta([{"ip": "93.184.231.5", "kind": "remote", "geo": CITY}])
        self.store.put("rdns", "93.184.231.6", {"name": "a"})                              # nothing known of its place: a gap
        ask = self.bf.plan()[1]
        pos = {ip: ask.index(ip) for ip in ask}
        self.assertLess(pos["93.184.231.1"], pos["93.184.231.2"])                          # more traffic first
        self.assertLess(pos["93.184.231.2"], pos["93.184.231.3"])    # history before the busy route's hop
        self.assertLess(pos["93.184.231.3"], pos["93.184.231.4"])                          # busy route before a gap
        self.assertLess(pos["93.184.231.4"], pos["93.184.231.5"])                          # a gap before a good place

    def test_the_rest_goes_most_recently_seen_first_and_old_traffic_loses_its_rank(self):
        self.store.upsert_meta([{"ip": "93.184.232.1", "kind": "remote", "geo": CITY}])
        self.store.upsert_meta([{"ip": "93.184.232.2", "kind": "remote", "geo": CITY}])
        self.store.db.execute("UPDATE host_meta SET updated = ? WHERE ip = '93.184.232.1'", (self.clock() - 20 * 86400,))
        self.hit("192.168.1.10", "93.184.232.3", 1_000_000, age=9 * 86400)                  # outside the 7 day window
        self.hit("192.168.1.10", "93.184.232.4", 10)                                       # inside it, hardly any traffic
        ask = self.bf.plan()[1]
        self.assertLess(ask.index("93.184.232.2"), ask.index("93.184.232.1"))              # newer before older
        self.assertEqual(ask[0], "93.184.232.4")                                           # recent traffic first, however little
        self.assertGreater(ask.index("93.184.232.3"), ask.index("93.184.232.4"))           # a million bytes long ago does not rank

    def test_an_address_last_seen_before_the_keep_limit_is_dropped(self):
        self.store.upsert_meta([{"ip": "93.184.233.1", "kind": "remote", "geo": CITY}])
        self.store.db.execute("UPDATE host_meta SET updated = ?", (self.clock() - 31 * 86400,))
        self.hit("192.168.1.10", "93.184.233.2", 5, age=1000)
        _, ask = self.bf.plan()
        self.assertNotIn("93.184.233.1", ask)
        self.assertIn("93.184.233.2", ask)

    def test_an_address_in_several_places_counts_once_and_cached_ones_are_covered(self):
        self.hit("192.168.1.10", "93.184.234.1", 50)
        self.store.upsert_meta([{"ip": "93.184.234.1", "kind": "remote", "geo": CITY}])
        self.store.put("rdns", "93.184.234.1", {"name": "a"})
        self.store.put("rdns", "93.184.234.2", {"name": "b"})
        self.cache.put("93.184.234.2", {"loc": "1.0,2.0", "country": "XL", "network": "93.184.234.0/25"})   # covers .1 too
        counts, ask = self.bf.plan()
        self.assertEqual((counts["total"], counts["covered"], counts["ask"], ask), (2, 2, 0, []))

    # ---- asking, within the share
    def test_asks_in_order_and_counts(self):
        self.routes()
        self.bf.sweep()
        self.assertEqual([self.bf.step() for _ in range(3)], ["asked"] * 3)
        self.assertEqual(self.fetch.calls, [D1, H1A, H1B])
        s = self.bf.status()
        self.assertEqual((s["done"], s["todo"], s["total"], s["covered"], s["used_month"]), (3, 6, 9, 0, 3))
        self.assertEqual(self.landed, [D1, H1A, H1B])

    def test_the_share_caps_the_day_and_live_lookups_keep_the_rest_then_it_resumes_tomorrow(self):
        for i in range(40):
            self.trace(f"93.184.{100 + i}.10", [hop(f"93.184.{100 + i}.1")])
        self.bf.sweep()
        results = [self.bf.step() for _ in range(15)]
        self.assertEqual(results.count("asked"), 10)                                     # ceil(31 * 0.3) of today's 31
        self.assertEqual(results[10:], ["bf-day"] * 5)
        self.assertEqual(len(self.fetch.calls), 10)
        for i in range(25):                                                              # live lookups still have the other 21
            self.api.request(f"93.184.250.{i + 1}")
        while self.api.work_one():
            pass
        self.assertEqual(len(self.fetch.calls), 10 + 21)
        self.clock.t += 86400
        self.assertEqual(self.bf.step(), "asked")                                        # a new day: it continues

    def test_the_month_share_is_a_hard_stop_until_next_month(self):
        self.bf.api.monthly_limit = 100                                                  # ceiling 95 -> the backfill may have 28
        self.cache.db.execute("INSERT INTO used (period, n) VALUES ('bf-month:2026-12', 28)")
        self.cache.db.execute("INSERT INTO used (period, n) VALUES ('2026-12', 28)")
        self.trace(D1, [hop(H1A)])
        self.bf.sweep()
        self.assertEqual(self.bf.step(), "bf-month")
        self.clock.t = calendar.timegm((2027, 1, 1, 0, 5, 0))
        self.assertEqual(self.bf.step(), "asked")

    def test_it_waits_while_the_api_is_paused_or_backing_off(self):
        self.trace(D1, [hop(H1A)])
        self.bf.sweep()
        self.cache.pause_until(self.cache.next_month())
        self.assertEqual(self.bf.step(), "wait")
        self.assertEqual(self.fetch.calls, [])
        self.cache.pause_until(0)
        self.api.blocked_until = self.clock() + 60
        self.assertEqual(self.bf.step(), "wait")

    def test_a_429_pauses_everything_and_the_address_stays_queued(self):
        self.fetch.answers = [RateLimited]
        self.trace(D1, [hop(H1A)])
        self.bf.sweep()
        self.assertEqual(self.bf.step(), "wait")
        self.assertEqual(self.bf.step(), "wait")
        self.assertEqual(len(self.fetch.calls), 1)
        self.assertEqual(self.bf.status()["todo"], 2)

    def test_an_address_that_keeps_failing_is_skipped(self):
        self.fetch.answers = [OSError(), OSError(), OSError()]
        self.trace(D1, [hop(H1A)])
        self.bf.sweep()
        outcomes = []
        for _ in range(8):
            self.clock.t += 4000
            outcomes.append(self.bf.step())
        self.assertIn("failed", outcomes)
        self.assertGreaterEqual(self.bf.status()["skipped"], 1)

    def test_answered_meanwhile_is_skipped_without_a_request(self):
        self.trace(D1, [hop(H1A)])
        self.bf.sweep()
        self.cache.put(D1, {"loc": "1.0,2.0", "country": "XL"})
        self.assertEqual(self.bf.step(), "skipped")
        self.assertEqual(self.fetch.calls, [])

    # ---- putting answers into saved routes
    def test_flush_refreshes_only_the_hops_that_got_an_answer_in_batches(self):
        for i in range(5):
            self.trace(f"93.184.{110 + i}.10", [hop("93.184.120.1", {"lat": 1, "lon": 2, "city": ""}), hop(f"93.184.{130 + i}.1", CITY)], age=10 + i)
        self.cache.put("93.184.120.1", {"city": "Springfield", "country": "XL", "loc": "50.25,8.5"})
        self.bf.flush_max = 2
        self.bf.note("93.184.120.1")
        self.assertEqual(self.bf.flush(), 2)                                              # two traces now, the rest later
        self.assertEqual(self.bf.status()["to_refresh"], 1)
        self.assertEqual(self.bf.flush(), 2)
        self.assertEqual(self.bf.flush(), 1)
        self.assertEqual(self.bf.status()["to_refresh"], 0)
        self.assertEqual(self.bf.flush(), 0)
        for _id, _dest, _s, _st, raw in self.store.trace_rows():
            hops = json.loads(raw)
            self.assertEqual((hops[0]["geo"]["city"], hops[0]["geo"]["geo_src_name"]), ("Springfield", "IPinfo API"))
            self.assertEqual(hops[1]["geo"], CITY)                                       # the other hop is untouched

    def test_the_thread_loop_sweeps_asks_and_flushes_without_dying(self):
        self.routes()
        self.bf.first = 0
        steps = []

        def fake_sleep(s):
            steps.append(s)
            self.clock.t += max(s, 1)
            if len(steps) > 25:
                raise KeyboardInterrupt
        from unittest import mock
        with mock.patch("pewpew.geoip.ipbackfill.time.sleep", fake_sleep), self.assertRaises(KeyboardInterrupt):
            self.bf.run()
        self.assertGreaterEqual(self.bf.status()["done"], 1)
        self.assertEqual(self.bf.state in ("running", "idle", "waiting", "waiting for tomorrow"), True)

    def test_status_is_nested_in_the_api_status(self):
        self.assertEqual(self.api.status()["backfill"]["share"], 0.3)
        self.assertEqual(ipbackfill.SHARE, 0.30)
        self.assertGreater(BUSY_BYTES, 0)


if __name__ == "__main__":
    unittest.main()
