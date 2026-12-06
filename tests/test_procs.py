import subprocess
import unittest

from pewpew import procs

LSOF = """p100
cGoogle\\x20Chrome
f20
PTCP
n192.0.2.5:50000->203.0.113.9:443
f21
PUDP
n*:5353
f22
PTCP
n[2001:db8::5]:50001->[2001:db8:0:0::9]:443
p200
ccurl
f3
PTCP
n*:8080
f4
PUDP
n192.0.2.5:60000->198.51.100.1:53
"""

SS = """tcp ESTAB 0 0 192.0.2.5:50000 203.0.113.9:443 users:(("firefox",pid=42,fd=9))
udp UNCONN 0 0 0.0.0.0:68 0.0.0.0:* users:(("dhclient",pid=7,fd=6))
tcp ESTAB 0 0 [2001:db8::5]:50001 [2001:db8::9]:443
"""


class Parse(unittest.TestCase):
    def test_lsof(self):
        t = procs.parse_lsof(LSOF)
        self.assertEqual(t[("tcp", 50000, "203.0.113.9", 443)], ("Google\\x20Chrome", 100))
        self.assertEqual(t[("tcp", 50001, "2001:db8::9", 443)][1], 100)   # compressed, brackets gone
        self.assertEqual(t[("udp", 60000, "198.51.100.1", 53)], ("curl", 200))
        self.assertEqual(len(t), 3)   # listeners and unconnected sockets skipped

    def test_ss(self):
        t = procs.parse_ss(SS)
        self.assertEqual(t, {("tcp", 50000, "203.0.113.9", 443): ("firefox", 42)})

    def test_name_unescape(self):
        self.assertEqual(procs.lsof_name("Google\\x20Chrome"), "Google Chrome")


class Read(unittest.TestCase):
    def test_missing_tool(self):
        self.assertEqual(procs.read_table(which=lambda _: None), {})

    def test_tool_fails(self):
        def boom(*a, **k):
            raise PermissionError
        self.assertEqual(procs.read_table(run=boom, which=lambda n: n == "lsof"), {})
        def slow(*a, **k):
            raise subprocess.TimeoutExpired("lsof", 1)
        self.assertEqual(procs.read_table(run=slow, which=lambda n: n == "lsof"), {})

    def test_reads_lsof(self):
        run = lambda *a, **k: subprocess.CompletedProcess(a, 0, stdout=LSOF)
        t = procs.read_table(run=run, which=lambda n: n == "lsof")
        self.assertEqual(t[("tcp", 50000, "203.0.113.9", 443)], ("Google Chrome", 100))


class Attr(unittest.TestCase):
    def test_grace(self):
        now = [0.0]
        tables = [{("tcp", 1, "203.0.113.9", 443): ("curl", 5)}, {}]
        a = procs.Attribution(reader=lambda: tables.pop(0), clock=lambda: now[0])
        a.refresh()
        self.assertEqual(a.lookup("tcp", 1, "203.0.113.9", 443), ("curl", 5))
        now[0] = 5
        a.refresh()
        self.assertEqual(a.lookup("tcp", 1, "203.0.113.9", 443), ("curl", 5))   # closed a moment ago
        self.assertIsNone(a.lookup("tcp", 2, "203.0.113.9", 443))
        now[0] = 100
        a.reader = lambda: {}
        a.refresh()
        self.assertIsNone(a.lookup("tcp", 1, "203.0.113.9", 443))


class Tally(unittest.TestCase):
    def test_tally_ranked(self):
        d = {}
        for n, ts in (("a", 1), ("b", 2), ("b", 3)):
            procs.tally(d, n, ts)
        self.assertEqual(procs.ranked(d), [{"name": "b", "count": 2, "last": 3}, {"name": "a", "count": 1, "last": 1}])

    def test_bounded(self):
        d = {}
        for i in range(procs.KEEP + 5):
            procs.tally(d, f"p{i}", i)
        self.assertEqual(len(d), procs.KEEP)
        self.assertIn(f"p{procs.KEEP + 4}", d)


if __name__ == "__main__":
    unittest.main()


class StateWiring(unittest.TestCase):
    ME, PEER = "192.0.2.5", "203.0.113.9"

    def state(self, attr):
        from pewpew import server
        from pewpew.geo import Geo
        from pewpew.store import Store
        st = server.State(Geo(None, None), Store(":memory:"), {self.ME}, "192.0.2.1", {"udp": set(), "tcp_self": set()})
        st.attr = attr
        return st

    def rec(self, src, dst, sport, dport, tr="tcp"):
        from tests.test_state import rec
        return rec(src, dst, sport, dport, tr=tr, ts=100.0)

    def test_credits_the_remote_end_in_both_directions(self):
        a = procs.Attribution(reader=lambda: {("tcp", 50000, self.PEER, 443): ("curl", 5)}, clock=lambda: 0)
        a.refresh()
        st = self.state(a)
        st.ingest(self.rec(self.ME, self.PEER, 50000, 443))
        st.ingest(self.rec(self.PEER, self.ME, 443, 50000))
        st.ingest(self.rec(self.ME, self.PEER, 50001, 443))      # another port: no match
        st.ingest(self.rec(self.ME, self.PEER, 50000, 443, tr="udp"))   # same ports, other protocol
        d = st.host_detail(self.PEER)
        self.assertEqual(d["apps"], [{"name": "curl", "count": 2, "last": 100.0}])
        self.assertEqual(st.host_traffic([self.PEER])[self.PEER]["apps"][0]["name"], "curl")
        self.assertNotIn("apps", st.host_detail(self.ME))

    def test_names_stay_out_of_snapshots_and_the_store(self):
        a = procs.Attribution(reader=lambda: {("tcp", 50000, self.PEER, 443): ("secretapp", 5)}, clock=lambda: 0)
        a.refresh()
        st = self.state(a)
        st.ingest(self.rec(self.ME, self.PEER, 50000, 443))
        self.assertNotIn("secretapp", repr(st.snapshot()))
        self.assertNotIn("secretapp", repr(st.host_meta([self.PEER])))

    def test_off_means_no_apps_in_any_payload(self):
        st = self.state(None)
        st.ingest(self.rec(self.ME, self.PEER, 50000, 443))
        self.assertNotIn("apps", st.host_detail(self.PEER))
        self.assertNotIn("apps", st.host_traffic([self.PEER])[self.PEER])

    def test_flag_is_off_by_default_and_live_only(self):
        from types import SimpleNamespace as NS

        from pewpew import server
        self.assertFalse(server.want_apps(NS(apps=False, source="tshark")))
        self.assertTrue(server.want_apps(NS(apps=True, source="tshark")))
        self.assertFalse(server.want_apps(NS(apps=True, source="pcap")))
        self.assertFalse(server.want_apps(NS(apps=True, source="demo")))
