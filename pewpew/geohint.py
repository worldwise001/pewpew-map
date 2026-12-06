"""Location hints for IPs that GeoIP can't place precisely (stdlib only).

Router and server hostnames usually carry a location: IATA airport codes (lax1, fra3,
ord-2), CLLI city codes used by North American carriers (sttlwa01, chcgil, nycmny), or
a plain city name (toronto, frankfurt). This module turns a reverse-DNS name into a
city with coordinates, and checks the guess against the country we already believe the
IP is in, so short codes inside ordinary words don't send packets to the wrong place.
"""
import math
import re

# name, country, lat, lon, IATA codes, CLLI-style prefixes, extra tokens
PLACES = [
    ("Seattle", "US", 47.61, -122.33, ["sea"], ["sttlwa"], []),
    ("Portland", "US", 45.52, -122.68, ["pdx"], ["ptldor"], []),
    ("San Jose", "US", 37.34, -121.89, ["sjc"], ["snjsca"], ["sanjose"]),
    ("Palo Alto", "US", 37.44, -122.14, ["pao"], ["plalca"], ["paloalto"]),
    ("Fremont", "US", 37.55, -121.99, [], ["frmtca"], ["fremont"]),
    ("San Francisco", "US", 37.77, -122.42, ["sfo"], ["snfcca"], ["sanfrancisco"]),
    ("Los Angeles", "US", 34.05, -118.24, ["lax"], ["lsanca"], ["losangeles"]),
    ("San Diego", "US", 32.72, -117.16, ["san"], ["sndgca"], ["sandiego"]),
    ("Las Vegas", "US", 36.17, -115.14, ["las"], ["lsvgnv"], ["lasvegas"]),
    ("Phoenix", "US", 33.45, -112.07, ["phx"], ["phnxaz"], ["phoenix"]),
    ("Salt Lake City", "US", 40.76, -111.89, ["slc"], ["slkcut"], ["saltlake"]),
    ("Denver", "US", 39.74, -104.99, ["den"], ["dnvrco"], ["denver"]),
    ("Dallas", "US", 32.78, -96.80, ["dfw", "dal"], ["dllstx"], ["dallas"]),
    ("Houston", "US", 29.76, -95.37, ["iah", "hou"], ["hstntx"], ["houston"]),
    ("Austin", "US", 30.27, -97.74, ["aus"], ["austtx"], ["austin"]),
    ("Kansas City", "US", 39.10, -94.58, ["mci"], ["kscymo"], ["kansascity"]),
    ("Minneapolis", "US", 44.98, -93.27, ["msp"], ["mplsmn"], ["minneapolis"]),
    ("Chicago", "US", 41.88, -87.63, ["ord", "chi", "mdw"], ["chcgil"], ["chicago"]),
    ("St. Louis", "US", 38.63, -90.20, ["stl"], ["stlsmo"], ["stlouis"]),
    ("Detroit", "US", 42.33, -83.05, ["dtw"], ["dtrtmi"], ["detroit"]),
    ("Columbus", "US", 39.96, -83.00, ["cmh"], ["clmboh"], ["columbus"]),
    ("Cleveland", "US", 41.50, -81.69, ["cle"], ["clevoh"], ["cleveland"]),
    ("Atlanta", "US", 33.75, -84.39, ["atl"], ["atlnga"], ["atlanta"]),
    ("Miami", "US", 25.76, -80.19, ["mia"], ["miamfl"], ["miami"]),
    ("Tampa", "US", 27.95, -82.46, ["tpa"], ["tamqfl"], ["tampa"]),
    ("Jacksonville", "US", 30.33, -81.66, ["jax"], ["jcvlfl"], ["jacksonville"]),
    ("Charlotte", "US", 35.23, -80.84, ["clt"], ["chrlnc"], ["charlotte"]),
    ("Raleigh", "US", 35.78, -78.64, ["rdu"], ["rlghnc"], ["raleigh"]),
    ("Ashburn", "US", 39.04, -77.49, ["iad"], ["asbnva"], ["ashburn"]),
    ("Washington", "US", 38.91, -77.04, ["dca", "was"], ["washdc"], ["washington"]),
    ("Baltimore", "US", 39.29, -76.61, ["bwi"], ["bltmmd"], ["baltimore"]),
    ("Philadelphia", "US", 39.95, -75.17, ["phl"], ["phlapa"], ["philadelphia"]),
    ("Pittsburgh", "US", 40.44, -80.00, ["pit"], ["pitbpa"], ["pittsburgh"]),
    ("New York", "US", 40.71, -74.01, ["jfk", "lga", "nyc"], ["nycmny", "nwyynyx"], ["newyork"]),
    ("Newark", "US", 40.74, -74.17, ["ewr"], ["nwrknj"], ["newark"]),
    ("Secaucus", "US", 40.79, -74.06, [], ["scaunj"], ["secaucus"]),
    ("Boston", "US", 42.36, -71.06, ["bos"], ["bstnma"], ["boston"]),
    ("Buffalo", "US", 42.89, -78.88, ["buf"], ["bffony"], ["buffalo"]),
    ("Honolulu", "US", 21.31, -157.86, ["hnl"], ["hnllhi"], ["honolulu"]),
    ("Anchorage", "US", 61.22, -149.90, ["anc"], ["anchak"], ["anchorage"]),
    ("Toronto", "CA", 43.65, -79.38, ["yyz", "yto"], ["trnton", "toroon"], ["toronto", "tor"]),
    ("Montreal", "CA", 45.50, -73.57, ["yul"], ["mtrlpq"], ["montreal", "mtl", "mtrl"]),
    ("Ottawa", "CA", 45.42, -75.70, ["yow"], ["ottwon"], ["ottawa"]),
    ("Quebec City", "CA", 46.81, -71.21, ["yqb"], ["qubcpq"], ["quebec"]),
    ("Vancouver", "CA", 49.28, -123.12, ["yvr"], ["vncvbc"], ["vancouver", "van"]),
    ("Calgary", "CA", 51.05, -114.07, ["yyc"], ["clgrab"], ["calgary"]),
    ("Edmonton", "CA", 53.55, -113.49, ["yeg"], ["edtnab"], ["edmonton"]),
    ("Winnipeg", "CA", 49.90, -97.14, ["ywg"], ["wnpgmb"], ["winnipeg"]),
    ("Halifax", "CA", 44.65, -63.58, ["yhz"], ["hlfxns"], ["halifax"]),
    ("Mexico City", "MX", 19.43, -99.13, ["mex"], [], ["mexico"]),
    ("Queretaro", "MX", 20.59, -100.39, ["qro"], [], ["queretaro"]),
    ("Sao Paulo", "BR", -23.55, -46.63, ["gru", "sao"], [], ["saopaulo"]),
    ("Fortaleza", "BR", -3.73, -38.52, ["for"], [], ["fortaleza"]),
    ("Rio de Janeiro", "BR", -22.91, -43.17, ["gig", "rio"], [], ["riodejaneiro"]),
    ("Buenos Aires", "AR", -34.60, -58.38, ["eze", "bue"], [], ["buenosaires"]),
    ("Santiago", "CL", -33.45, -70.67, ["scl"], [], ["santiago"]),
    ("Bogota", "CO", 4.71, -74.07, ["bog"], [], ["bogota"]),
    ("Lima", "PE", -12.05, -77.04, ["lim"], [], ["lima"]),
    ("London", "GB", 51.51, -0.13, ["lhr", "lon", "lcy"], [], ["london", "ldn"]),
    ("Manchester", "GB", 53.48, -2.24, ["man"], [], ["manchester"]),
    ("Dublin", "IE", 53.35, -6.26, ["dub"], [], ["dublin"]),
    ("Amsterdam", "NL", 52.37, 4.90, ["ams"], [], ["amsterdam"]),
    ("Brussels", "BE", 50.85, 4.35, ["bru"], [], ["brussels"]),
    ("Paris", "FR", 48.86, 2.35, ["cdg", "par", "ory"], [], ["paris"]),
    ("Marseille", "FR", 43.30, 5.37, ["mrs"], [], ["marseille"]),
    ("Frankfurt", "DE", 50.11, 8.68, ["fra"], [], ["frankfurt"]),
    ("Berlin", "DE", 52.52, 13.40, ["ber", "txl"], [], ["berlin"]),
    ("Munich", "DE", 48.14, 11.58, ["muc"], [], ["munich", "muenchen"]),
    ("Hamburg", "DE", 53.55, 9.99, ["ham"], [], ["hamburg"]),
    ("Nuremberg", "DE", 49.45, 11.08, ["nue"], [], ["nuremberg", "nuernberg"]),
    ("Dusseldorf", "DE", 51.23, 6.77, ["dus"], [], ["dusseldorf", "duesseldorf"]),
    ("Zurich", "CH", 47.37, 8.54, ["zrh"], [], ["zurich"]),
    ("Geneva", "CH", 46.20, 6.14, ["gva"], [], ["geneva"]),
    ("Vienna", "AT", 48.21, 16.37, ["vie"], [], ["vienna", "wien"]),
    ("Milan", "IT", 45.46, 9.19, ["mxp", "mil", "lin"], [], ["milan", "milano"]),
    ("Rome", "IT", 41.90, 12.50, ["fco", "rom"], [], ["rome", "roma"]),
    ("Madrid", "ES", 40.42, -3.70, ["mad"], [], ["madrid"]),
    ("Barcelona", "ES", 41.39, 2.17, ["bcn"], [], ["barcelona"]),
    ("Lisbon", "PT", 38.72, -9.14, ["lis"], [], ["lisbon", "lisboa"]),
    ("Copenhagen", "DK", 55.68, 12.57, ["cph"], [], ["copenhagen"]),
    ("Stockholm", "SE", 59.33, 18.07, ["arn", "sto"], [], ["stockholm"]),
    ("Oslo", "NO", 59.91, 10.75, ["osl"], [], ["oslo"]),
    ("Helsinki", "FI", 60.17, 24.94, ["hel"], [], ["helsinki"]),
    ("Warsaw", "PL", 52.23, 21.01, ["waw"], [], ["warsaw", "warszawa"]),
    ("Prague", "CZ", 50.08, 14.44, ["prg"], [], ["prague", "praha"]),
    ("Budapest", "HU", 47.50, 19.04, ["bud"], [], ["budapest"]),
    ("Bucharest", "RO", 44.43, 26.10, ["otp", "buh"], [], ["bucharest"]),
    ("Sofia", "BG", 42.70, 23.32, ["sof"], [], ["sofia"]),
    ("Athens", "GR", 37.98, 23.73, ["ath"], [], ["athens"]),
    ("Istanbul", "TR", 41.01, 28.98, ["ist"], [], ["istanbul"]),
    ("Kyiv", "UA", 50.45, 30.52, ["kbp", "iev"], [], ["kyiv", "kiev"]),
    ("Moscow", "RU", 55.76, 37.62, ["svo", "dme", "mow"], [], ["moscow"]),
    ("Tel Aviv", "IL", 32.09, 34.78, ["tlv"], [], ["telaviv"]),
    ("Dubai", "AE", 25.20, 55.27, ["dxb"], [], ["dubai"]),
    ("Fujairah", "AE", 25.13, 56.33, ["fjr"], [], ["fujairah"]),
    ("Mumbai", "IN", 19.08, 72.88, ["bom"], [], ["mumbai"]),
    ("Chennai", "IN", 13.08, 80.27, ["maa"], [], ["chennai"]),
    ("Delhi", "IN", 28.61, 77.21, ["del"], [], ["delhi"]),
    ("Singapore", "SG", 1.35, 103.82, ["sin"], [], ["singapore"]),
    ("Kuala Lumpur", "MY", 3.14, 101.69, ["kul"], [], ["kualalumpur"]),
    ("Jakarta", "ID", -6.21, 106.85, ["cgk", "jkt"], [], ["jakarta"]),
    ("Bangkok", "TH", 13.76, 100.50, ["bkk"], [], ["bangkok"]),
    ("Hong Kong", "HK", 22.32, 114.17, ["hkg"], [], ["hongkong"]),
    ("Taipei", "TW", 25.03, 121.57, ["tpe"], [], ["taipei"]),
    ("Manila", "PH", 14.60, 120.98, ["mnl"], [], ["manila"]),
    ("Tokyo", "JP", 35.68, 139.69, ["nrt", "hnd", "tyo"], [], ["tokyo"]),
    ("Osaka", "JP", 34.69, 135.50, ["kix", "osa"], [], ["osaka"]),
    ("Seoul", "KR", 37.57, 126.98, ["icn", "sel"], [], ["seoul"]),
    ("Beijing", "CN", 39.90, 116.41, ["pek", "bjs"], [], ["beijing"]),
    ("Shanghai", "CN", 31.23, 121.47, ["pvg", "sha"], [], ["shanghai"]),
    ("Guangzhou", "CN", 23.13, 113.26, ["can"], [], ["guangzhou"]),
    ("Sydney", "AU", -33.87, 151.21, ["syd"], [], ["sydney"]),
    ("Melbourne", "AU", -37.81, 144.96, ["mel"], [], ["melbourne"]),
    ("Brisbane", "AU", -27.47, 153.03, ["bne"], [], ["brisbane"]),
    ("Perth", "AU", -31.95, 115.86, ["per"], [], ["perth"]),
    ("Auckland", "NZ", -36.85, 174.76, ["akl"], [], ["auckland"]),
    ("Johannesburg", "ZA", -26.20, 28.05, ["jnb"], [], ["johannesburg"]),
    ("Cape Town", "ZA", -33.92, 18.42, ["cpt"], [], ["capetown"]),
    ("Lagos", "NG", 6.52, 3.38, ["los"], [], ["lagos"]),
    ("Nairobi", "KE", -1.29, 36.82, ["nbo"], [], ["nairobi"]),
    ("Cairo", "EG", 30.04, 31.24, ["cai"], [], ["cairo"]),
]

