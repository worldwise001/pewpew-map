import threading
import time
import unittest
from types import SimpleNamespace

from pewpew.lookup import lookups
from pewpew.trace import autotrace


class FakeLookups:
    def __init__(self, recent=()):
        self.lock = threading.Lock()
        self.running = {}
        self.started = []
        self.recent = set(recent)
        self.empty = set()

    def last_trace_empty(self, ip):
        return ip in self.empty

    def traced_recently(self, ip, max_age):
        return ip in self.recent

    def start_trace(self, ip):
        self.started.append(ip)
        self.recent.add(ip)
        return {"ok": True}


def fake_state(hosts):
    hs = {ip: SimpleNamespace(kind=kind, bytes_in=b, bytes_out=0, geo=rest[0] if rest else None) for ip, kind, b, *rest in hosts}
    return SimpleNamespace(lock=threading.Lock(), hosts=hs)


class AutoTraceTest(unittest.TestCase):
    def test_prefix(self):
        self.assertEqual(autotrace.prefix_of("93.184.216.34"), "93.184.216.0/24")
        self.assertEqual(autotrace.prefix_of("2606:4700::1111"), "2606:4700::/48")

    def test_sweep_queues_busiest_global_hosts_once(self):
        lk = FakeLookups(recent={"8.8.8.8"})
        t = autotrace.AutoTracer(lk, gap=0)
        st = fake_state([("93.184.216.34", "remote", 10), ("140.82.112.4", "remote", 500),
                         ("192.168.1.5", "local", 999), ("10.0.0.9", "remote", 999), ("8.8.8.8", "remote", 50)])
        self.assertEqual(t.sweep(st), 2)            # LAN, non-global and recently traced hosts are skipped
        self.assertEqual(t.sweep(st), 0)            # already queued
        self.assertEqual(t.next_ip(0), "140.82.112.4")  # busiest first
        self.assertEqual(t.next_ip(0), "93.184.216.34")
        self.assertIsNone(t.next_ip(0.01))

    def test_unplaced_then_ambiguous_then_busiest(self):
        placed = {"lat": 43.6, "lon": -79.4, "city": "Toronto", "radius": 20, "loc_src": "geoip"}
        split = dict(placed, geo_votes=[{"db": "a", "lat": 43.6, "lon": -79.4}, {"db": "b", "lat": 51.5, "lon": -0.1}])
        t = autotrace.AutoTracer(FakeLookups(), gap=0)
        st = fake_state([("1.1.1.1", "remote", 900, placed), ("2.2.2.2", "remote", 5, split),
                         ("3.3.3.3", "remote", 1, {"cc": "US"}), ("4.4.4.4", "remote", 800, placed)])
        self.assertEqual(t.sweep(st), 4)
        self.assertEqual([t.next_ip(0) for _ in range(4)], ["3.3.3.3", "2.2.2.2", "1.1.1.1", "4.4.4.4"])

    def test_one_trace_per_prefix(self):
        t = autotrace.AutoTracer(FakeLookups(), gap=0)
        self.assertTrue(t.enqueue("93.184.216.34", 5))
        self.assertTrue(t.enqueue("93.184.216.99", 1))
        self.assertEqual(t.next_ip(0), "93.184.216.34")
        self.assertEqual(t.next_ip(0), "")          # its /24 neighbour is dropped: same path
        self.assertFalse(t.enqueue("93.184.216.7"))  # and the prefix stays done for a day
        self.assertEqual(t.status()["skipped"], 1)

    def test_run_one_waits_for_the_trace(self):
        lk = FakeLookups()
        t = autotrace.AutoTracer(lk, gap=0, wait=2)
        lk.running["1.1.1.1"] = {}
        threading.Timer(0.2, lambda: lk.running.pop("1.1.1.1")).start()
        t0 = time.time()
        t.run_one("1.1.1.1")
        self.assertGreaterEqual(time.time() - t0, 0.2)
        self.assertEqual((lk.started, t.status()["done"]), (["1.1.1.1"], 1))
        t.run_one("1.1.1.1")                        # traced recently now: skipped
        self.assertEqual(t.status()["skipped"], 1)

    def test_status_shows_active_next_and_recent(self):
        lk = FakeLookups()
        t = autotrace.AutoTracer(lk, gap=0, wait=2)
        t.enqueue("9.9.9.9", 10)
        t.enqueue("8.8.4.4", 99)
        lk.running["1.1.1.1"] = {}
        seen = []
        threading.Timer(0.3, lambda: (seen.append(t.status()), lk.running.pop("1.1.1.1"))).start()
        t.run_one("1.1.1.1")
        self.assertEqual([a[0] for a in seen[0]["active"]], ["1.1.1.1"])
        self.assertEqual(seen[0]["next"], [["8.8.4.4", 99, 0], ["9.9.9.9", 10, 0]])   # busiest first, with bytes
        after = t.status()
        self.assertEqual((after["active"], [r[0] for r in after["recent"]]), ([], ["1.1.1.1"]))

    def test_spacing_between_starts(self):
        t = autotrace.AutoTracer(FakeLookups(), gap=0.3)
        t.enqueue("1.1.1.1")
        t.enqueue("9.9.9.9")
        t0 = time.time()
        t.next_ip(0)
        t.next_ip(0)
        self.assertGreaterEqual(time.time() - t0, 0.25)

    def test_bounded_queue(self):
        t = autotrace.AutoTracer(FakeLookups(), max_queue=1)
        self.assertTrue(t.enqueue("1.1.1.1"))
        self.assertFalse(t.enqueue("9.9.9.9"))


