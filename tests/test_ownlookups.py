import socket
import unittest

from pewpew import ownlookups
from pewpew.ownlookups import Registry

ME, PEER = "192.0.2.10", "198.51.100.7"


def pkt(src, dst, sport, dport, tr="tcp"):
    return {"src": src, "dst": dst, "sport": sport, "dport": dport, "tr": tr}


class Clock:
    t = 1000.0

    def __call__(self):
        return self.t


class RegistryTests(unittest.TestCase):
    def test_matches_both_directions_on_lookup_ports_only(self):
        reg = Registry()
        reg.add(PEER)
        me = {ME}
        self.assertTrue(reg.matches(pkt(ME, PEER, 50000, 443), me))
        self.assertTrue(reg.matches(pkt(PEER, ME, 443, 50000), me))
        self.assertFalse(reg.matches(pkt(ME, PEER, 50000, 22), me))        # other service on the same address
        self.assertFalse(reg.matches(pkt(ME, PEER, 50000, 443, "udp"), me))
        self.assertFalse(reg.matches(pkt("203.0.113.5", PEER, 1, 443), me))  # not from this machine

    def test_expires_and_is_bounded(self):
        clk = Clock()
        reg = Registry(ttl=10, maxsize=3, clock=clk)
        reg.add(PEER)
        clk.t += 11
        self.assertNotIn(PEER, reg)
        for i in range(10):
            clk.t += 1
            reg.add(f"203.0.113.{i}")
        self.assertLessEqual(len(reg), 3)
        self.assertIn("203.0.113.9", reg)

    def test_getaddrinfo_wrapper_records_results(self):
        reg = Registry()
        real = socket.getaddrinfo
        socket.getaddrinfo = lambda *a, **k: [(socket.AF_INET, 1, 6, "", (PEER, 443))]
        try:
            ownlookups.install(reg)
            socket.getaddrinfo("example.invalid", 443)
        finally:
            ownlookups.uninstall()
            socket.getaddrinfo = real
        self.assertIn(PEER, reg)

    def test_state_drops_own_lookup_flows_unless_disabled(self):
        from pewpew import server
        from pewpew.geo import Geo
        from pewpew.store import Store
        reg = Registry()
        reg.add(PEER)
        st = server.State(Geo(None, None), Store(":memory:"), {ME}, "192.0.2.1", {"udp": set(), "tcp_self": set()})
        r = pkt(ME, PEER, 50000, 443)
        self.assertFalse(st.is_excluded(dict(r)))     # off by default (--show-own-lookups)
        st.own_lookups = reg
        self.assertTrue(st.is_excluded(dict(r)))


if __name__ == "__main__":
    unittest.main()
