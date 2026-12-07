"""What the About page shows: versions, data sources, flags. Nothing here is an address, a token, a path or a place: the page
and its "copy diagnostics" button are for pasting into a bug report. Facts that never change are read once at start."""
import subprocess
import time

from . import __version__

GIT_TIMEOUT = 2.0


def git_state(root, run=subprocess.run):
    """{"commit": short hash, "dirty": bool} for a source checkout, or None (not a checkout, no git, anything wrong). Read-only; never raises."""
    try:
        h = run(["git", "-C", root, "rev-parse", "--short", "HEAD"], capture_output=True, text=True, timeout=GIT_TIMEOUT)
        if h.returncode != 0 or not h.stdout.strip():
            return None
        s = run(["git", "-C", root, "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True, timeout=GIT_TIMEOUT)
        return {"commit": h.stdout.strip(), "dirty": s.returncode == 0 and bool(s.stdout.strip())}
    except Exception:   # git missing, a timeout, a permission error: the About page just leaves the line out
        return None


def pewpath_kind(path):
    """"published package" or "local checkout", from where pewpath was imported (the path itself stays out of the page: it names the user)."""
    return "published package" if "site-packages" in (path or "") else "local checkout"


def geo_files(geo):
    """The GeoIP files and the live API in use: kind, database type, flavour, build time and role. No file paths."""
    out = []
    for i, db in enumerate(getattr(geo, "cities", None) or []):
        out.append({"kind": "city", "type": db.db_type, "flavour": db.flavour, "built": db.built, "primary": i == 0})
    asn = getattr(geo, "asn", None)
    if asn:
        out.append({"kind": "asn", "type": asn.db_type, "flavour": asn.flavour, "built": asn.built, "primary": True})
    if getattr(geo, "api", None):
        out.append({"kind": "api", "type": "IPinfo API", "flavour": "ipinfo", "built": None, "primary": False})
    return out


class Facts:
    """The facts fixed at start: build this once in main(), then call payload() per request."""

    def __init__(self, *, root, pewpath_mod, geo, info, retention, argv_flags=None, clock=time.time, git=git_state):
        self.started = clock()
        self.clock = clock
        self.pewpath_version = getattr(pewpath_mod, "__version__", "?")
        self.pewpath_kind = pewpath_kind(getattr(pewpath_mod, "__file__", "") or "")
        self.git = git(root)
        self.geo = geo
        self.info = info          # the live dict main() fills (source, iface, apps ...)
        self.retention = retention
        self.flags = dict(argv_flags or {})

    def payload(self, ipinfo_status=None):
        i = self.info
        usage = None
        if ipinfo_status:   # counts only: never the token
            usage = {k: ipinfo_status.get(k) for k in ("month", "used", "limit")}
        return {"pewpew": {"version": __version__, "git": self.git},
                "pewpath": {"version": self.pewpath_version, "kind": self.pewpath_kind},
                "capture": {"source": i.get("source"), "iface": i.get("iface"), "apps": bool(i.get("apps")), "retention": self.retention},
                "geo": geo_files(self.geo), "ipinfo": usage, "flags": self.flags,
                "uptime": max(0, int(self.clock() - self.started))}
