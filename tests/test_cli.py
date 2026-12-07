"""The command line: the help text must format (argparse reads a bare % in a help string as a format code)."""
import unittest

from pewpew import server
from pewpew.cli import build_parser


class Help(unittest.TestCase):
    def test_help_formats_and_keeps_the_percent_sign(self):
        text = build_parser(server.__doc__).format_help()
        self.assertIn("--port", text)
        self.assertEqual(" ".join(text.split()).count("stops at 95% and"), 1)
        self.assertNotIn("option_strings", text, "a help string with a bare % printed the option as a dict")


if __name__ == "__main__":
    unittest.main()
