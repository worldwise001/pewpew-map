# Vendored frontend dependencies

The page loads nothing from a third party by default: d3, topojson-client and the basemaps are served from this folder,
so pewpew-map works offline. **The files are not in git.** Fetch them once after cloning, and before building a wheel:

```bash
uv run python scripts/fetch_vendor.py            # downloads what is missing, verifies every file
uv run python scripts/fetch_vendor.py --check    # verify only, change nothing (exit 1 if anything is missing or differs)
uv run python scripts/fetch_vendor.py --force    # download everything again
```

Without them the server prints a warning at startup and the page shows the same instructions instead of a map.
`pewpew-map --cdn` loads the same pinned versions from jsdelivr instead (with SRI hashes); there is no automatic fallback.
Wheels on PyPI contain the files (the release workflow fetches and checks them before building).

The script is stdlib only. It checks each npm tarball against the registry's sha512 `dist.integrity`, each kept file against
the sha256 below, reads only the listed members out of the tarballs, and never executes anything it downloaded. It also
writes the licence texts to `LICENSES/`, so a wheel built from a fetched tree carries the notices.

## Software (ISC licence)

ISC permits redistribution with or without modification if the copyright and permission notice are kept in all copies.

| File | Package | Version | Source | Licence text |
|---|---|---|---|---|
| `d3.min.js` | d3 | 7.9.0 | https://registry.npmjs.org/d3/-/d3-7.9.0.tgz (`package/dist/d3.min.js`) | `LICENSES/d3.txt` |
| `topojson-client.min.js` | topojson-client | 3.1.0 | https://registry.npmjs.org/topojson-client/-/topojson-client-3.1.0.tgz (`package/dist/topojson-client.min.js`) | `LICENSES/topojson-client.txt` |

## Map data

| File | Origin | Version | Licence |
|---|---|---|---|
| `world/countries-{110m,50m,10m}.json` | world-atlas, TopoJSON of Natural Earth Admin 0: https://registry.npmjs.org/world-atlas/-/world-atlas-2.0.2.tgz | 2.0.2 | packaging ISC (`LICENSES/world-atlas.txt`); data public domain |
| `lakes/ne_{110m,50m}_lakes.geojson` | Natural Earth, https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson | v5.1.2 | public domain (`LICENSES/natural-earth.md`) |

Natural Earth is public domain: no permission or credit is required ("Made with Natural Earth" is the suggested citation).
Sizes: 110m 108 KB, 50m 756 KB, 10m 3.7 MB (only requested at high zoom), lakes 37 KB + 876 KB, d3 280 KB, topojson-client 7 KB.

## sha256 of the files the script keeps

```
f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539  d3.min.js
25cd02ae486cc5063e0215a4e4cfb15de83700c87ac48bac4d57dc6aaf3ebb89  topojson-client.min.js
2516c915867c7baf18ddec727aec46c315541a07cfb3d79a6559b05d5e94eee8  world/countries-110m.json
04342cdc1e3016bcd7db1630de95684d67b79fe3c8c460321e87aef469502394  world/countries-50m.json
3bc6f1d367a9bcec479841bae0e76092f512838411d0cef124e92eec4db45f79  world/countries-10m.json
eb02ecc86c82004fccbf979058bfabbbd6c2d07968c7844d38eb1c9152d2ffc9  lakes/ne_110m_lakes.geojson
d350b75978b26fe839b797c2c529b2fb8f47fb3983c03f4964e36d5df9378a52  lakes/ne_50m_lakes.geojson
3e6849627f74ff73c257a3ae1efb574015d94fc1035c05ec3c15805165efcbc4  LICENSES/d3.txt
2631b5b39b6d1acc56de75235109b5af2dbb4b0ac5a127b6f06185977247fd4b  LICENSES/natural-earth.md
4c4d15b635e04e691825a76db7d33f7f2033b55669a7430011694f31e6c65999  LICENSES/topojson-client.txt
8048290dfdb6e83fbed17e8985c8cfc4ce9da9b842642f3d3e497280790cfa31  LICENSES/world-atlas.txt
```

## Updating a pin

1. Pick the new version and read its `dist.integrity` from `https://registry.npmjs.org/<package>/<version>`.
2. Download the tarball with `curl` into an empty scratch directory (never run anything from it) and confirm
   `openssl dgst -sha512 -binary <tgz> | base64` equals that integrity value. Read its `LICENSE` again.
3. Update the version, integrity and sha256 values in `scripts/fetch_vendor.py` (`TARBALLS`, `RAW_FILES`) and in the table above;
   for the CDN mode also the paths and sha384 values in `pewpew/api/frontend.py` (`FILES`: `openssl dgst -sha384 -binary <file> | base64`).
4. `uv run python scripts/fetch_vendor.py --force`, then run the tests (`tests/test_vendor.py` checks the CDN pins and these
   hashes against the files).
