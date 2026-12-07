import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class PewpathDevTest(unittest.TestCase):
    def run_py(self, env_dev):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "pewpath"))
            with open(os.path.join(d, "pewpath", "__init__.py"), "w") as f:
                f.write("MARK = 'checkout'\n")
            env = {k: v for k, v in os.environ.items() if k != "PEWPATH_DEV"}
            if env_dev:
                env["PEWPATH_DEV"] = d
            r = subprocess.run([sys.executable, "-I", "-c", "import sys; sys.path.insert(0, %r); import pewpew, pewpath; "
                                "print(getattr(pewpath, 'MARK', 'installed'))" % ROOT],
                               capture_output=True, text=True, env=env, timeout=30)
            return r.stdout.strip()

    def test_the_checkout_wins_only_when_asked(self):
        self.assertEqual(self.run_py(True), "checkout")
        self.assertEqual(self.run_py(False), "installed")


if __name__ == "__main__":
    unittest.main()
