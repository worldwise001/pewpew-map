# GeoIP databases

pewpew places remote hosts with GeoIP databases, and **none is bundled**. You download one and tell pewpew where it is. The quickest way, from a git clone, is the free [DB-IP City Lite](#db-ip-city-lite) file, which needs no account. This page covers where to get one, which folder to put it in, and how to check it worked.

> [!IMPORTANT]
> Without a database the map is much emptier. pewpew still places some hosts from cloud ranges, CDN PoPs, hints, names in reverse DNS and traceroutes, but most remote hosts have no place and stay off the map. Do this step.

## What pewpew reads

pewpew reads MaxMind-format `.mmdb` files with a built-in reader. It uses two kinds:

- **City**: the host's place (coordinates, city, country). You can load several. How they combine is under [Which source sets the place](#which-source-sets-the-place).
- **ASN or ISP**: the network that owns the address. pewpew uses one, the first it finds.

It does not read `.bin` or `.csv` files. A file counts as City or ASN by the type recorded inside it, so a renamed file still works when you pass it with `--mmdb`.

## Where to put the files

pewpew loads every database it finds, looking in this order:

1. paths given with `--mmdb PATH` (repeat the flag for more than one)
2. paths in `PEWPEW_MMDB`, separated by `:` (the OS path separator)
3. the folder that holds `server.py`, which only exists in a git clone, not in a `pip` or `uv tool` install
4. the folder in `PEWPEW_GEOIP_DIR`
5. `~/.local/share/pewpew/geoip`
6. `/usr/local/share/GeoIP`, `/opt/homebrew/share/GeoIP` (Homebrew on Apple silicon), `/usr/share/GeoIP`, `/var/lib/GeoIP`

In the folders (3 to 6) pewpew looks only for these file names: `GeoLite2-City.mmdb`, `GeoIP2-City.mmdb`, `GeoLite2-ASN.mmdb`, `GeoIP2-ISP.mmdb`, `ipinfo_location.mmdb`, `ipinfo_asn.mmdb`, and any other `ipinfo*.mmdb`, plus `dbip-city-lite*.mmdb`, of which it loads only the one whose name sorts last (the newest month). With `--mmdb` or `PEWPEW_MMDB` any name works.

**Recommended:** use `~/.local/share/pewpew/geoip`. pewpew always looks there, it works the same on macOS and Linux and it needs no `sudo`. The commands below call it `$PEWPEW_GEOIP_DIR`; the same variable points pewpew at another folder.

```bash
mkdir -p ~/.local/share/pewpew/geoip
export PEWPEW_GEOIP_DIR=~/.local/share/pewpew/geoip
```

Then put your `.mmdb` files in that folder.

## Where to get a database

| Source | What you get | Cost and licence | Format |
|---|---|---|---|
| [MaxMind GeoLite2](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data) City and ASN | city and network owner | Free. Needs a free MaxMind account and a license key. Covered by MaxMind's GeoLite2 EULA: read it for the attribution and redistribution terms | MMDB |
| [MaxMind GeoIP2 City](https://www.maxmind.com/en/city_per) | more accurate city data | Paid. The licence for using it inside your own network differs from the licence for redistributing it | MMDB |
| [DB-IP City Lite](https://db-ip.com/db/lite.php) | city, with reduced coverage | Free. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), so credit DB-IP. Updated monthly | MMDB |
| [IPinfo](https://ipinfo.io/developers/database-download) location and ASN | city (paid location file) and network owner | An IPinfo account. The location file is a paid product. Read IPinfo's terms | MMDB |
| [IPinfo Lite](https://ipinfo.io/developers/ipinfo-lite-database) | country and ASN only, no city | Free with a sign-up. [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | MMDB |

Notes:

- **GeoLite2 is the one pewpew is built and tested against.** Start there.
- **City plus ASN.** The City databases above give a place. For the network owner, add GeoLite2 ASN (or MaxMind's paid GeoIP2 ISP). DB-IP also publishes an ASN Lite file, but I have not checked that pewpew reads its fields.
- **IPinfo.** pewpew reads IPinfo's MMDB files: `ipinfo_location.mmdb` is a City source and `ipinfo_asn.mmdb` fills the ASN slot. IPinfo's privacy files are skipped. IPinfo does not publish the type string inside its MMDB files, so pewpew recognises one by `ipinfo` in its type or file name, or else by the shape of its first record. IPinfo Lite has no city, so it places hosts at country level only. There is also an IPinfo API, which sends addresses to a third party when a token is set: see [IPinfo API](#ipinfo-api-on-with-a-token).
- **Not supported:** IP2Location LITE is `.bin` or `.csv`, and pewpew reads only MMDB.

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

Free, no account, published monthly, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). From a git clone:

```bash
uv run python scripts/fetch_geoip.py
```

It saves `dbip-city-lite-YYYY-MM.mmdb` into `$PEWPEW_GEOIP_DIR`, else `~/.local/share/pewpew/geoip` (or the folder given with `--dir`), and pewpew finds it there at the next start. Run it again each month: it skips a month it already has (`--force` downloads it again), uses last month's file when this month's is not out yet, and leaves older files for you to delete. A download that pewpew cannot read as a City database replaces nothing.

Without a clone, download the MMDB from [db-ip.com](https://db-ip.com/db/download/ip-to-city-lite), unpack the `.gz` and put the file in your folder under its own name.

**Credit DB-IP:** `IP Geolocation by DB-IP` (https://db-ip.com), CC BY 4.0. While a DB-IP database is loaded, the map and the hits page show that link (the map hides it on narrow screens and in the embedded view; Settings > About keeps it).

You can load it next to a GeoLite2 City file. Two City databases that agree raise pewpew's confidence in the place.

## Check that it worked

Start pewpew and read the `geo:` line it prints at startup:

```
geo:     GeoLite2-City (/home/you/.local/share/pewpew/geoip/GeoLite2-City.mmdb; built 2026-12-01, 4 days ago; sets the place), GeoLite2-ASN (/home/you/.local/share/pewpew/geoip/GeoLite2-ASN.mmdb)
```

Each City source shows its build date, its age and its role: `sets the place` or `vote`. With an IPinfo token the line also lists `ipinfo api (N cached), live, ranks above files while fresh`.

With no database found it says:

```
geo:     none
```

Then open the map. Hosts should appear in cities, and a host's panel should name its network.

## Which source sets the place

When several sources know an address, pewpew gives each a weight from its age, so a fresh source beats a stale one.

- **Live IPinfo API answer.** 2.0 when new, fading to 1.1 at its TTL (`--ipinfo-ttl`, 30 days). A fresh answer outranks any file. Past its TTL it would count under a new file, but in practice an expired answer is simply asked for again.
- **City `.mmdb` file.** 1.0 up to 30 days old, then fading in a straight line to 0.1 at one year, then 0.05: it still votes but only breaks ties. The age comes from the file's `build_epoch` metadata, else the file's modification time, and a file with no date at all counts 0.25.

The best-ranked source that has a fix sets the place. Its city, country, label and radius come with it: they are never mixed with another source's, so IPinfo's coordinates cannot carry a GeoLite2 city, and a chosen source with no city leaves the city empty. Every other source is a vote. At equal weight an IPinfo file beats the others, then the order of `--mmdb`.

**Agreement.** Sources within 300 km of each other agree and keep the radius. What happens when they disagree depends on who won:

- **A fresh IPinfo answer won.** Older files that disagree do not widen the radius. The place keeps IPinfo's own radius, or 25 km when the answer has none and names a city, or 100 km when it has no city. That default is an assumption, and pewpew says so: the host record and the winning vote carry `radius_assumed: true`, and the votes table shows the radius as "assumed". The disagreement stays visible: the votes list every source, and the host record's `geo_disagree_km` holds the largest distance between any two sources' fixes whenever they are more than 300 km apart.
- **Two files disagree and there is no fresh API answer, or the winning API answer is stale** (past its TTL, so it weighs under a fresh file). A source that disagrees by more than 300 km makes the place imprecise (the radius grows to at least the spread), but only if its weight is at least 0.5. A stale file that disagrees with a fresh source loses and does not blur the place. If every source is stale, pewpew compares them among themselves.
- **No API answer.** That means no token, an answer still pending, an answer with no location, a 429 pause or a used-up monthly budget. The files decide exactly as before, and the host is placed again as soon as the answer arrives.

Hints, provider ranges and CDN or anycast ranges still override all of this.

`--geo-order` changes the rule:

| Value | Meaning |
|---|---|
| `fresh` (default) | rank by age, as above |
| `file` | City files in `--mmdb` order, with the live API as one more vote, last |
| `api` | the live API first, then the files in order |

`--ipinfo-vote-only` is the same as `--geo-order file`.

In the map, a host's panel and a hop's panel have a collapsible `GeoIP` section. It is closed by default, and its header has a one-line summary: `3 sources · disagree by 2,113 km` (in a caution colour), `2 sources · agree`, or the name of the single source. Collapsible sections remember whether you opened or closed them, in your browser, across live refreshes, panels and reloads. The backbone link's "More detail" uses the same memory.

Inside, a `location source: …` line is followed by a table:

- **Source.** A short name such as `GeoLite2 City` or `IPinfo API · live`, with its age or build date under it. A file over a year old gets an `old database` tag.
- **Place.** City and country, or `no answer` when the source had nothing.
- **Fix.** Latitude and longitude.
- **Radius.**
- **Δ used.** The distance in km from the fix that was used. The row that was used says `used` and is bold. Rows more than 300 km away are amber.

Under the table, a line says `databases disagree by N km` or `the sources agree`, and the last line reads `placed by <name>`, adding `: the databases above were ignored` when a rule (hostname, hints file, cloud range and so on) placed the host instead.
The section is hidden when the server sends no source or no votes.

## IPinfo API (on with a token)

This feature **sends the addresses of hosts you talk to, and of routers on your paths, to a third party** (`ipinfo.io`). It is on whenever an IPinfo token is in the environment, and off otherwise. Without a token nothing is sent.

```bash
IPINFO_TOKEN=YOUR_TOKEN pewpew-map --apps --mmdb /path/to/GeoLite2-City.mmdb
```

- **Token.** It comes only from the environment: `IPINFO_TOKEN`, or the variable named by `--ipinfo-token-env`. The token is never an option, and pewpew never logs it, stores it or shows it. It goes in an `Authorization` header. `--no-ipinfo` turns the feature off even when a token is set. It never runs with `--demo` or `--offline`.
- **What is asked.** The public address of every host and hop router pewpew places or describes, newest first. Private, loopback, link-local, multicast and CGNAT addresses, this machine, the gateway and your WAN address are never sent. Only the IP address is sent.
- **Cache.** Answers live in their own file, `ipinfo-cache.sqlite`, next to the main database, so history pruning and the sanity check never touch it. You can copy or delete it freely. Git ignores it. It holds one row per address, or per covering prefix when a response states a network (the standard `/json` response does not, so it is usually per address). The whole response is stored, and "no location" answers too. `--ipinfo-ttl DUR` (default `30d`) says how long an answer is trusted.
- **Budget.** `--ipinfo-monthly-limit N` (default 150000, the plan size) is the number of requests a month. pewpew stops at 95% and spreads the rest over the days left in the UTC month, so one busy day cannot use up the month. A 429 pauses all requests until the next UTC month, and pewpew remembers that across restarts. The map keeps working from the cache and the local databases.
- **Backfill.** A background thread looks up the addresses pewpew has already seen, so ones from before you set a token get an answer too. It starts 90 seconds after start, then runs hourly. It covers every public address the server has seen: both ends of every flow in the traffic history, the host list, the hops and destinations of saved traceroutes (the newest finished trace per destination), both ends of named connections, and addresses in the lookup caches (reverse DNS, ASN, RDAP, ping, Shodan). It drops non-public addresses, addresses last seen more than 30 days ago, and addresses that already have a fresh answer (a cached answer for a covering prefix counts, and so does a cached "no location"). It logs counts only: `backfill: N addresses in saved traces, M covered by cache, K to ask for`, where N is all the addresses seen.
  - **Order.** (1) Addresses seen within the history window (`--retention`, 7 days by default) with the most traffic. (2) Hops and destinations of routes with traffic now or at least 1 MB. (3) Addresses with no city-level place, a country-sized radius, conflicting sources, or nothing known about their place. (4) Everything else, most recently seen first. Traffic older than the window does not count as recent.
  - **Pace.** One slow worker, about one request a second. It may use only `--ipinfo-backfill-share` percent (default 30) of the month's 95% ceiling and of each day's pace. When its part is used up it waits until tomorrow or next month, while live lookups keep going with the rest. It also waits during a 429 pause or an error backoff, and resumes by itself.
  - **Write-back.** When an answer lands, live or from the backfill, the saved hops with that address get the new location written into their saved trace, in batches of at most 200 traces a minute. `/api/routes` and the route chooser then show the better positions without a flood.
  - **Status.** `/api/info` has a `backfill` object inside `ipinfo`: state, todo, done, skipped, total, covered, share, used this month and to refresh.
  - `--no-ipinfo-backfill` turns it off and leaves only new addresses.
- **Counter.** At startup pewpew prints `ipinfo api: on, sends public IPs of hosts and hop routers to ipinfo.io`, then `ipinfo api: N of 150,000 requests this month, M cached`. That line repeats at every 5% step. `/api/info` has an `ipinfo` object with the month, used, limit, ceiling, today, cached, queued, hit rate, paused until and off.
- **How it counts.** The answer is one more vote, shown as `ipinfo api` in the votes. It never overrides a hint, a provider range, an anycast range or a city that a local database gives. It widens the radius when it disagrees with the place by more than 300 km. It places a host (`loc_src` `ipinfo`) only when no database names a city.
- **Not verified.** The API path (`https://ipinfo.io/IP/json` with a `Bearer` header) has not been tested against the live service. The IPinfo API documentation I could read did not describe what it does on a 429.

The IPinfo MMDB files described above are an optional extra, separate from the API.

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
