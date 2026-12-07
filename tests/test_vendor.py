"""The page works offline: nothing is loaded from a CDN, and every vendored file it references is served."""
import base64
import contextlib
import hashlib
import importlib.util
import io
import json
import os
import re
import tarfile
import unittest

from pewpew.api import frontend, web
from tests import test_http

STATIC = web.STATIC
VENDOR = os.path.join(STATIC, "vendor")
SCRIPT = os.path.join(os.path.dirname(STATIC), "..", "scripts", "fetch_vendor.py")
HAVE = not frontend.missing(VENDOR)   # a fresh clone or CI has none: scripts/fetch_vendor.py downloads them
need_files = unittest.skipUnless(HAVE, "vendored files not fetched (uv run python scripts/fetch_vendor.py)")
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
        libs = ["../" + n for n in sorted(os.listdir(STATIC)) if n.startswith("lib") and n.endswith(".js")]
        for name in sorted(os.listdir(os.path.join(STATIC, "js"))) + libs:
            src = read(os.path.join("js", name))
            for m in re.finditer(r"""fetch\(\s*[`'"]https?://""", src):
                self.fail(f"{name} fetches an external URL: {src[m.start():m.start() + 80]!r}")
        self.assertNotIn("cdn.jsdelivr.net", read("js/canvas.js"))

    def test_page_explains_missing_files(self):
        html = read("index.html")
        self.assertIn("scripts/fetch_vendor.py", html)
        self.assertIn("--cdn", html)
        self.assertIn("vendorMissing", read("js/canvas.js"))   # a failed base map shows it too

    @need_files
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

    @need_files
    def test_cdn_pins_match_the_vendored_files(self):
        for path, (_, integrity) in frontend.FILES.items():
            with self.subTest(path=path), open(os.path.join(STATIC, "vendor", path), "rb") as fh:
                self.assertEqual(integrity, "sha384-" + base64.b64encode(hashlib.sha384(fh.read()).digest()).decode())
        for path in frontend.FILES:
            self.assertTrue(frontend.FILES[path][0].split("@")[1][0].isdigit() or "@v" in frontend.FILES[path][0])   # exact versions

    @need_files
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


class FetchScriptTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("fetch_vendor", SCRIPT)
        cls.fv = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.fv)

    def main(self, argv):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return self.fv.main(argv)

    def test_manifest_is_pinned_and_consistent(self):
        for _name, version, integrity, files in self.fv.TARBALLS:
            self.assertRegex(version, r"^\d+\.\d+\.\d+$")
            self.assertRegex(integrity, r"^sha512-[A-Za-z0-9+/]{86}==$")
            self.assertTrue(all(m.startswith("package/") for m in files))
        want = self.fv.expected()
        self.assertEqual(len(want), 11)
        for rel, h in want.items():
            self.assertRegex(h, r"^[0-9a-f]{64}$")
            self.assertFalse(rel.startswith(("/", "..")) or ".." in rel.split("/"))
        self.assertTrue(set(frontend.FILES) <= set(want))   # everything --cdn can name is also fetched
        with open(os.path.join(VENDOR, "README.md"), encoding="utf-8") as fh:
            readme = fh.read()
        for rel, h in want.items():
            self.assertIn(f"{h}  {rel}", readme)   # the documented hashes are the script's

    def test_integrity_and_member_reading(self):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tf:
            info = tarfile.TarInfo("package/a.txt")
            info.size = 2
            tf.addfile(info, io.BytesIO(b"hi"))
            link = tarfile.TarInfo("package/link")
            link.type, link.linkname = tarfile.SYMTYPE, "/etc/passwd"
            tf.addfile(link)
        data = buf.getvalue()
        self.assertEqual(self.fv.members(data, ["package/a.txt"]), {"package/a.txt": b"hi"})
        with self.assertRaises(SystemExit):
            self.fv.members(data, ["package/link"])   # only regular files are read
        import base64
        import hashlib
        good = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
        self.fv.check_integrity(data, good, "x")
        with self.assertRaises(SystemExit):
            self.fv.check_integrity(data + b"x", good, "x")

    def test_check_reports_missing_and_changed_files(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(self.main(["--check", "--dest", d]), 1)
            if HAVE:
                for rel in self.fv.expected():
                    os.makedirs(os.path.dirname(os.path.join(d, rel)), exist_ok=True)
                    with open(os.path.join(VENDOR, rel), "rb") as src, open(os.path.join(d, rel), "wb") as dst:
                        dst.write(src.read())
                self.assertEqual(self.main(["--check", "--dest", d]), 0)
                with open(os.path.join(d, "d3.min.js"), "ab") as fh:
                    fh.write(b"//")
                self.assertEqual(self.main(["--check", "--dest", d]), 1)

    def test_missing_lists_what_is_absent(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(frontend.missing(d), sorted(frontend.FILES))
