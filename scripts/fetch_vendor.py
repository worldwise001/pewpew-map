#!/usr/bin/env python3
"""Download the pinned third-party frontend files into pewpew/static/vendor/ (stdlib only).

    uv run python scripts/fetch_vendor.py            # fetch what is missing or wrong
    uv run python scripts/fetch_vendor.py --check    # verify what is there, change nothing (exit 1 if anything is off): the release guard
    uv run python scripts/fetch_vendor.py --force    # fetch everything again

The files are not kept in git. npm tarballs are checked against the registry's sha512 integrity, every file we keep
against the sha256 recorded below, and only the listed members are read out of a tarball (nothing is extracted to disk
wholesale, nothing downloaded is ever executed). Licence texts go into vendor/LICENSES/ so a wheel built from a fetched
tree carries the notices. To update a pin, see pewpew/static/vendor/README.md.
"""
import argparse
import base64
import hashlib
import io
import os
import sys
import tarfile
import tempfile
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
VENDOR = os.path.join(os.path.dirname(HERE), "pewpew", "static", "vendor")
NPM = "https://registry.npmjs.org/%s/-/%s-%s.tgz"
RAW = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/"
MAX_BYTES = 50 * 1024 * 1024

# name, version, registry dist.integrity (sha512), {member in the tarball: (path under vendor/, sha256)}
TARBALLS = [
    ("d3", "7.9.0", "sha512-e1U46jVP+w7Iut8Jt8ri1YsPOvFpg46k+K8TpCb0P+zjCkjkPnV7WzfDJzMHy1LnA+wj5pLT1wjO901gLXeEhA==", {
        "package/dist/d3.min.js": ("d3.min.js", "f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539"),
        "package/LICENSE": ("LICENSES/d3.txt", "3e6849627f74ff73c257a3ae1efb574015d94fc1035c05ec3c15805165efcbc4"),
    }),
    ("topojson-client", "3.1.0", "sha512-605uxS6bcYxGXw9qi62XyrV6Q3xwbndjachmNxu8HWTtVPxZfEJN9fd/SZS1Q54Sn2y0TMyMxFj/cJINqGHrKw==", {
        "package/dist/topojson-client.min.js": ("topojson-client.min.js", "25cd02ae486cc5063e0215a4e4cfb15de83700c87ac48bac4d57dc6aaf3ebb89"),
        "package/LICENSE": ("LICENSES/topojson-client.txt", "4c4d15b635e04e691825a76db7d33f7f2033b55669a7430011694f31e6c65999"),
    }),
    ("world-atlas", "2.0.2", "sha512-IXfV0qwlKXpckz1FhwXVwKRjiIhOnWttOskm5CtxMsjgE/MXAYRHWJqgXOpM8IkcPBoXnyTU5lFHcYa5ChG0LQ==", {
        "package/countries-110m.json": ("world/countries-110m.json", "2516c915867c7baf18ddec727aec46c315541a07cfb3d79a6559b05d5e94eee8"),
        "package/countries-50m.json": ("world/countries-50m.json", "04342cdc1e3016bcd7db1630de95684d67b79fe3c8c460321e87aef469502394"),
        "package/countries-10m.json": ("world/countries-10m.json", "3bc6f1d367a9bcec479841bae0e76092f512838411d0cef124e92eec4db45f79"),
        "package/LICENSE": ("LICENSES/world-atlas.txt", "8048290dfdb6e83fbed17e8985c8cfc4ce9da9b842642f3d3e497280790cfa31"),
    }),
]
# plain files at a pinned git tag: URL, path under vendor/, sha256
RAW_FILES = [
    (RAW + "geojson/ne_110m_lakes.geojson", "lakes/ne_110m_lakes.geojson", "eb02ecc86c82004fccbf979058bfabbbd6c2d07968c7844d38eb1c9152d2ffc9"),
    (RAW + "geojson/ne_50m_lakes.geojson", "lakes/ne_50m_lakes.geojson", "d350b75978b26fe839b797c2c529b2fb8f47fb3983c03f4964e36d5df9378a52"),
    (RAW + "LICENSE.md", "LICENSES/natural-earth.md", "2631b5b39b6d1acc56de75235109b5af2dbb4b0ac5a127b6f06185977247fd4b"),
]