if __name__ == "__main__":
    unittest.main()


class FineTest(unittest.TestCase):
    def test_datacenter_networks_trace_address_by_address(self):
        t = autotrace.AutoTracer(FakeLookups(), gap=0, burst=0, fine_asns={64500})
        t.asn_of.update({"203.0.113.5": 64500, "203.0.113.9": 64500, "198.51.100.5": 64501, "198.51.100.9": 64501})
        self.assertTrue(t.enqueue("203.0.113.5"))
        self.assertTrue(t.enqueue("203.0.113.9"))      # a /29 customer next door: its own trace
        self.assertTrue(t.enqueue("198.51.100.5"))
        self.assertTrue(t.enqueue("198.51.100.9"))     # still queued; the prefix is shared once one is traced
        self.assertEqual([t.next_ip(0) for _ in range(3)], ["203.0.113.5", "203.0.113.9", "198.51.100.5"])
        self.assertEqual(t.next_ip(0), "")             # the other /24 neighbour is skipped


class BurstTest(unittest.TestCase):
    def test_burst_is_faster_then_ends(self):
        t = autotrace.AutoTracer(FakeLookups(), gap=1.5, burst=600, burst_gap=0.5)
        self.assertTrue(t.bursting())
        self.assertTrue(t.status()["burst"])
        t.started -= 601
        self.assertFalse(t.bursting())
        self.assertEqual(autotrace.AutoTracer(FakeLookups(), burst=0).burst_workers, 0)


class ActiveRefreshTest(unittest.TestCase):
    def tracer(self, **kw):
        return autotrace.AutoTracer(FakeLookups(), burst=0, **{"refresh": autotrace.DAY, **kw})

    def state(self, last):
        h = SimpleNamespace(kind="remote", bytes_in=5, bytes_out=0, geo=None, last=last)
        return SimpleNamespace(lock=threading.Lock(), hosts={"8.8.8.8": h})

    def make_busy(self, t, st):
        """Two sweeps, the host moving BUSY_BYTES between them."""
        t.candidates(st)
        st.hosts["8.8.8.8"].bytes_in += autotrace.BUSY_BYTES
        t.candidates(st)

    def test_a_busy_host_is_traced_again_sooner(self):
        t = self.tracer(active_refresh=1800)
        st = self.state(time.time() - 30)
        self.assertEqual(t.refresh_for("8.8.8.8"), autotrace.DAY)
        t.candidates(st)
        self.assertEqual(t.refresh_for("8.8.8.8"), autotrace.DAY)   # live, but a trickle: the idle interval
        self.make_busy(t, st)
        self.assertEqual(t.refresh_for("8.8.8.8"), 1800)
        t.candidates(self.state(time.time() - 3600))   # gone quiet: back to the long interval
        self.assertEqual(t.refresh_for("8.8.8.8"), autotrace.DAY)
        self.assertNotIn("8.8.8.8", t.mark)

    def test_the_window_rolls_over_but_still_remembers_the_last_one(self):
        t = self.tracer(active_refresh=1800)
        st = self.state(time.time())
        self.make_busy(t, st)
        ip = "8.8.8.8"
        t0, b0, before = t.mark[ip]
        t.mark[ip] = (t0 - t.active_window - 1, b0, before)   # the window has run out
        t.candidates(st)
        self.assertIn(ip, t.busy_ips)                          # its bytes count as the window before
        t.mark[ip] = (t0 - t.active_window - 1, t.mark[ip][1], t.mark[ip][2])
        t.candidates(st)
        self.assertNotIn(ip, t.busy_ips)                       # a window with nothing in it, twice: quiet

    def test_an_idle_host_with_a_saved_route_waits_for_traffic(self):
        class Aged(FakeLookups):
            age = 7200   # seconds since the saved route

            def traced_recently(self, ip, max_age):
                return self.age < max_age

        lk = Aged()
        t = autotrace.AutoTracer(lk, burst=0, refresh=3600)
        self.assertEqual(t.sweep(self.state(time.time() - 3600)), 0)    # two hours old, idle: left alone
        self.assertEqual(t.sweep(self.state(time.time() - 5)), 1)       # shows traffic again: traced
        lk.age = float("inf")                                           # never traced: queued whatever it does
        t.queued.clear()
        t.heap.clear()
        t.prefix_done.clear()
        self.assertEqual(t.sweep(self.state(time.time() - 3600)), 1)

    def test_it_can_be_turned_off_and_is_bounded(self):
        t = self.tracer(active_refresh=1800)
        self.make_busy(t, self.state(time.time()))
        self.assertEqual(t.refresh_for("8.8.8.8"), 1800)
        self.assertEqual(t.set_active_refresh(0), 0)
        self.assertEqual(t.refresh_for("8.8.8.8"), autotrace.DAY)
        self.assertEqual(t.set_active_refresh(10 ** 6), 24 * 60)
        self.assertEqual(t.status()["active_refresh_min"], 24 * 60)

    def test_an_old_trace_of_an_active_host_is_queued_again(self):
        lk = FakeLookups()
        t = autotrace.AutoTracer(lk, burst=0, active_refresh=900)
        st = self.state(time.time())
        self.make_busy(t, st)
        t.prefix_done[t.key_of("8.8.8.8")] = time.time() - 1000   # traced 1000 s ago: fresh for a day, stale for a busy path
        self.assertEqual(t.sweep(st), 1)
        self.assertEqual(t.set_active_refresh(0), 0)
        t.queued.clear()
        t.heap.clear()
        self.assertEqual(t.sweep(st), 0)


