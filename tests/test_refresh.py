import unittest
import unittest.mock

from pewpew import refresh


def S(name, ttl, fetch, build, **kw):
    return refresh.Source(name, fetch, build, ttl=ttl, **kw)


class Clock:
    def __init__(self, t=1_000_000.0):
        self.t = t

    def __call__(self):
        return self.t


class FakeStore:
    def __init__(self):
        self.rows = {}

    def get(self, kind, key, max_age):
        row = self.rows.get((kind, key))
        return None if row is None else {**row[1], "_fetched": row[0]}

    def put(self, kind, key, value):
        self.rows[(kind, key)] = (self.clock(), value)


class FixedRng:
    def uniform(self, a, b):
        return a  # lower bound: deterministic, and start-up has no delay


def make(sources, store=None, clock=None):
    clock = clock or Clock()
    store = store if store is not None else FakeStore()
    store.clock = clock
    return refresh.Refresher(store, sources, clock=clock, rng=FixedRng(), sleep=lambda s: None), store, clock


class Fetcher:
    def __init__(self, *results):
        self.results, self.calls = list(results), 0

    def __call__(self):
        self.calls += 1
        r = self.results.pop(0) if len(self.results) > 1 else self.results[0]
        if isinstance(r, Exception):
            raise r
        return r