def expected():
    """{path under vendor/: sha256} for every file this script manages."""
    out = {dest: h for *_, members in TARBALLS for dest, h in members.values()}
    out.update({dest: h for _, dest, h in RAW_FILES})
    return out


def sha256(b):
    return hashlib.sha256(b).hexdigest()


def problems(vendor):
    """The files under `vendor` that are missing or do not match their recorded sha256."""
    bad = []
    for rel, h in sorted(expected().items()):
        try:
            with open(os.path.join(vendor, rel), "rb") as fh:
                if sha256(fh.read()) != h:
                    bad.append(f"{rel}: sha256 differs from the pinned file")
        except OSError:
            bad.append(f"{rel}: missing")
    return bad


def download(url):
    if not url.startswith("https://"):
        raise SystemExit(f"refusing non-https URL {url}")
    with urllib.request.urlopen(url, timeout=60) as r:
        b = r.read(MAX_BYTES + 1)
    if len(b) > MAX_BYTES:
        raise SystemExit(f"{url}: larger than {MAX_BYTES} bytes, refusing")
    return b


def check_integrity(data, integrity, what):
    algo, _, want = integrity.partition("-")
    if algo != "sha512" or base64.b64encode(hashlib.sha512(data).digest()).decode() != want:
        raise SystemExit(f"{what}: integrity mismatch against the registry value, not using it")


def members(data, wanted):
    """Read only the wanted regular-file members out of a gzip tarball, in memory."""
    out = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
        for name in wanted:
            m = tf.getmember(name)
            if not m.isreg():
                raise SystemExit(f"{name}: not a regular file in the tarball")
            out[name] = tf.extractfile(m).read()
    return out


def write(vendor, rel, data, want):
    if sha256(data) != want:
        raise SystemExit(f"{rel}: sha256 {sha256(data)} is not the pinned {want}")
    dest = os.path.join(vendor, rel)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=os.path.dirname(dest), delete=False) as tmp:
        tmp.write(data)
    os.replace(tmp.name, dest)


def fetch(vendor, force=False):
    todo = set(expected()) if force else {rel.split(": ")[0] for rel in problems(vendor)}
    for name, version, integrity, files in TARBALLS:
        if not todo & {dest for dest, _ in files.values()}:
            continue
        url = NPM % (name, name, version)
        print(f"fetching {url}")
        data = download(url)
        check_integrity(data, integrity, f"{name}@{version}")
        got = members(data, files)
        for member, (rel, h) in files.items():
            write(vendor, rel, got[member], h)
    for url, rel, h in RAW_FILES:
        if rel in todo:
            print(f"fetching {url}")
            write(vendor, rel, download(url), h)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="verify the existing files and change nothing; exit 1 if any is missing or differs")
    ap.add_argument("--force", action="store_true", help="download and rewrite every file even if it verifies")
    ap.add_argument("--dest", default=VENDOR, help="vendor folder (default pewpew/static/vendor)")
    args = ap.parse_args(argv)
    if args.check:
        bad = problems(args.dest)
        for line in bad:
            print(line, file=sys.stderr)
        if bad:
            print("vendored frontend files are incomplete: run  uv run python scripts/fetch_vendor.py", file=sys.stderr)
            return 1
        print(f"ok: {len(expected())} vendored files verified")
        return 0
    fetch(args.dest, args.force)
    bad = problems(args.dest)
    for line in bad:
        print(line, file=sys.stderr)
    if not bad:
        print(f"ok: {len(expected())} files in {args.dest}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
