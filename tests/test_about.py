import json
import subprocess
import unittest
from types import SimpleNamespace

from pewpew import __version__
from pewpew.api import about

SECRET = "SENTINEL-SECRET-xyz"


class FakeDb:
    def __init__(self, t, flavour="maxmind", built=1_700_000_000, path="/home/someone/GeoLite2-City.mmdb"):
        self.db_type, self.flavour, self.built, self.path = t, flavour, built, path


class AboutTests(unittest.TestCase):
    def facts(self, **kw):
        geo = SimpleNamespace(cities=[FakeDb("GeoLite2-City")], asn=FakeDb("GeoLite2-ASN"), api=SimpleNamespace(token=SECRET))
        pp = SimpleNamespace(__version__="0.9", __file__="/home/someone/code/pewpath/pewpath/__init__.py")
        t = [1000.0]
        f = about.Facts(root=".", pewpath_mod=pp, geo=geo, info={"source": "tshark", "iface": "en0", "apps": True, "home": [1.5, 2.5]},
                        retention=604800, clock=lambda: t[0], git=lambda root: {"commit": "abc1234", "dirty": True}, **kw)
        t[0] = 1090.0
        return f

    def test_versions_sources_and_uptime(self):
        d = self.facts().payload({"month": "2026-12", "used": 5, "limit": 100, "token": SECRET})
        self.assertEqual(d["pewpew"], {"version": __version__, "git": {"commit": "abc1234", "dirty": True}})
        self.assertEqual(d["pewpath"], {"version": "0.9", "kind": "local checkout"})
        self.assertEqual(d["capture"], {"source": "tshark", "iface": "en0", "apps": True, "retention": 604800,
                                        "line": "traffic source: tshark on en0 (live capture)"})
        self.assertEqual([g["kind"] for g in d["geo"]], ["city", "asn", "api"])
        self.assertEqual(d["ipinfo"], {"month": "2026-12", "used": 5, "limit": 100})
        self.assertEqual(d["uptime"], 90)

    def test_nothing_private_leaves(self):
        text = json.dumps(self.facts().payload({"month": "m", "used": 1, "limit": 2, "token": SECRET}))
        for leak in (SECRET, "/home/someone", "someone", "1.5", "2.5"):
            self.assertNotIn(leak, text)

    def test_published_package_is_told_apart(self):
        self.assertEqual(about.pewpath_kind("/x/.venv/lib/python3.13/site-packages/pewpath/__init__.py"), "published package")
        self.assertEqual(about.pewpath_kind("/x/code/pewpath/pewpath/__init__.py"), "local checkout")

    def test_git_state_never_raises(self):
        def boom(*a, **k):
            raise FileNotFoundError("git")
        self.assertIsNone(about.git_state(".", run=boom))
        self.assertIsNone(about.git_state(".", run=lambda *a, **k: subprocess.CompletedProcess(a, 128, "", "not a repo")))

        def run(cmd, **k):
            return subprocess.CompletedProcess(cmd, 0, "abc1234\n" if "rev-parse" in cmd else " M file\n", "")
        self.assertEqual(about.git_state(".", run=run), {"commit": "abc1234", "dirty": True})
        clean = lambda cmd, **k: subprocess.CompletedProcess(cmd, 0, "abc1234\n" if "rev-parse" in cmd else "", "")
        self.assertEqual(about.git_state(".", run=clean), {"commit": "abc1234", "dirty": False})



class TrafficSourceLineTests(unittest.TestCase):
    line = staticmethod(about.traffic_source_line)

    def test_live_capture(self):
        self.assertEqual(self.line(source="tshark", iface="en0"), "traffic source: tshark on en0 (live capture)")
        self.assertEqual(self.line(source="tshark"), "traffic source: tshark on the default interface (live capture)")

    def test_filter_and_excluded_udp(self):
        got = self.line(source="tshark", iface="en0", custom_filter="host 10.1.2.3", exclude_udp={2055, 4739})
        self.assertEqual(got, "traffic source: tshark on en0 (live capture); filter: host 10.1.2.3; excluding udp 2055, 4739")

    def test_the_about_page_never_gets_the_filter_text(self):
        got = self.line(source="tshark", iface="en0", custom_filter="host 10.1.2.3", show_filter=False)
        self.assertEqual(got, "traffic source: tshark on en0 (live capture); custom capture filter")
        self.assertNotIn("10.1.2.3", got)
        self.assertEqual(self.line(source="tshark", iface="en0", custom_filter=True),
                         "traffic source: tshark on en0 (live capture); custom capture filter")

    def test_pcap_shows_the_file_name_not_the_path(self):
        got = self.line(source="pcap", pcap="/home/me/captures/x.pcap", speed=2.0)
        self.assertEqual(got, "traffic source: pcap file x.pcap (replayed at 2x speed, looping)")
        self.assertNotIn("/home/me", got)
        self.assertEqual(self.line(source="pcap"), "traffic source: pcap file ? (replayed at 1x speed, looping)")

    def test_demo_and_unknown(self):
        self.assertEqual(self.line(source="demo", exclude_udp={2055}), "traffic source: demo (synthetic traffic, not your network)")
        self.assertEqual(self.line(source="netflow"), "traffic source: netflow (unknown traffic source)")
        self.assertEqual(self.line(source=None), "traffic source: unknown (unknown traffic source)")

    def test_about_payload_carries_the_line_without_the_filter(self):
        pp = SimpleNamespace(__version__="0.9", __file__="/x/site-packages/pewpath/__init__.py")
        info = {"source": "tshark", "iface": "en0", "filtered": True, "excluding": [2055]}
        f = about.Facts(root=".", pewpath_mod=pp, geo=None, info=info, retention=3600, git=lambda r: None)
        line = f.payload()["capture"]["line"]
        self.assertEqual(line, "traffic source: tshark on en0 (live capture); custom capture filter; excluding udp 2055")


if __name__ == "__main__":
    unittest.main()
