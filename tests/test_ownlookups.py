import json
import os
import queue
import socket
import sqlite3
import tempfile
import time
import unittest

from pewpew import state
from pewpew.geoip.geo import Geo
from pewpew.packets import netaddr, ownlookups
from pewpew.packets.ownlookups import Registry
from pewpew.store import Store

ME, PEER, GW = "192.0.2.10", "198.51.100.7", "192.0.2.1"


def pkt(src, dst, sport, dport, tr="tcp", **kw):
    return {"src": src, "dst": dst, "sport": sport, "dport": dport, "tr": tr, **kw}


def row(src, dst, sport, dport, length=100, **kw):
    """A classified packet, as ingest takes it."""
    return pkt(src, dst, sport, dport, ts=time.time(), len=length, enc="enc", err=0, errk="", cat="tls", proto="TLS",
               info="", smac="", dmac="", vendor="", sni="", qname="", answers=[], dhcp_name="", **kw)


class Clock:
    t = 1000.0

    def __call__(self):
        return self.t


class RegistryTests(unittest.TestCase):
    def test_matches_one_connection_both_ways_and_nothing_else(self):
        reg = Registry()
        reg.add("tcp", ME, 50000, PEER, 443)
        me = {ME}
        self.assertEqual(reg.matches(pkt(ME, PEER, 50000, 443), me), "out")
        self.assertEqual(reg.matches(pkt(PEER, ME, 443, 50000), me), "in")
        self.assertIsNone(reg.matches(pkt(ME, PEER, 50001, 443), me))      # another program, same service
        self.assertIsNone(reg.matches(pkt(ME, "198.51.100.8", 50000, 443), me))
        self.assertIsNone(reg.matches(pkt(ME, PEER, 50000, 443, "udp"), me))
        self.assertIsNone(reg.matches(pkt("203.0.113.5", PEER, 50000, 443), me))   # same ports from another machine

    def test_unknown_local_address_means_this_machine(self):
        reg = Registry()
        reg.add("tcp", "0.0.0.0", 50000, PEER, 443)
        self.assertEqual(reg.matches(pkt(ME, PEER, 50000, 443), {ME}), "out")
        self.assertIsNone(reg.matches(pkt("203.0.113.5", PEER, 50000, 443), {ME}))

    def test_ipv6_spelling(self):
        reg = Registry()
        reg.add("tcp", "2001:DB8:0:0::1", 50000, "2001:db8:0::2%en0", 443)
        self.assertEqual(reg.matches(pkt("2001:db8::1", "2001:db8::2", 50000, 443), set()), "out")

    def test_idle_connections_expire_and_busy_ones_stay(self):
        clk = Clock()
        reg = Registry(ttl=10, clock=clk)
        reg.add("tcp", ME, 50000, PEER, 443)
        for _ in range(5):
            clk.t += 8
            self.assertEqual(reg.matches(pkt(ME, PEER, 50000, 443), {ME}), "out")
        clk.t += 11
        self.assertIsNone(reg.matches(pkt(ME, PEER, 50000, 443), {ME}))
        self.assertEqual(len(reg), 0)

    def test_bounded(self):
        reg = Registry(maxsize=3)
        for port in range(10):
            reg.add("tcp", ME, port, PEER, 443)
        self.assertEqual(len(reg), 3)
        self.assertEqual(reg.matches(pkt(ME, PEER, 9, 443), {ME}), "out")


class HookTests(unittest.TestCase):
    """On loopback only: nothing leaves the machine."""

    def setUp(self):
        self.reg = Registry()
        ownlookups.install(self.reg)
        self.addCleanup(ownlookups.uninstall)
        self.srv = socket.socket()
        self.addCleanup(self.srv.close)
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen()
        self.port = self.srv.getsockname()[1]

    def check(self, client):
        lport = client.getsockname()[1]
        self.assertEqual(self.reg.matches(pkt("127.0.0.1", "127.0.0.1", lport, self.port), set()), "out")

    def test_create_connection_is_recorded(self):
        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as c:
            self.check(c)

    def test_connect_by_name_and_connect_ex_are_recorded(self):
        with socket.socket() as c:
            c.connect(("localhost", self.port))
            self.check(c)
        with socket.socket() as c:
            self.assertEqual(c.connect_ex(("127.0.0.1", self.port)), 0)
            self.check(c)

    def test_a_refused_connection_still_raises_and_is_recorded(self):
        self.srv.close()
        with self.assertRaises(OSError), socket.socket() as c:
            c.connect(("127.0.0.1", self.port))
        self.assertEqual(len(self.reg), 1)

    def test_uninstall_restores(self):
        ownlookups.uninstall()
        with socket.create_connection(("127.0.0.1", self.port), timeout=5):
            pass
        self.assertEqual(len(self.reg), 0)