class RefreshTest(unittest.TestCase):
    def test_first_fetch_stores_raw_and_builds(self):
        f = Fetcher({"n": 2})
        r, store, clock = make([S("a", 100, f, lambda raw: raw["n"] * 10)])
        wait = r.tick()
        self.assertEqual((f.calls, r.get("a")), (1, 20))
        self.assertEqual(store.rows[("source", "a:v1")][1], {"raw": {"n": 2}})  # raw, not the built object
        self.assertEqual(wait, 100)
        st = r.status()[0]
        self.assertFalse(st["stale"])
        self.assertEqual((st["ok"], st["age"], st["fetched_at"], st["next_due"]), (True, 0, clock.t, clock.t + 100))

    def test_fresh_cache_is_rebuilt_not_refetched_and_reinterpreted(self):
        store = FakeStore()
        r1, _, clock = make([S("a", 100, Fetcher({"n": 2}), lambda raw: raw["n"])], store)
        r1.tick()
        clock.t += 50
        f = Fetcher({"n": 9})
        r2, _, _ = make([S("a", 100, f, lambda raw: raw["n"] + 1000)], store, clock)  # "upgraded" builder
        self.assertEqual(r2.tick(), 50)
        self.assertEqual((f.calls, r2.get("a")), (0, 1002))  # old raw, new interpretation, no network
        clock.t += 51
        r2.tick()
        self.assertEqual((f.calls, r2.get("a")), (1, 1009))

    def test_stale_cache_serves_old_data_then_refreshes(self):
        store = FakeStore()
        r1, _, clock = make([S("a", 100, Fetcher({"n": 1}), lambda raw: raw["n"])], store)
        r1.tick()
        clock.t += 1000
        r2, _, _ = make([S("a", 100, Fetcher(OSError("down")), lambda raw: raw["n"])], store, clock)
        r2.tick()
        self.assertEqual(r2.get("a"), 1)  # previous copy still served while the refresh fails
        st = r2.status()[0]
        self.assertEqual((st["ok"], st["stale"], st["age"]), (False, True, 1000))  # old copy is shown as stale, not dropped

    def test_exponential_backoff_without_tight_loop(self):
        f = Fetcher(OSError("down"))
        r, _, clock = make([S("a", 100, f, lambda raw: raw)])
        waits = []
        for _ in range(6):
            waits.append(r.tick())
            clock.t += waits[-1]
        self.assertEqual(f.calls, 6)
        self.assertEqual(waits[:3], [refresh.BACKOFF_BASE * 0.75 * 2 ** i for i in range(3)])  # FixedRng takes the low end
        self.assertLessEqual(max(waits), refresh.BACKOFF_MAX)
        for w in waits:
            self.assertGreaterEqual(w, refresh.MIN_GAP)
        self.assertEqual(r.status()[0]["fails"], 6)
        self.assertIn("down", r.status()[0]["error"])
        self.assertIsNone(r.get("a"))

    def test_backoff_resets_on_success(self):
        f = Fetcher(OSError("x"), {"n": 1})
        r, _, clock = make([S("a", 100, f, lambda raw: raw)])
        clock.t += r.tick()
        r.tick()
        st = r.status()[0]
        self.assertEqual((st["ok"], st["fails"], st["error"]), (True, 0, None))

    def test_serial_one_source_per_tick(self):
        fa, fb = Fetcher({"x": 1}), Fetcher({"x": 2})
        r, _, clock = make([S("a", 100, fa, lambda x: x), S("b", 100, fb, lambda x: x)])
        wait = r.tick()
        self.assertEqual((fa.calls, fb.calls), (1, 0))  # no burst
        self.assertGreaterEqual(wait, refresh.MIN_GAP)
        clock.t += wait
        r.tick()
        self.assertEqual((fa.calls, fb.calls), (1, 1))

    def test_start_is_jittered(self):
        class Rng:
            def uniform(self, a, b):
                return b
        clock, store = Clock(), FakeStore()
        store.clock = clock
        f = Fetcher({"x": 1})
        r = refresh.Refresher(store, [S("a", 100, f, lambda x: x)], clock=clock, rng=Rng())
        self.assertEqual(r.tick(), refresh.START_JITTER)
        self.assertEqual(f.calls, 0)

    def test_bad_payload_or_build_error_is_a_failure_and_not_stored(self):
        def boom(raw):
            raise KeyError("shape")
        r, store, _ = make([S("a", 100, Fetcher({"x": 1}), boom)])
        r.tick()
        self.assertEqual(store.rows, {})
        self.assertFalse(r.status()[0]["ok"])

    def test_oversized_payload_refused(self):
        with unittest.mock.patch.object(refresh, "MAX_BYTES", 5):
            r, store, _ = make([S("a", 100, Fetcher({"x": "y" * 20}), lambda x: x)])
            r.tick()
        self.assertEqual(store.rows, {})
        self.assertIn("too large", r.status()[0]["error"])

    def test_cached_copy_that_no_longer_builds_is_refetched(self):
        store = FakeStore()
        r1, _, clock = make([S("a", 100, Fetcher({"n": 1}), lambda raw: raw["n"])], store)
        r1.tick()
        f = Fetcher({"n": 5})

        def strict(raw):
            if "v" not in raw:
                raise ValueError("old shape")
            return raw["v"]
        r2, _, _ = make([S("a", 100, f, strict)], store, clock)
        r2.tick()  # cached copy cannot be rebuilt, so it is due now; the fetch builds nothing either
        self.assertEqual(f.calls, 1)
        self.assertFalse(r2.status()[0]["ok"])

    def test_version_bump_ignores_old_rows(self):
        store = FakeStore()
        r1, _, clock = make([S("a", 100, Fetcher({"n": 1}), lambda raw: raw)], store)
        r1.tick()
        f = Fetcher({"n": 2})
        r2, _, _ = make([S("a", 100, f, lambda raw: raw, version=2)], store, clock)
        r2.tick()
        self.assertEqual((f.calls, r2.get("a")), (1, {"n": 2}))

    def test_run_loop_survives_and_sleeps(self):
        sleeps = []

        def sleep(s):
            sleeps.append(s)
            if len(sleeps) == 3:
                raise KeyboardInterrupt
        clock, store = Clock(), FakeStore()
        store.clock = clock
        r = refresh.Refresher(store, [S("a", 100, Fetcher(OSError("x")), lambda x: x)], clock=clock, rng=FixedRng(), sleep=sleep)
        with self.assertRaises(KeyboardInterrupt):
            r.run()
        self.assertTrue(all(s >= refresh.MIN_GAP for s in sleeps))

    def test_default_ttl_is_a_week_and_overridable(self):
        self.assertEqual(refresh.DEFAULT_TTL, 7 * 86400)
        self.assertEqual(refresh.Source("a", lambda: 1, lambda x: x).ttl, refresh.DEFAULT_TTL)
        r, _, clock = make([refresh.Source("a", Fetcher({"x": 1}), lambda x: x), S("b", 60, Fetcher({"x": 1}), lambda x: x)])
        r.tick()
        clock.t += 61
        r.tick()
        st = {x["name"]: x for x in r.status()}
        self.assertEqual((st["a"]["ttl"], st["b"]["ttl"]), (7 * 86400, 60))
        clock.t += 7 * 86400 - 61 + 1
        self.assertTrue(r.status()[0]["stale"])  # a week plus a second old

    def test_status_has_no_payloads(self):
        r, _, _ = make([S("a", 100, Fetcher({"secret": 1}), lambda x: x, note="n")])
        r.tick()
        self.assertNotIn("secret", str(r.status()))


if __name__ == "__main__":
    unittest.main()