class RefreshAllTest(unittest.TestCase):
    def test_any_host_is_traced_again_once_its_route_is_older_than_the_setting(self):
        lk = FakeLookups()
        t = autotrace.AutoTracer(lk, burst=0, refresh=autotrace.DAY)
        st = fake_state([("8.8.8.8", "remote", 5)])
        t.prefix_done[t.key_of("8.8.8.8")] = time.time() - 4000   # an hour and six minutes ago
        self.assertEqual(t.sweep(st), 0)                           # fresh for the daily default
        self.assertEqual(t.set_refresh(60), 60)
        self.assertEqual(t.sweep(st), 1)                           # stale for an hourly one
        self.assertEqual(t.status()["refresh_min"], 60)

    def test_the_setting_is_bounded(self):
        t = autotrace.AutoTracer(FakeLookups(), burst=0)
        self.assertEqual(t.set_refresh(1), 5)
        self.assertEqual(t.set_refresh(10 ** 7), 7 * 24 * 60)


class NextUpTest(unittest.TestCase):
    def test_next_shows_real_bytes_not_the_priority_key(self):
        t = autotrace.AutoTracer(FakeLookups(), burst=0)
        st = fake_state([("8.8.8.8", "remote", 5000)])
        st.hosts["8.8.8.8"].geo = None   # unplaced: need 2, so the heap key carries 2 * TIER on top of the bytes
        t.sweep(st)
        self.assertEqual(t.status()["next"], [["8.8.8.8", 5000, 2]])


class DefaultsTest(unittest.TestCase):
    def test_shipped_defaults(self):
        t = autotrace.AutoTracer(FakeLookups(), burst=0)
        self.assertEqual((t.refresh // 60, t.active_refresh // 60, t.workers), (60, 15, 12))

    def test_workers_are_bounded(self):
        self.assertEqual(autotrace.AutoTracer(FakeLookups(), workers=500, burst=0).workers, autotrace.MAX_WORKERS)
        self.assertEqual(autotrace.AutoTracer(FakeLookups(), workers=-3, burst=0).workers, 1)
        self.assertLess(autotrace.MAX_WORKERS + 4, lookups.MAX_TRACES)   # the burst's extra workers fit too


class EmptyTraceTest(unittest.TestCase):
    def test_a_host_whose_trace_came_back_empty_waits_a_day_even_when_busy(self):
        lk = FakeLookups()
        t = autotrace.AutoTracer(lk, refresh=3600, active_refresh=600)
        t.busy_ips = {"8.8.8.8"}
        self.assertEqual(t.refresh_for("8.8.8.8"), 600)
        lk.empty.add("8.8.8.8")
        self.assertEqual(t.refresh_for("8.8.8.8"), autotrace.DAY)
        self.assertEqual(t.refresh_for("1.1.1.1"), 3600)
