"""The route table: every (method, path) the server answers, pinned so a refactor cannot drop or add one unnoticed."""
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
    ("POST", "/api/trace"), ("POST", "/api/own"),
}


def route_table():
    """(method, path) pairs from the handler's GET and POST tables."""
    h = server.Handler
    return {("GET", p) for p in h.GET} | {("POST", p) for p in h.POST}


class RouteTableTest(unittest.TestCase):
    def test_the_routes_are_exactly_these(self):
        self.assertEqual(route_table(), ROUTES)

    def test_every_route_has_a_handler(self):
        h = server.Handler
        for method in ("GET", "POST"):
            for path, name in getattr(h, method).items():
                with self.subTest(method=method, path=path):
                    self.assertTrue(callable(getattr(h, name, None)), name)


if __name__ == "__main__":
    unittest.main()
