"""scripts/fetch_geoip.py against a fake DB-IP: no network."""
import contextlib
import datetime
import gzip
import importlib.util
import io
import os
import tempfile
import unittest
import urllib.error
from unittest import mock

from pewpew.api import about
from pewpew.geoip.geo import MMDB, Geo
from tests.helpers import build_mmdb, city

SCRIPT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts", "fetch_geoip.py")
spec = importlib.util.spec_from_file_location("fetch_geoip", SCRIPT)
fg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fg)

TODAY = datetime.date(2026, 1, 15)
THIS, LAST = "dbip-city-lite-2026-01.mmdb", "dbip-city-lite-2025-12.mmdb"


class Response(io.BytesIO):
    def __init__(self, body, url):
        super().__init__(body)
        self.url = url

    def geturl(self):
        return self.url


class FetchGeoIPTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.dir = os.path.join(tmp.name, "geoip")
        self.asked, self.served, self.redirect = [], {}, None
        patch = mock.patch.object(fg.urllib.request, "urlopen", self.urlopen)
        patch.start()
        self.addCleanup(patch.stop)

    def urlopen(self, req, timeout):
        url = req.full_url
        self.asked.append(url.rsplit("/", 1)[1])
        body = self.served.get(url.rsplit("/", 1)[1])
        if body is None:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        return Response(body, self.redirect or url)

    def gz(self, db_type="DBIP-City-Lite"):
        p = build_mmdb(os.path.join(self.tmp, "made.mmdb"), [("192.0.2.0/24", city(1, 2, "AU", "Australia", "Town"))],
                       db_type=db_type)
        with open(p, "rb") as fh:
            return gzip.compress(fh.read())

    def fetch(self, force=False):
        with contextlib.redirect_stdout(io.StringIO()):
            return fg.fetch(self.dir, force, today=TODAY)

    def test_downloads_this_month_once(self):
        self.served[THIS + ".gz"] = self.gz()
        path = self.fetch()
        self.assertEqual(path, os.path.join(self.dir, THIS))
        db = MMDB(path)
        self.assertEqual(Geo(db).lookup("192.0.2.1")["city"], "Town")
        self.assertTrue(about.uses_dbip(Geo(db)))
        self.fetch()
        self.assertEqual(self.asked, [THIS + ".gz"])
        self.fetch(force=True)
        self.assertEqual(len(self.asked), 2)
        self.assertEqual(os.listdir(self.dir), [THIS])

    def test_falls_back_to_last_month_and_does_not_fetch_it_twice(self):
        self.served[LAST + ".gz"] = self.gz()
        self.assertEqual(self.fetch(), os.path.join(self.dir, LAST))
        self.fetch()
        self.assertEqual(self.asked, [THIS + ".gz", LAST + ".gz", THIS + ".gz"])

    def test_nothing_published(self):
        with self.assertRaisesRegex(SystemExit, "no City Lite file"):
            self.fetch()

    def test_a_bad_download_leaves_the_old_file_and_no_leftovers(self):
        self.served[THIS + ".gz"] = self.gz()
        path = self.fetch()
        with open(path, "rb") as fh:
            good = fh.read()
        whole = self.gz()
        for body, why in ((b"<html>sorry</html>", "gzip"), (whole[:len(whole) // 2], "end"),
                          (gzip.compress(b"not a database"), "cannot read"), (self.gz("DBIP-ASN-Lite"), "not a City")):
            with self.subTest(why=why):
                self.served[THIS + ".gz"] = body
                with self.assertRaisesRegex(SystemExit, f"(?i){why}"):
                    self.fetch(force=True)
                self.assertEqual(os.listdir(self.dir), [THIS])
                with open(path, "rb") as fh:
                    self.assertEqual(fh.read(), good)

    def test_size_caps(self):
        self.served[THIS + ".gz"] = self.gz()
        for name in ("MAX_DOWNLOAD", "MAX_UNPACKED"):
            with self.subTest(cap=name), mock.patch.object(fg, name, 10), self.assertRaisesRegex(SystemExit, "refusing"):
                self.fetch()
            self.assertEqual(os.listdir(self.dir), [])

    def test_https_only(self):
        with self.assertRaisesRegex(SystemExit, "non-https"):
            fg.download("http://example.com/x.gz", os.path.join(self.tmp, "x"))
        self.served[THIS + ".gz"] = self.gz()
        self.redirect = "http://example.com/x.gz"
        with self.assertRaisesRegex(SystemExit, "away from https"):
            self.fetch()

    def test_main_uses_the_environment_folder_and_prints_the_credit(self):
        name = fg.NAME % fg.months(datetime.datetime.now(datetime.timezone.utc).date())[0]
        self.served[name + ".gz"] = self.gz()
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"PEWPEW_GEOIP_DIR": self.dir}), contextlib.redirect_stdout(out):
            self.assertEqual(fg.main([]), 0)
        self.assertTrue(os.path.exists(os.path.join(self.dir, name)))
        self.assertIn("by itself", out.getvalue())
        self.assertIn(fg.ATTRIBUTION, out.getvalue())
        with mock.patch.dict(os.environ, {"PEWPEW_GEOIP_DIR": ""}):
            self.assertIn("--mmdb", fg.usage(os.path.join(self.dir, name)))


if __name__ == "__main__":
    unittest.main()
