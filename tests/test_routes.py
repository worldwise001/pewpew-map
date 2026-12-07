"""The route table: every (method, path) the server answers, pinned so a refactor cannot drop or add one unnoticed."""
import ast
import pathlib
import unittest

from pewpew import server

ROUTES = {
    ("GET", "/events"), ("GET", "/metrics"),
    ("GET", "/api/about"), ("GET", "/api/asn"), ("GET", "/api/autotrace"), ("GET", "/api/cities"), ("GET", "/api/flow"),
    ("GET", "/api/health"), ("GET", "/api/hits"), ("GET", "/api/host"), ("GET", "/api/info"), ("GET", "/api/infra"),
    ("GET", "/api/ipinfo"), ("GET", "/api/ping"), ("GET", "/api/placement"), ("GET", "/api/pops"),
    ("GET", "/api/providers"), ("GET", "/api/routes"), ("GET", "/api/runs"), ("GET", "/api/search/places"),
    ("GET", "/api/shodan"), ("GET", "/api/snapshot"), ("GET", "/api/suggestions"), ("GET", "/api/through"),
    ("GET", "/api/topology"), ("GET", "/api/trace"), ("GET", "/api/trace/custom"),
    ("POST", "/api/trace"),
}


def compared_paths(fn):
    """The string literals a function compares `u.path` with (`if u.path == "/api/x":`)."""
    out = set()
    for n in ast.walk(fn):
        if (isinstance(n, ast.Compare) and isinstance(n.left, ast.Attribute) and n.left.attr == "path"
                and len(n.ops) == 1 and isinstance(n.ops[0], ast.Eq) and isinstance(n.comparators[0], ast.Constant)):
            out.add(n.comparators[0].value)
    return out


def route_table():
    """(method, path) pairs: from the handler's GET/POST tables where it has them, else from the if-chains."""
    h = server.Handler
    if hasattr(h, "GET") and hasattr(h, "POST"):
        return {("GET", p) for p in h.GET} | {("POST", p) for p in h.POST}
    tree = ast.parse(pathlib.Path(server.__file__).read_text(encoding="utf-8"))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "Handler")
    fns = {n.name: n for n in cls.body if isinstance(n, ast.FunctionDef)}
    return {("GET", p) for p in compared_paths(fns["_do_get"])} | {("POST", p) for p in compared_paths(fns["_do_post"])}


class RouteTableTest(unittest.TestCase):
    def test_the_routes_are_exactly_these(self):
        self.assertEqual(route_table(), ROUTES)

    def test_every_route_has_a_handler(self):
        h = server.Handler
        for method in ("GET", "POST"):
            for path, name in getattr(h, method, {}).items():
                with self.subTest(method=method, path=path):
                    self.assertTrue(callable(getattr(h, name, None)), name)


if __name__ == "__main__":
    unittest.main()
