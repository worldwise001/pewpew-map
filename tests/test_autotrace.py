import threading
import time
import unittest
from types import SimpleNamespace

from pewpew import autotrace


class FakeLookups:
    def __init__(self, recent=()):
        self.lock = threading.Lock()
        self.running = {}
        self.started = []
        self.recent = set(recent)

    def traced_recently(self, ip, max_age):
        return ip in self.recent

    def start_trace(self, ip):
        self.started.append(ip)
        self.recent.add(ip)
        return {"ok": True}


def fake_state(hosts):
    hs = {ip: SimpleNamespace(kind=kind, bytes_in=b, bytes_out=0) for ip, kind, b in hosts}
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
        self.assertEqual(seen[0]["next"], [["8.8.4.4", 99], ["9.9.9.9", 10]])   # busiest first, with bytes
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
