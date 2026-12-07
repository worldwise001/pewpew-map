import os
import sqlite3
import tempfile
import time
import unittest
from unittest import mock

from pewpew.store import Store
from pewpew.trace import sanity
from pewpew.trace.sanity import Sanity, judge

NOW = 1_800_000_000.0
SILENT = [{"ttl": 1, "ip": ""}, {"ttl": 2, "ip": ""}]
ANSWERED = [{"ttl": 1, "ip": "192.0.2.1"}, {"ttl": 2, "ip": "198.51.100.7"}]


_real_global = sanity.global_ip


def doc_global(ip):
    """The documentation range 203.0.113.0/24 stands in for a public address (it is not `is_global` itself)."""
    return ip.startswith("203.0.113.") or _real_global(ip)


def placed(*pts):
    return mock.patch("pewpew.trace.sanity.pewpath.place_path", return_value={"hops": [], "path": {"path": [list(p) for p in pts]}})


class JudgeTest(unittest.TestCase):
    def test_verdicts(self):
        with placed((-122.4, 37.8), (-74.0, 40.7)):
            self.assertEqual(judge(ANSWERED), "")
        with placed():
            self.assertEqual(judge(ANSWERED), "unplaced")
        with mock.patch("pewpew.trace.sanity.pewpath.place_path", return_value={"hops": [], "path": None}):
            self.assertEqual(judge(ANSWERED), "unplaced")
        with placed((-122.4, 37.8), (0, 0)):
            self.assertEqual(judge(ANSWERED), "at 0,0")
        with placed((-122.4, 37.8), (-128, -52)):
            self.assertEqual(judge(ANSWERED), "at placeholder")
        with placed((-122.4, 37.8), (139.7, 35.7), (-122.0, 37.5)):   # out to Tokyo and back to San Francisco
            self.assertEqual(judge(ANSWERED), "backtrack")
        with placed((-122.4, 37.8), (-74.0, 40.7), (2.35, 48.85)):    # a long way, but onward
            self.assertEqual(judge(ANSWERED), "")

    def test_crash_is_unplaced(self):
        with mock.patch("pewpew.trace.sanity.pewpath.place_path", side_effect=KeyError("x")):
            self.assertEqual(judge(ANSWERED), "unplaced")


class PassTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, "s.sqlite")
        self.store = Store(self.path)
        self.logs = []
        p = mock.patch("pewpew.trace.sanity.global_ip", doc_global)
        p.start()
        self.addCleanup(p.stop)
        self.z = Sanity(self.store, keep=30 * 86400, log=self.logs.append, clock=lambda: NOW)

    def add(self, ip, age, hops, status="done"):
        return self.store.save_trace({"ip": ip, "started": NOW - age, "finished": NOW - age, "status": status, "hops": hops})

    def ids(self):
        return {r[0] for r in self.store.trace_rows()}

    def raw(self, ip, hops_text, age=10):
        self.store.db.execute("INSERT INTO traces (ip, started, finished, status, hops) VALUES (?, ?, ?, 'done', ?)",
                              (ip, NOW - age, NOW - age, hops_text))

    def test_no_response_keeps_newest_only(self):
        _old, _mid, new = (self.add("203.0.113.5", a, SILENT) for a in (300, 200, 100))
        with placed((1, 1)):
            c = self.z.run_once()
        self.assertEqual((c["no_response"], c["no_response_pruned"]), (1, 2))
        self.assertEqual(self.ids(), {new})
        self.assertEqual(self.store.last_trace("203.0.113.5")["note"], "no response")

    def test_older_silent_rows_go_when_a_newer_trace_answered(self):
        self.add("203.0.113.5", 300, SILENT)
        good = self.add("203.0.113.5", 100, ANSWERED)
        with placed((1, 1)):
            self.z.run_once()
        self.assertEqual(self.ids(), {good})

    def test_unplaced_and_impossible_are_marked_not_deleted(self):
        a = self.add("203.0.113.6", 50, ANSWERED)
        b = self.add("203.0.113.7", 50, ANSWERED)
        with placed():
            c = self.z.run_once()
        self.assertEqual((c["unplaced"], c["impossible"], c["deleted"]), (2, 0, 0))
        self.assertEqual(self.ids(), {a, b})
        with placed((-122.4, 37.8), (0, 0)):
            c = self.z.run_once()
        self.assertEqual((c["unplaced"], c["impossible"]), (0, 2))
        with placed((-122.4, 37.8), (-74.0, 40.7)):   # fixed by a newer pewpath: the note is cleared
            self.z.run_once()
        self.assertIsNone(self.store.last_trace("203.0.113.6")["note"])

    def test_non_global_unreadable_and_expired_are_deleted(self):
        keep = self.add("203.0.113.8", 50, ANSWERED)
        for ip in ("10.0.0.1", "127.0.0.1", "169.254.1.1", "192.168.1.9", "fe80::1", "not an ip"):
            self.add(ip, 50, ANSWERED)
        self.add("203.0.113.9", 31 * 86400, ANSWERED)
        self.raw("203.0.113.10", "{not json")
        self.raw("203.0.113.11", '{"a": 1}')
        self.raw("203.0.113.12", "[1, 2]")
        with placed((-122.4, 37.8), (-74.0, 40.7)):
            c = self.z.run_once()
        self.assertEqual((c["not_global"], c["expired"], c["unreadable"]), (6, 1, 3))
        self.assertEqual(self.ids(), {keep})

    def test_failed_and_running_traces_are_left_alone(self):
        e = self.add("203.0.113.13", 50, [], status="error")
        with placed():
            self.z.run_once()
        self.assertEqual(self.ids(), {e})

    def test_dry_run_changes_nothing(self):
        for a in (300, 200):
            self.add("203.0.113.5", a, SILENT)
        self.add("10.1.1.1", 5, ANSWERED)
        z = Sanity(self.store, dry_run=True, log=self.logs.append, clock=lambda: NOW)
        before = self.store.trace_rows()
        with placed():
            c = z.run_once()
        self.assertEqual((c["no_response_pruned"], c["not_global"], c["deleted"]), (1, 1, 2))
        self.assertEqual(self.store.trace_rows(), before)
        self.assertIsNone(self.store.last_trace("203.0.113.5")["note"])
        self.assertIn("dry run", self.logs[-1])

    def test_log_line_has_counts_only(self):
        self.add("203.0.113.5", 5, SILENT)
        with placed():
            self.z.run_once()
        self.assertEqual(len(self.logs), 1)
        self.assertNotIn("203.0.113", self.logs[0])
        self.assertTrue(self.logs[0].startswith("sanity:"))
        st = self.z.status()
        self.assertEqual(st["counts"]["no_response"], 1)
        self.assertFalse(st["running"])

    def test_loop_survives_a_failing_pass(self):
        with mock.patch.object(self.z, "run_once", side_effect=RuntimeError("boom")), \
                mock.patch("pewpew.trace.sanity.time.sleep", side_effect=[None, StopIteration]):
            with self.assertRaises(StopIteration):
                self.z.run(first=0, every=1)
        self.assertIn("pass failed", self.logs[-1])


class MigrationTest(unittest.TestCase):
    def test_old_database_gets_the_note_column(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "old.sqlite")
            db = sqlite3.connect(p)
            db.execute("CREATE TABLE traces (id INTEGER PRIMARY KEY, ip TEXT NOT NULL, started REAL NOT NULL, "
                       "finished REAL, status TEXT NOT NULL, hops TEXT NOT NULL)")
            db.execute("INSERT INTO traces (ip, started, status, hops) VALUES ('203.0.113.1', ?, 'done', '[]')", (time.time(),))
            db.commit()
            db.close()
            s = Store(p)
            self.assertIsNone(s.last_trace("203.0.113.1")["note"])
            Store(p)   # opening twice must not try to add the column again


class LastTraceEmptyTest(unittest.TestCase):
    def test_silent_hops_count_as_empty(self):
        from pewpew.lookup.lookups import Lookups
        s = Store(":memory:")
        lk = Lookups.__new__(Lookups)
        lk.store = s
        s.save_trace({"ip": "203.0.113.1", "started": NOW, "finished": NOW, "status": "done", "hops": SILENT})
        s.save_trace({"ip": "203.0.113.2", "started": NOW, "finished": NOW, "status": "done", "hops": ANSWERED})
        self.assertTrue(lk.last_trace_empty("203.0.113.1"))
        self.assertFalse(lk.last_trace_empty("203.0.113.2"))
        self.assertFalse(lk.last_trace_empty("203.0.113.3"))


if __name__ == "__main__":
    unittest.main()
