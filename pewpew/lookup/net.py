"""The network side of the lookups: one JSON fetch with redacted errors, the polite gates for Shodan and PeeringDB,
Team Cymru bulk whois, reverse DNS, and the check that an address is one worth asking about."""
import ipaddress
import json
import os
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "pewpew-packet-map"
DAY = 86400


def valid_ip(ip):
    try:
        return ipaddress.ip_address(ip)
    except ValueError:
        return None


class LookupError_(Exception):
    pass


class ShodanGate:
    """Every Shodan request (click or automatic) goes through here: at least SPACING seconds apart, and a 429
    pauses them all (Retry-After, else 15 minutes)."""
    SPACING = 2.0
    lock = threading.Lock()
    last = 0.0
    blocked_until = 0.0

    @classmethod
    def wait(cls):
        with cls.lock:
            now = time.time()
            if now < cls.blocked_until:
                raise LookupError_(f"rate-limited; retrying after {time.strftime('%H:%M', time.localtime(cls.blocked_until))}")
            pause = cls.last + cls.SPACING - now
            if pause > 0:
                time.sleep(pause)
            cls.last = time.time()

    @classmethod
    def on_error(cls, e):
        if e.code == 429:
            try:
                delay = int(e.headers.get("Retry-After") or 900)
            except ValueError:
                delay = 900
            cls.blocked_until = time.time() + min(max(delay, 60), 6 * 3600)


class PeeringDB:
    """One gate for every PeeringDB request in the process. Anonymous clients are rate-limited
    hard, so requests are spaced out and a 429 pauses all of them (Retry-After, else 15 min).
    PEERINGDB_API_KEY (env only) raises the limits."""
    SPACING = 2.0
    lock = threading.Lock()
    last = 0.0
    blocked_until = 0.0

    @classmethod
    def get(cls, path, timeout=30):
        with cls.lock:
            now = time.time()
            if now < cls.blocked_until:
                raise LookupError_(f"rate-limited; retrying after {time.strftime('%H:%M', time.localtime(cls.blocked_until))}")
            wait = cls.last + cls.SPACING - now
            if wait > 0:
                time.sleep(wait)
            cls.last = time.time()
        key = os.environ.get("PEERINGDB_API_KEY")
        return _http_json("https://www.peeringdb.com/api/" + path, timeout, redact=key,
                          headers={"Authorization": f"Api-Key {key}"} if key else None, on_http_error=cls._on_error)

    @classmethod
    def _on_error(cls, e):
        if e.code == 429:
            try:
                delay = int(e.headers.get("Retry-After") or 900)
            except ValueError:
                delay = 900
            cls.blocked_until = time.time() + min(max(delay, 60), 6 * 3600)


def _http_json(url, timeout=8, redact=None, headers=None, on_http_error=None):
    hdrs = {"User-Agent": UA, "Accept": "application/json, application/rdap+json", **(headers or {})}
    req = urllib.request.Request(url, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        with e:
            if e.code == 404:
                return None
            if on_http_error:
                on_http_error(e)
            msg = f"HTTP {e.code} {e.reason}"
    except (urllib.error.URLError, OSError, ValueError) as e:
        msg = str(getattr(e, "reason", e))
    if redact:
        msg = msg.replace(redact, "***")
    raise LookupError_(msg)


def cymru_bulk(queries, timeout=8):
    """Team Cymru bulk whois; queries are IPs or 'AS123'. Returns rows of '|'-split fields."""
    if not queries:
        return []
    body = "begin\nverbose\n" + "\n".join(queries) + "\nend\n"
    out = b""
    with socket.create_connection(("whois.cymru.com", 43), timeout=timeout) as s:
        s.sendall(body.encode())
        while True:
            chunk = s.recv(65536)
            if not chunk:
                break
            out += chunk
    rows = []
    for line in out.decode("utf-8", "replace").splitlines():
        cols = [c.strip() for c in line.split("|")]
        if len(cols) >= 3 and cols[0].isdigit():
            rows.append(cols)
    return rows


def rdns(ip):
    try:
        return socket.gethostbyaddr(ip)[0]
    except (OSError, UnicodeError):
        return ""
