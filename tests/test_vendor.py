"""The page works offline: nothing is loaded from a CDN, and every vendored file it references is served."""
import os
import re

from pewpew import server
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
        paths = set(re.findall(r"""["'`](/vendor/[^"'`$]+)""", read("index.html") + read("js/canvas.js")))
        self.assertTrue(paths)
        for p in sorted(paths):
            if p.endswith("ne_"):   # canvas.js builds the lakes names from this prefix
                paths.discard(p)
                paths.update(f"{p}{res}_lakes.geojson" for res in ("110m", "50m"))
        for p in sorted(paths):
            with self.subTest(path=p):
                self.assertEqual(self.get(p)[0], 200)

    def test_licences_ship_with_the_files(self):
        for name in ("d3.txt", "topojson-client.txt", "world-atlas.txt", "natural-earth.md"):
            with self.subTest(name=name):
                self.assertEqual(self.get("/vendor/LICENSES/" + name)[0], 200)
        self.assertEqual(self.get("/vendor/README.md")[0], 200)