IATA, CLLI, WORDS, BY_CITY = {}, {}, {}, {}
for _name, _cc, _lat, _lon, _iata, _clli, _words in PLACES:
    _p = {"city": _name, "cc": _cc, "lat": _lat, "lon": _lon}
    BY_CITY[_name.lower().replace(" ", "").replace(".", "")] = _p
    for _c in _iata:
        IATA.setdefault(_c, _p)
    for _c in _clli:
        CLLI[_c] = _p
    for _w in _words:
        WORDS[_w] = _p

TOKEN = re.compile(r"[a-z]+")
RULES = None  # hints.Hints, set by hints.load()


def from_hostname(name, expect_cc=None):
    """Best (place, how) for a router/server hostname, or (None, None).

    expect_cc: country we already believe the IP is in (GeoIP/ASN). Short codes are only
    trusted when they agree with it; whole city names and CLLI codes are trusted unless
    they contradict it.
    """
    if not name:
        return None, None
    if RULES is not None:  # site-specific naming schemes from hints.json win
        place, how = RULES.place_for_name(name)
        if place:
            return place, how
    labels = name.lower().rstrip(".").split(".")
    if len(labels) > 2:
        labels = labels[:-2]  # drop the registrable domain: "ntt.net" says nothing about where
    cands = []
    for label in labels:
        for raw in re.split(r"[-_]", label):
            for tok in TOKEN.findall(raw):
                if tok in WORDS and len(tok) >= 4:
                    cands.append((3, WORDS[tok], "hostname"))
                if len(tok) >= 6 and tok[:6] in CLLI:
                    cands.append((3, CLLI[tok[:6]], "CLLI code"))
                if tok in WORDS and len(tok) < 4:
                    # numbered ("tor1", Hurricane Electric's Toronto) is a site code; bare ("tor") is just a word
                    cands.append((2 if raw != tok else 1, WORDS[tok], "hostname"))
                if len(tok) == 3 and tok in IATA:
                    # "lax1", "fra-3", "ord" as a whole token: airport-code convention
                    # numbered ("lax1", "yto20") is the airport-code convention; a bare 3-letter label
                    # ("icn", "chi") is often just a product/network name, so it needs the country to agree
                    cands.append((2 if raw != tok else 1, IATA[tok], "IATA code"))
    best = None
    for score, place, how in cands:
        if expect_cc:
            if place["cc"] != expect_cc:
                continue
            score += 1
        elif score < 2:
            continue  # a bare short code with nothing to confirm it
        if best is None or score > best[0]:
            best = (score, place, how)
    return (best[1], best[2]) if best else (None, None)


def city_lookup(city, cc=None):
    p = BY_CITY.get((city or "").lower().replace(" ", "").replace(".", ""))
    if p and (not cc or p["cc"] == cc):
        return p
    return None


def contradicts(geo, place, km=500):
    """True when a GeoIP fix and a place from a name are further apart than `km`."""
    if not geo or geo.get("lat") is None:
        return False
    p1, p2 = math.radians(geo["lat"]), math.radians(place["lat"])
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(place["lon"] - geo["lon"]) / 2) ** 2
    return 12742 * math.asin(math.sqrt(a)) > km


def is_coarse(geo):
    """True when GeoIP only knows the country (or nothing)."""
    return not geo or geo.get("lat") is None or (geo.get("radius") or 0) >= 500 or not geo.get("city")
