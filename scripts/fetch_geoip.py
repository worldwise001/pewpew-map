#!/usr/bin/env python3
"""Download the DB-IP City Lite GeoIP database into a folder pewpew searches (stdlib only).

    uv run python scripts/fetch_geoip.py                 # this month's file, skipped if it is already there
    uv run python scripts/fetch_geoip.py --force         # download it again
    uv run python scripts/fetch_geoip.py --dir DIR       # another folder (default $PEWPEW_GEOIP_DIR, else ~/.local/share/pewpew/geoip)

DB-IP City Lite is free, needs no account, is published monthly and is licensed CC BY 4.0: you must credit DB-IP
(https://db-ip.com/db/download/ip-to-city-lite). If this month's file is not published yet, last month's is used. The
download is HTTPS only and size capped, is written to a temporary file, and replaces nothing until pewpew's own reader
has opened it as a City database.
"""
import argparse
import datetime
import gzip
import os
import sys
import tempfile
import urllib.error
import urllib.request
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from pewpew.geoip import mmdb  # noqa: E402  (the checkout's own reader, whether or not pewpew is installed)

URL = "https://download.db-ip.com/free/%s.gz"
NAME = "dbip-city-lite-%s.mmdb"
ATTRIBUTION = ("IP Geolocation by DB-IP (https://db-ip.com), licensed under CC BY 4.0 "
               "(https://creativecommons.org/licenses/by/4.0/)")
MAX_DOWNLOAD = 512 * 1024 * 1024     # the .gz as sent
MAX_UNPACKED = 1024 * 1024 * 1024    # the .mmdb it holds
CHUNK = 1024 * 1024


def months(today):
    """This month and the one before, as YYYY-MM."""
    before = today.replace(day=1) - datetime.timedelta(days=1)
    return [today.strftime("%Y-%m"), before.strftime("%Y-%m")]


def problem(path):
    """Why pewpew cannot use the file as a City database, or None."""
    try:
        db = mmdb.MMDB(path)
        try:
            if db.kind != "city":
                return f"not a City database (type {db.db_type!r})"
        finally:
            db.buf.close()
    except Exception as e:   # a damaged file can fail in the reader in many ways
        return f"pewpew cannot read it: {e}"
    return None


class Capped:
    """A response that refuses to hand out more than `limit` bytes."""

    def __init__(self, raw, limit):
        self.raw, self.left = raw, limit

    def read(self, n=-1):
        b = self.raw.read(CHUNK if n is None or n < 0 else n)
        self.left -= len(b)
        if self.left < 0:
            raise SystemExit("download is larger than the size cap, refusing")
        return b


def download(url, dest):
    """Unpack the gzip file at `url` into `dest`, atomically. False if the server has no such file."""
    if not url.startswith("https://"):
        raise SystemExit(f"refusing non-https URL {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "pewpew-fetch-geoip"})
    tmp = None
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            if not r.geturl().startswith("https://"):
                raise SystemExit(f"{url}: redirected away from https, refusing")
            print(f"fetching {url}")
            size = 0
            with tempfile.NamedTemporaryFile(dir=os.path.dirname(dest), prefix=".dbip-", suffix=".part", delete=False) as out:
                tmp = out.name
                with gzip.GzipFile(fileobj=Capped(r, MAX_DOWNLOAD)) as gz:
                    while chunk := gz.read(CHUNK):
                        size += len(chunk)
                        if size > MAX_UNPACKED:
                            raise SystemExit(f"{url}: unpacks to more than {MAX_UNPACKED} bytes, refusing")
                        out.write(chunk)
        bad = problem(tmp)
        if bad:
            raise SystemExit(f"{url}: {bad}; keeping what was there")
        os.chmod(tmp, 0o644)   # temporary files are private; a service user may need to read this one
        os.replace(tmp, dest)
        return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        raise SystemExit(f"{url}: HTTP {e.code} {e.reason}") from None
    except (OSError, EOFError, zlib.error) as e:   # no network, a cut or damaged download, a full disk
        raise SystemExit(f"{url}: {e}") from None
    finally:
        if tmp and os.path.exists(tmp):
            os.unlink(tmp)


def fetch(folder, force=False, today=None):
    """The path of the newest database published, downloading it unless it is already in `folder`."""
    os.makedirs(folder, exist_ok=True)
    for month in months(today or datetime.datetime.now(datetime.timezone.utc).date()):
        name = NAME % month
        dest = os.path.join(folder, name)
        if not force and os.path.exists(dest) and not problem(dest):
            print(f"already there: {dest} (--force downloads it again)")
            return dest
        if download(URL % name, dest):
            print(f"saved {dest}")
            return dest
        print(f"{month}: not published yet")
    raise SystemExit("DB-IP has no City Lite file for this month or the one before; "
                     "see https://db-ip.com/db/download/ip-to-city-lite")


def usage(path):
    """How to make pewpew use the file at `path`."""
    folder = os.path.realpath(os.path.dirname(path))
    searched = [os.environ.get("PEWPEW_GEOIP_DIR"), mmdb.DEFAULT_GEOIP_DIR]
    if folder in [os.path.realpath(os.path.expanduser(d)) for d in searched if d]:
        return "pewpew finds it there by itself: restart pewpew."
    return f"Start pewpew with  --mmdb {path}  or set  PEWPEW_GEOIP_DIR={os.path.dirname(path)}"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", help="folder to save into (default $PEWPEW_GEOIP_DIR, else ~/.local/share/pewpew/geoip)")
    ap.add_argument("--force", action="store_true", help="download again even if this month's file is there")
    args = ap.parse_args(argv)
    folder = os.path.abspath(os.path.expanduser(args.dir or os.environ.get("PEWPEW_GEOIP_DIR") or mmdb.DEFAULT_GEOIP_DIR))
    path = fetch(folder, args.force)
    older = sorted(n for n in os.listdir(folder)
                   if n.startswith("dbip-city-lite-") and n.endswith(".mmdb") and n < os.path.basename(path))
    if older:
        print(f"older files you can delete: {', '.join(older)}")
    print(usage(path))
    print(f"Credit required: {ATTRIBUTION}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
