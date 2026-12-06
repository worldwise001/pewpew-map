# GeoIP databases

pewpew places remote hosts with GeoIP databases, and **none is bundled**. You download one and tell pewpew where it is. This page covers where to get one, which folder to put it in, and how to check it worked.

> [!IMPORTANT]
> Without a database the map is much emptier. pewpew still places some hosts from cloud ranges, CDN PoPs, hints, names in reverse DNS and traceroutes, but most remote hosts have no place and stay off the map. Do this step.

## What pewpew reads

pewpew reads MaxMind-format `.mmdb` files with a built-in reader. It uses two kinds:

- **City**: the host's place (coordinates, city, country). You can load several, and pewpew looks an address up in each. When they agree, the place is more credible. When they differ by more than 300 km, pewpew does not draw it as precise.
- **ASN or ISP**: the network that owns the address. pewpew uses one, the first it finds.

It does not read `.bin` or `.csv` files. A file counts as City or ASN by the type recorded inside it, so a renamed file still works when you pass it with `--mmdb`.

## Where to put the files

pewpew loads every database it finds, looking in this order:

1. paths given with `--mmdb PATH` (repeat the flag for more than one)
2. paths in `PEWPEW_MMDB`, separated by `:` (the OS path separator)
3. the folder that holds `server.py`, which only exists in a git clone, not in a `pip` or `uv tool` install
4. the folder in `PEWPEW_GEOIP_DIR`
5. `/usr/local/share/GeoIP`, `/opt/homebrew/share/GeoIP` (Homebrew on Apple silicon), `/usr/share/GeoIP`, `/var/lib/GeoIP`

In the folders (3 to 5) pewpew looks only for these file names: `GeoLite2-City.mmdb`, `GeoIP2-City.mmdb`, `GeoLite2-ASN.mmdb` and `GeoIP2-ISP.mmdb`. With `--mmdb` or `PEWPEW_MMDB` any name works.

**Recommended:** use a folder you own, and point `PEWPEW_GEOIP_DIR` at it. This works the same on macOS and Linux and needs no `sudo`.

```bash
mkdir -p ~/.local/share/pewpew/geoip
export PEWPEW_GEOIP_DIR=~/.local/share/pewpew/geoip
```

Add the `export` line to your shell profile (`~/.zshrc` or `~/.bashrc`) so it holds in new terminals. Then put your `.mmdb` files in that folder.

## Where to get a database

