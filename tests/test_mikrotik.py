import unittest
from unittest import mock

from pewpew.reference import mikrotik


def snap(host, ident, macs, hosts=(), neighbors=(), arp=(), leases=()):
    return {"host": host, "identity": ident, "model": "CRS",
            "ifaces": [{"mac-address": m} for m in macs], "hosts": list(hosts), "neighbors": list(neighbors),
            "arp": list(arp), "leases": list(leases)}


class TopologyTest(unittest.TestCase):
    def test_build(self):
        core = snap("10.0.0.1", "core", ["AA:00:00:00:00:01"],
                    hosts=[{"mac-address": "aa:00:00:00:00:02", "on-interface": "ether2"},   # the other switch
                           {"mac-address": "bb:00:00:00:00:09", "on-interface": "ether2"},   # learned via uplink
                           {"mac-address": "bb:00:00:00:00:01", "on-interface": "ether5"}],
                    neighbors=[{"mac-address": "AA:00:00:00:00:02", "interface": "ether2,bridge", "identity": "desk"},
                               {"mac-address": "cc:00:00:00:00:01", "interface": "ether7", "identity": "ap-hall",
                                "address": "10.0.0.50"}],
                    arp=[{"address": "10.0.0.20", "mac-address": "BB:00:00:00:00:01"}],
                    leases=[{"mac-address": "bb:00:00:00:00:01", "host-name": "nas", "active-address": "10.0.0.20"},
                            {"mac-address": "bb:00:00:00:00:09", "comment": "Office PC", "address": "10.0.0.21"}])
        desk = snap("10.0.0.2", "desk", ["aa:00:00:00:00:02"],
                    hosts=[{"mac-address": "bb:00:00:00:00:09", "on-interface": "ether3"},
                           {"mac-address": "aa:00:00:00:00:01", "on-interface": "ether1"},
                           {"mac-address": "dd:00:00:00:00:01", "interface": "ether4", "local": "true"}],
                    neighbors=[{"mac-address": "aa:00:00:00:00:01", "interface": "ether1"}])
        t = mikrotik.build_topology([core, desk])
        self.assertEqual({s["id"] for s in t["switches"]}, {"core", "desk"})
        self.assertEqual(t["links"], [{"a": "core", "b": "desk", "a_port": "ether2", "b_port": "ether1"}])
        self.assertEqual(t["attach"]["bb:00:00:00:00:01"], {"switch": "core", "port": "ether5"})
        self.assertEqual(t["attach"]["bb:00:00:00:00:09"], {"switch": "desk", "port": "ether3"})
        self.assertEqual(t["attach"]["cc:00:00:00:00:01"], {"switch": "core", "port": "ether7"})
        self.assertEqual(t["attach"]["aa:00:00:00:00:01"]["port"], "self")
        self.assertNotIn("dd:00:00:00:00:01", t["attach"])
        self.assertEqual(t["names"]["bb:00:00:00:00:01"], "nas")
        self.assertEqual(t["names"]["bb:00:00:00:00:09"], "Office PC")
        self.assertEqual(t["names"]["cc:00:00:00:00:01"], "ap-hall")
        self.assertEqual(t["ip_mac"]["10.0.0.20"], "bb:00:00:00:00:01")
        self.assertEqual(t["ip_mac"]["10.0.0.50"], "cc:00:00:00:00:01")


class RouterOSTest(unittest.TestCase):
    def test_url_and_repr_hide_credentials(self):
        r = mikrotik.RouterOS("https://pewpew:s3cret@10.0.0.2:8443")
        self.assertEqual(r.base, "https://10.0.0.2:8443/rest")
        self.assertEqual((r.user, r.password), ("pewpew", "s3cret"))
        self.assertNotIn("s3cret", repr(r))
        r2 = mikrotik.RouterOS("10.0.0.3", password="pw", insecure=True)
        self.assertEqual((r2.base, r2.user, r2.password), ("https://10.0.0.3/rest", "admin", "pw"))

    def test_ipv6_literal_keeps_its_brackets(self):
        self.assertEqual(mikrotik.RouterOS("https://pewpew@[2001:db8::2]:8443").base, "https://[2001:db8::2]:8443/rest")
        self.assertEqual(mikrotik.RouterOS("[2001:db8::2]").base, "https://[2001:db8::2]/rest")

    def test_poller_collects_errors(self):
        p = mikrotik.TopologyPoller(["https://u@10.0.0.9"])
        with mock.patch.object(mikrotik.RouterOS, "get", side_effect=RuntimeError("10.0.0.9/x: timed out")):
            t = p.poll_once()
        self.assertEqual(t["switches"], [])
        self.assertIn("timed out", t["errors"][0])
        self.assertEqual(p.get()["errors"], t["errors"])

    def test_poller_snapshot(self):
        answers = {"/system/identity": {"name": "core"}, "/system/resource": {"board-name": "CRS326"},
                   "/interface": [{"mac-address": "aa:00:00:00:00:01"}]}
        p = mikrotik.TopologyPoller(["https://u@10.0.0.1"])
        seen = []
        p.on_update = seen.append
        with mock.patch.object(mikrotik.RouterOS, "get", side_effect=lambda path: answers.get(path, [])):
            t = p.poll_once()
        self.assertEqual(t["switches"][0]["model"], "CRS326")
        self.assertEqual(seen, [t])

    def test_from_env(self):
        with mock.patch.dict("os.environ", {"PEWPEW_MIKROTIK": "https://u@10.0.0.1, ", "PEWPEW_MIKROTIK_PASSWORD": "x"}):
            p = mikrotik.from_env_and_args([], False, 30)
        self.assertEqual(len(p.devices), 1)
        self.assertEqual(p.devices[0].password, "x")
        with mock.patch.dict("os.environ", {}, clear=True):
            self.assertIsNone(mikrotik.from_env_and_args([], False, 30))


if __name__ == "__main__":
    unittest.main()
