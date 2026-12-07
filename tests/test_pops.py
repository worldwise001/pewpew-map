import io
import unittest
import urllib.error
from unittest import mock

from pewpew.reference import pops


class FakeResp(io.BytesIO):
    def __init__(self, body=b"", headers=None):
        super().__init__(body)
        self.headers = headers or {}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class PopsTest(unittest.TestCase):
    def test_cloudflare_trace(self):
        body = b"fl=1\nh=1.1.1.1\nip=203.0.113.5\ncolo=YYZ\nloc=CA\n"
        with mock.patch("urllib.request.urlopen", return_value=FakeResp(body)):
            r = pops.probe("cloudflare")
        self.assertEqual((r["code"], r["city"], r["cc"]), ("YYZ", "Toronto", "CA"))

    def test_fastly_and_cloudfront_headers(self):
        with mock.patch("urllib.request.urlopen",
                        return_value=FakeResp(headers={"X-Served-By": "cache-iad-1, cache-fra-etou8220123-FRA"})):
            self.assertEqual(pops.probe("fastly")["city"], "Frankfurt")
        err = urllib.error.HTTPError("u", 403, "no", {"x-amz-cf-pop": "LHR61-P3"}, None)
        with err, mock.patch("urllib.request.urlopen", side_effect=err):
            self.assertEqual(pops.probe("cloudfront")["city"], "London")

    def test_failures(self):
        with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError("offline")):
            self.assertIn("error", pops.probe("cloudflare"))
        with mock.patch("urllib.request.urlopen", return_value=FakeResp(b"colo=ZZZ\n")):
            r = pops.probe("cloudflare")
        self.assertEqual(r["code"], "ZZZ")
        self.assertNotIn("lat", r)

    def test_finder_keeps_last_good(self):
        f = pops.PopFinder()
        with mock.patch.object(pops, "probe", side_effect=lambda p: {"provider": p, "code": "YYZ"}):
            f.poll_once()
        with mock.patch.object(pops, "probe", side_effect=lambda p: {"provider": p, "error": "x"}):
            f.poll_once()
        self.assertEqual(f.get()["cloudflare"]["code"], "YYZ")


if __name__ == "__main__":
    unittest.main()


class WhereAmITest(unittest.TestCase):
    def test_public_ip_geoip_then_pop_fallback(self):
        geo = mock.Mock()
        f = pops.PopFinder(geo=geo)
        trace = lambda p: {"provider": p, "code": "YYZ", "lat": 43.65, "lon": -79.38, "city": "Toronto",
                           "my_ip": "203.0.113.5" if p == "cloudflare" else None}
        geo.lookup.return_value = {"lat": 45.42, "lon": -75.70, "radius": 20, "city": "Ottawa"}
        with mock.patch.object(pops, "probe", side_effect=trace):
            f.poll_once()
        self.assertEqual(f.whereami()["city"], "Ottawa")
        self.assertNotIn("my_ip", json_dump(f.get()))                 # /api/pops never carries our public IP
        self.assertEqual(f.wan_ip(), "203.0.113.5")                    # only the home panel asks for it
        geo.lookup.return_value = {"lat": 37.75, "lon": -97.82, "radius": 1000, "cc": "US"}   # country-only
        with mock.patch.object(pops, "probe", side_effect=trace):
            f.poll_once()
        self.assertEqual((f.whereami()["city"], f.whereami()["src"]), ("Toronto", "cloudflare PoP"))
        self.assertIsNone(pops.PopFinder().whereami())
        self.assertIsNone(pops.PopFinder().wan_ip())


def json_dump(x):
    import json
    return json.dumps(x)
