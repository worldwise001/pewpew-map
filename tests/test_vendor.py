"""The page works offline: nothing is loaded from a CDN, and every vendored file it references is served."""
import base64
import hashlib
import json
import os
import re

from pewpew import frontend, server
from tests import test_http

STATIC = server.STATIC
EXTERNAL = re.compile(r"""(?:src|href)\s*=\s*["'](?:https?:)?//""", re.I)


def read(rel):
    with open(os.path.join(STATIC, rel), encoding="utf-8") as fh:
        return fh.read()


class VendorTest(test_http.HTTPTest):
    def test_index_loads_nothing_external(self):
        html = read("index.html")
        self.assertIsNone(EXTERNAL.search(html))
        self.assertNotIn("cdn.jsdelivr.net", html)

    def test_scripts_do_not_fetch_external_urls(self):
        for name in sorted(os.listdir(os.path.join(STATIC, "js"))) + ["../lib.js"]:
            src = read(os.path.join("js", name))
            for m in re.finditer(r"""fetch\(\s*[`'"]https?://""", src):
                self.fail(f"{name} fetches an external URL: {src[m.start():m.start() + 80]!r}")
        self.assertNotIn("cdn.jsdelivr.net", read("js/canvas.js"))

    def test_every_vendor_path_is_served(self):
        paths = set(re.findall(r"""["'](/vendor/[^"']+)""", read("index.html")))
        paths |= {"/vendor/" + p for p in re.findall(r"""vendored\('([^']+)'""", read("js/canvas.js"))}
        self.assertGreaterEqual(len(paths), 7)
        for p in sorted(paths):
            with self.subTest(path=p):
                self.assertEqual(self.get(p)[0], 200)

    def test_default_serves_index_unchanged(self):
        _, _, body = self.get("/")
        self.assertEqual(body.decode(), read("index.html"))
        self.assertNotIn(b"PEWPEW_CDN", body)

    def test_cdn_pins_match_the_vendored_files(self):
        for path, (_, integrity) in frontend.FILES.items():
            with self.subTest(path=path), open(os.path.join(STATIC, "vendor", path), "rb") as fh:
                self.assertEqual(integrity, "sha384-" + base64.b64encode(hashlib.sha384(fh.read()).digest()).decode())
        for path in frontend.FILES:
            self.assertTrue(frontend.FILES[path][0].split("@")[1][0].isdigit() or "@v" in frontend.FILES[path][0])   # exact versions

    def test_licences_ship_with_the_files(self):
        for name in ("d3.txt", "topojson-client.txt", "world-atlas.txt", "natural-earth.md"):
            with self.subTest(name=name):
                self.assertEqual(self.get("/vendor/LICENSES/" + name)[0], 200)
        self.assertEqual(self.get("/vendor/README.md")[0], 200)


class CdnTest(test_http.HTTPTest):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.httpd.RequestHandlerClass.frontend = "cdn"

    def test_index_names_jsdelivr_with_sri(self):
        html = self.get("/")[2].decode()
        scripts = re.findall(r"<script[^>]*src=\"https://[^>]*>", html)   # the local js/*.js stay local
        self.assertEqual(len(scripts), 2)
        for tag in scripts:
            with self.subTest(tag=tag):
                self.assertIn('src="https://cdn.jsdelivr.net/npm/', tag)
                self.assertIn('crossorigin="anonymous"', tag)
                self.assertRegex(tag, r'integrity="sha384-[A-Za-z0-9+/]+=*"')
        self.assertNotIn("/vendor/", html.replace("PEWPEW_CDN", ""))
        self.assertLess(html.index("PEWPEW_CDN"), html.index("d3@7.9.0"))   # set before the scripts that read it
        table = json.loads(re.search(r"window\.PEWPEW_CDN=(\{.*?\});</script>", html).group(1))
        self.assertEqual(len(table), 5)
        for entry in table.values():
            self.assertTrue(entry["url"].startswith("https://cdn.jsdelivr.net/"))
            self.assertTrue(entry["integrity"].startswith("sha384-"))
        self.assertEqual(self.get("/vendor/d3.min.js")[0], 200)   # still served: a mixed setup never 404s
