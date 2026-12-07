"""The web server under the routes: the request handler's checks (auth, Host header, the X-Pewpew action header), JSON
answers, static files, the event stream, and dispatch to the route methods a subclass lists in GET and POST."""
import base64
import hmac
import json
import os
import queue
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from ..trace import customtrace
from . import frontend

# The pewpew package folder (one up from this subpackage): static/ lives there.
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC = os.path.join(HERE, "static")


def static_rev():
    """A short id of the page files and this server process: an open page compares it between polls and offers a reload after a restart."""
    try:
        files = sorted(os.path.join(d, n) for d, _, ns in os.walk(STATIC) for n in ns)
        return "%x" % hash(tuple((f, os.stat(f).st_mtime_ns) for f in files))
    except OSError:
        return ""


# ---------------------------------------------------------------- http

_request_errors = [0, 0.0]


def _request_failed(path, e):
    """One stderr line a minute for failing requests: the endpoint (no query string, so no address) and the exception type."""
    now = time.time()
    _request_errors[0] += 1
    if now - _request_errors[1] >= 60:
        n, _request_errors[0], _request_errors[1] = _request_errors[0], 0, now
        print(f"request failed: {urlparse(path).path}: {type(e).__name__}" + (f" ({n} since the last line)" if n > 1 else ""),
              file=sys.stderr, flush=True)


class QuietServer(ThreadingHTTPServer):
    """Browsers drop connections all the time (tab closed, reload, SSE reconnect): not worth a traceback."""
    daemon_threads = True

    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], (ConnectionResetError, BrokenPipeError, ConnectionAbortedError, TimeoutError)):
            return
        super().handle_error(request, client_address)


class BaseHandler(BaseHTTPRequestHandler):
    state = lookups = topology = pops = refresher = tracer = shodan_auto = sanity = ipinfo = about = replacer = None
    info = {}
    auth = None
    frontend = "vendor"   # "cdn" (--cdn): index.html names jsdelivr, not /vendor (see frontend.py)
    allowed_hosts = None   # set of Host names served, or None for any (see local_host_names)
    trace_gate = customtrace.Gate()   # rate limit for the Trace tool's starts (see customtrace.py)
    timeout = 120          # idle/stalled connections (a client that stops reading the event stream) give up
    protocol_version = "HTTP/1.1"
    server_version = "pewpew"
    sys_version = ""
    GET = {}    # path -> method name: the subclass fills these in (server.Handler)
    POST = {}

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        b = json.dumps(obj, default=list).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def _authorized(self):
        if not self.auth:
            return True
        h = self.headers.get("Authorization", "")
        if h.startswith("Basic "):
            try:
                given = base64.b64decode(h[6:]).decode()
            except ValueError:
                given = ""
            if hmac.compare_digest(given.encode(), self.auth.encode()):
                return True
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="pewpew"')
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def _host_ok(self):
        # DNS rebinding: a page on evil.example whose name is re-pointed at 127.0.0.1 reaches this server as
        # same-origin, so it could read the map and send the X-Pewpew header. Its requests still say
        # "Host: evil.example", so refuse names we weren't started for (only matters without --auth).
        if self.allowed_hosts is None:
            return True
        host = self.headers.get("Host", "").lower()
        host = host[1:].partition("]")[0] if host.startswith("[") else host.partition(":")[0]
        if host in self.allowed_hosts:
            return True
        self._json({"error": "unexpected Host header"}, 421)
        return False

    def _action_ok(self):
        # Endpoints with outside effects need a custom header: browsers can't send it cross-site
        # without a CORS preflight, which this server never approves.
        if self.headers.get("X-Pewpew") == "1":
            return True
        self._json({"error": "missing X-Pewpew header"}, 403)
        return False

    def do_GET(self):
        try:
            self._do_get()
        except (BrokenPipeError, ConnectionError, TimeoutError):
            raise   # the client went away: the server's own handling of that stays
        except Exception as e:   # a bug in one endpoint answers as a JSON error, not a socketserver traceback
            _request_failed(self.path, e)
            try:
                self._json({"error": "internal error"}, 500)
            except OSError:
                pass

    def do_POST(self):
        try:
            self._do_post()
        except (BrokenPipeError, ConnectionError, TimeoutError):
            raise
        except Exception as e:
            _request_failed(self.path, e)
            try:
                self._json({"error": "internal error"}, 500)
            except OSError:
                pass

    def _do_post(self):
        if not self._host_ok() or not self._authorized():
            return
        u = urlparse(self.path)
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).netloc.lower() != self.headers.get("Host", "").lower():
            return self._json({"error": "cross-origin request refused"}, 403)
        if not self._action_ok():
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n).decode("utf-8")) if 0 < n <= 4096 else None
        except (ValueError, UnicodeDecodeError):
            body = None
        if not isinstance(body, dict):
            return self._json({"error": "send a small JSON object"}, 400)
        name = self.POST.get(u.path)
        if name:
            return getattr(self, name)(body)
        self._json({"error": "not found"}, 404)

    def _do_get(self):
        if not self._host_ok() or not self._authorized():
            return
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        name = self.GET.get(u.path)
        if name:
            return getattr(self, name)(q)
        path = {"/": "index.html", "": "index.html", "/hits": "hits.html"}.get(u.path, u.path.lstrip("/"))
        full = os.path.realpath(os.path.join(STATIC, path))
        if not full.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(full):
            return self._json({"error": "not found"}, 404)
        ctype = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                 ".json": "application/json"}.get(os.path.splitext(full)[1], "application/octet-stream")
        with open(full, "rb") as fh:
            b = fh.read()
        if path == "index.html":
            b = frontend.render_index(b.decode("utf-8"), self.frontend).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(b)

    def _sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        q = queue.Queue(maxsize=100)
        self.state.clients.append(q)
        try:
            while True:
                try:
                    msg = q.get(timeout=15)
                except queue.Empty:
                    msg = ": ping\n\n"
                self.wfile.write(msg.encode())
                self.wfile.flush()
        except OSError:
            pass
        finally:
            self.state.clients.remove(q)


def local_host_names(bind):
    """Host header names that mean this machine when listening on loopback only, else None (any)."""
    if bind not in ("127.0.0.1", "::1", "localhost"):
        return None
    return {"localhost", "127.0.0.1", "::1", bind}
