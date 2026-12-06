"""Where the page gets d3, topojson and the basemaps from: the vendored copies (default) or jsdelivr (`--cdn`).

The files under static/vendor (not in git: scripts/fetch_vendor.py downloads them) are byte-for-byte the pinned releases
below, so the CDN URLs here carry the same versions and SRI hashes.
index.html always names the vendored paths; with --cdn the server rewrites it as it serves it.
"""
import json
import os
import re

JSDELIVR = "https://cdn.jsdelivr.net/"
_LAKES = "gh/nvkelso/natural-earth-vector@v5.1.2/geojson/"
_ATLAS = "npm/world-atlas@2.0.2/"

# vendor-relative path -> (jsdelivr path, SRI sha384)
FILES = {
    "d3.min.js": ("npm/d3@7.9.0/dist/d3.min.js", "sha384-CjloA8y00+1SDAUkjs099PVfnY2KmDC2BZnws9kh8D/lX1s46w6EPhpXdqMfjK6i"),
    "topojson-client.min.js": ("npm/topojson-client@3.1.0/dist/topojson-client.min.js",
                               "sha384-Ukv1p/xTma6P4/2bY5KzWBw+ydSpXmhCMtyciIQVDJ1RmOxtCYNMF1uXT9T63H67"),
    "world/countries-110m.json": (_ATLAS + "countries-110m.json", "sha384-yOCJ+8ShBm8UDqtAVtAvxTDDf4gXo5edxl/YG0FmVC5OTmqVLl7utuVGBDEeZWHf"),
    "world/countries-50m.json": (_ATLAS + "countries-50m.json", "sha384-Aw4s9pX1PTPntIYkZ/qV9IYiF5Gv8eTl6Dd/TT56zfO1Wwd+owFwYUuuXNUMrWkc"),
    "world/countries-10m.json": (_ATLAS + "countries-10m.json", "sha384-86ydyMoiGgbfzePhviVUQRxGHBRgX2NsExlwHhu3xjVY3WAu5/KICCdwX96EkGyU"),
    "lakes/ne_110m_lakes.geojson": (_LAKES + "ne_110m_lakes.geojson", "sha384-Xr2hBjNq02ZYwrcolIAYIvRNwWEygbHyI1TAhAUEBFJoKi9Jrwn0XVY9FYITzta8"),
    "lakes/ne_50m_lakes.geojson": (_LAKES + "ne_50m_lakes.geojson", "sha384-/glkR903+JPrcnf50aYcGt4NgJXaZ9+bRMxtqwS/aijMpbsEZBRB2fTi3Oz0oG+L"),
}
FETCH_HINT = "uv run python scripts/fetch_vendor.py"


def missing(vendor):
    """The vendored files (paths under `vendor`) that are not there."""
    return sorted(p for p in FILES if not os.path.isfile(os.path.join(vendor, p)))


_SCRIPT = re.compile(r'<script src="/vendor/([^"]+)"></script>')


def render_index(html, source):
    """index.html as served: unchanged for "vendor"; for "cdn" the script tags point at jsdelivr (with SRI) and the
    page gets window.PEWPEW_CDN, the same for the map data that canvas.js fetches."""
    if source != "cdn":
        return html

    def tag(m):
        path, integrity = FILES[m.group(1)]
        return f'<script src="{JSDELIVR}{path}" integrity="{integrity}" crossorigin="anonymous"></script>'
    table = {k: {"url": JSDELIVR + p, "integrity": i} for k, (p, i) in FILES.items() if k.startswith(("world/", "lakes/"))}
    inline = f"<script>window.PEWPEW_CDN={json.dumps(table, separators=(',', ':'))};</script>\n"
    return _SCRIPT.sub(tag, html).replace("<script src=", inline + "<script src=", 1)
