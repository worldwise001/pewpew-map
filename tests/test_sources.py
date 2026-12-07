"""Every module compiles, and the pieces of server.py that a bad merge once mangled still work."""
import ast
import pathlib
import types
import unittest

from pewpew import server

ROOT = pathlib.Path(server.__file__).resolve().parent


class SourcesTest(unittest.TestCase):
    def test_every_module_compiles(self):
        for p in sorted(ROOT.rglob("*.py")):
            compile(p.read_text(encoding="utf-8"), str(p), "exec")

    def test_pewpath_info_names_the_running_pewpath(self):
        i = server.pewpath_info()
        self.assertEqual(set(i), {"version", "path", "published"})
        self.assertIsInstance(i["published"], bool)

    def test_fine_asns_returns_datacenter_and_hosting_networks(self):
        hints = types.SimpleNamespace(own_datacenter_asns=(64500,), provider_asns={64501: "host", 64502: "isp"},
                                      provider_kinds={"host": "hosting", "isp": "access"})
        self.assertEqual(server.fine_asns(hints), {64500, 64501})

    def test_api_info_gets_the_pewpath_key_unconditionally(self):
        """main() builds the /api/info dict: the key must be in that literal, not inside an `if poller:` block."""
        tree = ast.parse((ROOT / "server.py").read_text(encoding="utf-8"))
        main = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "main")
        info = next(n.value for n in ast.walk(main) if isinstance(n, ast.Assign)
                    and any(isinstance(t, ast.Name) and t.id == "info" for t in n.targets) and isinstance(n.value, ast.Dict))
        keys = [k.value for k in info.keys if isinstance(k, ast.Constant)]
        self.assertIn("pewpath", keys)


if __name__ == "__main__":
    unittest.main()