class StateTests(unittest.TestCase):
    def setUp(self):
        netaddr.set_demo(True)   # documentation addresses count as remote hosts
        self.addCleanup(netaddr.set_demo, False)
        self.store = Store(":memory:")
        self.st = state.State(Geo(None, None), self.store, {ME}, GW, {"udp": set(), "tcp_self": set()})
        self.st.own_lookups = Registry()
        self.st.own_lookups.add("tcp", ME, 50000, PEER, 443)

    def own(self):
        self.st.ingest(row(ME, PEER, 50000, 443, 300))
        self.st.ingest(row(PEER, ME, 443, 50000, 700))

    def user(self, dst=PEER):
        self.st.ingest(row(ME, dst, 50123, 443, 40))

    def bytes_seen(self, own=None):
        if own is not None:
            self.st.include_own = own
        return sum(g["bytes"] for g in self.st.hits_report(3600, "host")["rows"])

    def test_hidden_by_default_everywhere_but_kept_for_history(self):
        self.own()
        self.assertEqual((self.st.hosts, self.st.flows, self.st.total_bytes, self.st.flush()[0]), ({}, {}, 0, []))
        self.assertEqual(self.st.own_pkts, 2)
        self.assertEqual(self.bytes_seen(), 0)
        self.assertEqual(self.bytes_seen(own=True), 1000)   # the switch reaches traffic that was hidden when seen
        self.assertEqual(self.bytes_seen(own=False), 0)

    def test_the_users_own_connection_to_the_same_address_is_shown(self):
        self.own()
        self.user()
        self.assertEqual(self.st.hosts[PEER].bytes_in + self.st.hosts[PEER].bytes_out, 40)
        self.assertEqual(self.bytes_seen(), 40)

    def test_included_then_hidden_again(self):
        q = queue.Queue()
        self.st.clients.append(q)
        self.st.set_include_own(True)
        self.own()
        self.user("203.0.113.9")
        self.assertEqual(self.st.total_bytes, 1040)
        self.assertIn(PEER, self.st.hosts)
        self.st.set_include_own(False)
        self.assertNotIn(PEER, self.st.hosts)
        self.assertIn("203.0.113.9", self.st.hosts)
        self.assertEqual({k for e in self.st.flush()[0] for k in e[:2]}, {ME, "203.0.113.9"})
        q.get_nowait()
        told = json.loads(q.get_nowait()[len("data: "):])["own"]
        self.assertEqual((told["include"], told["hosts"]), (False, [PEER]))
        self.assertEqual(self.bytes_seen(), 40)
        self.assertEqual(self.bytes_seen(own=True), 1040)   # counted once, not in both tables

    def test_a_host_with_other_traffic_stays(self):
        self.st.set_include_own(True)
        self.own()
        self.user()
        self.st.set_include_own(False)
        self.assertIn(PEER, self.st.hosts)

    def test_tcp_traceroute_probes_and_their_answers_are_dropped(self):
        class Tracing:
            def tracing_targets(self):
                return {PEER}
        self.st.lookups = Tracing()
        self.assertFalse(self.st.is_excluded(pkt(ME, PEER, 51000, 443, syn=True, ack=False, ttl=64)))   # an ordinary SYN
        self.assertFalse(self.st.is_excluded(pkt(PEER, ME, 443, 51001, syn=True, ack=True, ttl=50)))
        self.assertTrue(self.st.is_excluded(pkt(ME, PEER, 51001, 443, syn=True, ack=False, ttl=7)))
        self.assertTrue(self.st.is_excluded(pkt(PEER, ME, 443, 51001, syn=True, ack=True, ttl=50)))


class StoreTests(unittest.TestCase):
    def test_an_older_database_gains_the_tables_and_keeps_its_rows(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "old.sqlite")
            Store(path).add_hits([(int(time.time()), ME, PEER, "tls", "tcp", "enc", 0, "out", 443, 1, 10)])
            db = sqlite3.connect(path)
            db.executescript("DROP TABLE own_hits; DROP TABLE settings;")
            db.close()
            s = Store(path)
            self.assertEqual(len(s.query_hits(0)), 1)
            self.assertEqual(len(s.query_hits(0, own=True)), 1)
            self.assertIsNone(s.setting("include_own"))
            s.set_setting("include_own", True)
            self.assertIs(s.setting("include_own"), True)

    def test_own_history_is_pruned_with_the_rest(self):
        s = Store(":memory:")
        s.add_hits([(0, ME, PEER, "tls", "tcp", "enc", 0, "out", 443, 1, 10)], own=True)
        s.prune(3600)
        self.assertEqual(s.query_hits(0, own=True), [])


if __name__ == "__main__":
    unittest.main()