| Source | What you get | Cost and licence | Format |
|---|---|---|---|
| [MaxMind GeoLite2](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data) City and ASN | city and network owner | Free. Needs a free MaxMind account and a license key. Covered by MaxMind's GeoLite2 EULA: read it for the attribution and redistribution terms | MMDB |
| [MaxMind GeoIP2 City](https://www.maxmind.com/en/city_per) | more accurate city data | Paid. The licence for using it inside your own network differs from the licence for redistributing it | MMDB |
| [DB-IP City Lite](https://db-ip.com/db/lite.php) | city, with reduced coverage | Free. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), so credit DB-IP. Updated monthly | MMDB |

Notes:

- **GeoLite2 is the one pewpew is built and tested against.** Start there.
- **City plus ASN.** The City databases above give a place. For the network owner, add GeoLite2 ASN (or MaxMind's paid GeoIP2 ISP). DB-IP also publishes an ASN Lite file, but I have not checked that pewpew reads its fields.
- **Not supported:** IP2Location LITE is `.bin` or `.csv`, and pewpew reads only MMDB. IPinfo Lite is MMDB but gives country and ASN only, no city, and, as far as I could tell, its records are not laid out the way pewpew reads them, so pewpew cannot use it today.

### MaxMind GeoLite2

1. Make a free account at [maxmind.com](https://www.maxmind.com/en/geolite2/signup) and sign in.
2. Download **GeoLite2 City** and **GeoLite2 ASN** in the `mmdb` format from the account's *Download Files* page. Each comes as a `.tar.gz` that holds a dated folder with the `.mmdb` file in it.
3. Unpack them and copy the two `.mmdb` files into your folder:

```bash
tar -xzf GeoLite2-City_*.tar.gz
tar -xzf GeoLite2-ASN_*.tar.gz
cp GeoLite2-City_*/GeoLite2-City.mmdb GeoLite2-ASN_*/GeoLite2-ASN.mmdb "$PEWPEW_GEOIP_DIR"/
```

To keep them current without the portal, use MaxMind's [`geoipupdate`](https://dev.maxmind.com/geoip/updating-databases/) tool. Its `GeoIP.conf` holds your account ID and license key (shown here as placeholders; keep your real ones out of git and out of anything you share):

```
AccountID YOUR_ACCOUNT_ID
LicenseKey YOUR_LICENSE_KEY
EditionIDs GeoLite2-City GeoLite2-ASN
DatabaseDirectory /path/to/your/geoip/folder
```

Set `DatabaseDirectory` to your pewpew folder, or leave the tool's default and point `PEWPEW_GEOIP_DIR` at that folder instead.

### DB-IP City Lite

Download the MMDB from [db-ip.com/db/lite.php](https://db-ip.com/db/lite.php), unpack the `.gz`, and put the file in your folder. Its file name carries a date, so either rename it to `GeoLite2-City.mmdb` or pass it by path:

```bash
pewpew-map --mmdb ~/.local/share/pewpew/geoip/dbip-city-lite-YYYY-MM.mmdb
```

You can load it next to a GeoLite2 City file. Two City databases that agree raise pewpew's confidence in the place.

## Check that it worked

Start pewpew and read the `geo:` line it prints at startup:

```
geo:     GeoLite2-City (/home/you/.local/share/pewpew/geoip/GeoLite2-City.mmdb), GeoLite2-ASN (/home/you/.local/share/pewpew/geoip/GeoLite2-ASN.mmdb)
```

With no database found it says:

```
geo:     none
```

Then open the map. Hosts should appear in cities, and a host's panel should name its network.

## Updating

GeoIP data goes stale. MaxMind updates GeoLite2 about weekly and DB-IP updates monthly. Download new files every month or so, replace the old ones, and **restart pewpew**, because it reads the files at startup only.

## Troubleshooting

- **`geo: none`.** pewpew found no usable file. Check the folder, the file names (see above) and that `PEWPEW_GEOIP_DIR` is set in the shell that starts pewpew. Or pass the files with `--mmdb`.
- **`geo: skipping PATH: cannot mmap an empty file`.** The file is empty. The download probably failed. Download it again.
- **`geo: skipping PATH: ... not a MaxMind DB`.** The file is not an MMDB, or it was cut short. Check that you unpacked the `.tar.gz` or `.gz` and copied the `.mmdb` file, not the archive or a `.csv` file. Compare the size with the one on the download page.
- **The file loads but nothing shows for it.** pewpew uses a file only when its recorded type says City, ASN or ISP. A Country-only database is ignored.

## Accuracy

GeoIP is good for end hosts, such as a home connection or an office, and weak for routers and other infrastructure. A router often shows up at its ISP's headquarters, not where it is. pewpew treats GeoIP as a hint. A place from a provider's published ranges, a name in reverse DNS or a traceroute beats it, and two City databases that agree raise confidence. How pewpew decides: [How hosts are placed](locations.md).

## Licences and the repository

- **Never commit a database.** The repository ignores `*.mmdb`, and the licences do not let you pass the files on freely.
- **Keep keys out of the repo and out of shared logs.** Use environment variables or the tool's own config file, never a flag or an example with a real key.
- **Attribution.** GeoLite2 asks users to credit MaxMind, and DB-IP City Lite asks for a CC BY 4.0 credit. If you publish a screenshot or a page that uses the data, add the credit the licence asks for.
