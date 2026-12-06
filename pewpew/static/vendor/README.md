# Vendored frontend dependencies

The page loads nothing from the network: everything below is served from this folder, so pewpew-map works offline and
contacts no third party for its assets. Files are byte-for-byte the upstream releases (not minified or edited by us).

## Software (ISC licence)

ISC permits redistribution with or without modification, provided the copyright notice and permission notice are kept in all copies. They are in `LICENSES/`.

| File | Package | Version | Source | Licence text |
|---|---|---|---|---|
| `d3.min.js` | d3 | 7.9.0 | https://registry.npmjs.org/d3/-/d3-7.9.0.tgz (`package/dist/d3.min.js`) | `LICENSES/d3.txt` |
| `topojson-client.min.js` | topojson-client | 3.1.0 | https://registry.npmjs.org/topojson-client/-/topojson-client-3.1.0.tgz (`package/dist/topojson-client.min.js`) | `LICENSES/topojson-client.txt` |

## Map data

| File | Origin | Version | Licence |
|---|---|---|---|
| `world/countries-{110m,50m,10m}.json` | world-atlas, TopoJSON of Natural Earth Admin 0 (https://registry.npmjs.org/world-atlas/-/world-atlas-2.0.2.tgz) | 2.0.2 | packaging ISC (`LICENSES/world-atlas.txt`); data public domain |
| `lakes/ne_{110m,50m}_lakes.geojson` | Natural Earth, https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson | v5.1.2 | public domain (`LICENSES/natural-earth.md`) |

Natural Earth is public domain: no permission or credit is required ("Made with Natural Earth" is the suggested citation).

## sha256

```
f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539  d3.min.js
25cd02ae486cc5063e0215a4e4cfb15de83700c87ac48bac4d57dc6aaf3ebb89  topojson-client.min.js
2516c915867c7baf18ddec727aec46c315541a07cfb3d79a6559b05d5e94eee8  world/countries-110m.json
04342cdc1e3016bcd7db1630de95684d67b79fe3c8c460321e87aef469502394  world/countries-50m.json
3bc6f1d367a9bcec479841bae0e76092f512838411d0cef124e92eec4db45f79  world/countries-10m.json
eb02ecc86c82004fccbf979058bfabbbd6c2d07968c7844d38eb1c9152d2ffc9  lakes/ne_110m_lakes.geojson
d350b75978b26fe839b797c2c529b2fb8f47fb3983c03f4964e36d5df9378a52  lakes/ne_50m_lakes.geojson
```

Sizes: 110m 108 KB, 50m 756 KB, 10m 3.7 MB, lakes 37 KB + 876 KB, d3 280 KB, topojson-client 7 KB.
The 10m map is only requested at high zoom; a missing file is skipped quietly.

## Updating

1. Pick the new version. Read its `dist.integrity` from `https://registry.npmjs.org/<package>/<version>`.
2. Download the tarball with `curl` into an empty scratch directory (never run anything from it) and check
   `openssl dgst -sha512 -binary <tgz> | base64` against the integrity value.
3. Extract, read the new `LICENSE`, copy the files above and the licence text over, update the versions and hashes here
   (`shasum -a 256`) (the page's `static_rev` changes with the files, so open tabs offer a reload).
4. For lakes, fetch the same two files from the new Natural Earth tag and re-read its licence.
5. Run the tests (`tests/test_vendor.py` checks every `/vendor/` path the page references exists).
