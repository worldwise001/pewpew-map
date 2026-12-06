"""Shodan, for hosts nothing else can name. Opt-in twice: `--shodan` (click to look up) and `--shodan-auto` (below).

Pure helpers first (no network, tested with documentation addresses):
  is_generic_ptr(ip, name)  a reverse-DNS name that says nothing: ec2-192-0-2-1.compute-1.amazonaws.com, 192-0-2-1.example.net
  summarize(answer)         what InternetDB / the host API already returned, as names, domains, ports, products, tags
                            and one short "what is it" line. Nothing is invented: a DNS record is never made up.
  badges(summary)           chips for the host panel, all kind "shodan" (see badges.py for the shape)

AutoShodan is the optional background worker. Sent to Shodan: the IP address, in the URL path, nothing else (docs/privacy.md).
Limits: at most `per_hour` lookups per rolling hour (the count survives a restart), one at a time with a pause between,
one lookup per address per 7 days (from either path), busiest hosts first, only global addresses of hosts that
have no useful name, and the whole worker backs off after an error (5 min, doubling up to an hour).
"""
import ipaddress
import re
import threading
import time

DAY = 86400
TTL = 7 * DAY
GENERIC_SUFFIXES = (".compute.amazonaws.com", ".compute-1.amazonaws.com", ".amazonaws.com.cn", ".googleusercontent.com",
                    ".cloudapp.azure.com", ".cloudapp.net", ".compute.oraclecloud.com", ".members.linode.com",
                    ".ip.linodeusercontent.com", ".your-server.de", ".clients.your-server.de", ".vultrusercontent.com",
                    ".bc.googleusercontent.com", ".static.hetzner.de")
_FOUR = re.compile(r"(?<!\d)(\d{1,3})[-.](\d{1,3})[-.](\d{1,3})[-.](\d{1,3})(?!\d)")
MULTI_TLD = {"co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.jp", "co.nz", "com.br", "com.cn",
             "co.in", "co.za", "com.mx", "com.tr", "com.sg", "co.kr", "com.tw", "com.hk"}
PORT_GROUPS = (
    ("DNS server", {53}),
    ("web", {80, 443, 8080, 8443, 8000, 8888}),
    ("mail", {25, 465, 587, 143, 993, 110, 995}),
    ("database", {3306, 5432, 6379, 27017, 9200, 1433, 11211}),
    ("VPN", {500, 4500, 1194, 51820, 1701, 1723}),
)
CAUTION_TAGS = {"vpn", "tor", "proxy", "scanner", "honeypot", "malware", "compromised"}


def is_global(ip):
    """Routable on the public internet (not LAN, loopback, CGNAT, documentation or other reserved space)."""
    try:
        return ipaddress.ip_address(ip).is_global
    except ValueError:
        return False


def is_generic_ptr(ip, name):
    """True for a reverse-DNS name that carries no identity: it embeds the address (dashes or dots, either order) or
    sits under a cloud provider's default naming zone. An empty name is not 'generic', just missing."""
    n = (name or "").strip().rstrip(".").lower()
    if not n:
        return False
    if n.endswith(GENERIC_SUFFIXES):
        return True
    try:
        octets = [str(int(x)) for x in ip.split(".")] if ":" not in ip else None
    except ValueError:
        octets = None
    if octets:
        for m in _FOUR.finditer(n):
            got = [str(int(x)) for x in m.groups()]
            if got == octets or got[::-1] == octets:
                return True
    elif ":" in ip:
        try:
            full = ipaddress.ip_address(ip).exploded.replace(":", "")
        except ValueError:
            return False
        return full[-8:] in n.replace("-", "").replace(":", "").replace(".", "")
    return False


def registrable(name):
    """Last two labels (three under a known multi-part TLD): a heuristic, not the public-suffix list."""
    parts = [p for p in name.lower().strip(".").split(".") if p]
    if len(parts) <= 2:
        return ".".join(parts)
    return ".".join(parts[-3:] if ".".join(parts[-2:]) in MULTI_TLD else parts[-2:])


def _product(cpe):
    """'cpe:/a:apache:http_server:2.4.41' or 'cpe:2.3:a:apache:http_server:2.4.41:...' -> 'apache http_server 2.4.41'."""
    bits = cpe.split(":")
    bits = bits[2:] if cpe.startswith("cpe:2.3:") else bits[1:]
    bits = [b.replace("_", " ") for b in bits[1:4] if b and b != "*"]
    if len(bits) > 1 and bits[0] == bits[1]:
        bits = bits[1:]   # nginx:nginx -> nginx
    return " ".join(bits)


def summarize(ans, ip=""):
    """{names, domains, ports, products, tags, vulns, summary, service} from an InternetDB/API answer, or {} if not found."""
    if not ans or not ans.get("found"):
        return {}
    ports = sorted({p for p in ans.get("ports") or [] if isinstance(p, int)})
    names = []
    for n in ans.get("hostnames") or []:
        n = str(n).strip().rstrip(".").lower()
        if n and n not in names:
            names.append(n)
    names = names[:10]
    useful = [n for n in names if not is_generic_ptr(ip, n)]
    domains = []
    for n in useful:
        d = registrable(n)
        if d and d not in domains:
            domains.append(d)
    products = []
    for c in ans.get("cpes") or []:
        p = _product(str(c))
        if p and p not in products:
            products.append(p)
    tags = [str(t).lower() for t in ans.get("tags") or []]
    vulns = list(ans.get("vulns") or [])
    ps = set(ports)
    bits = []
    for label, group in PORT_GROUPS:
        if ps & group:
            bits.append(label + (": " + useful[0] if label == "web" and useful else ""))
    if ports == [22]:
        bits.append("SSH only")
    elif 22 in ps and bits:
        bits.append("SSH")
    if "vpn" in tags and "VPN" not in bits:
        bits.append("VPN")
    if not ports:
        bits.append("no open ports seen")
    elif not bits:
        bits.append(f"{len(ports)} open port{'s' * (len(ports) != 1)}")
    service = domains[0] if domains else (useful[0] if useful else (products[0] if products else ""))
    return {"names": names, "useful_names": useful, "domains": domains, "ports": ports, "products": products,
            "tags": tags, "vulns": vulns, "summary": "; ".join(bits), "service": service}


def best_name(ans, ip=""):
    """The name to show for a host that has none: the most useful Shodan hostname, else ''."""
    s = summarize(ans, ip)
    return (s.get("useful_names") or [""])[0]


def badges(ans, ip=""):
    """Chips (kind 'shodan', confidence 'low' because it is a third party's scan, perhaps days old)."""
    s = summarize(ans, ip)
    if not s:
        return []
    def b(label, tone, title):
        return {"kind": "shodan", "label": label, "tone": tone, "confidence": "low", "title": title}
    out, ports = [], set(s["ports"])
    if 53 in ports:
        out.append(b("serves DNS", "info", "Shodan saw port 53 open"))
    if ports & {80, 443, 8080, 8443}:
        out.append(b("web: " + s["useful_names"][0] if s["useful_names"] else "web", "info",
                     "Shodan saw a web port open" + (f"; names: {', '.join(s['useful_names'][:4])}" if s["useful_names"] else "")))
    if ports & {25, 465, 587, 993, 995, 143, 110}:
        out.append(b("mail", "info", "Shodan saw a mail port open"))
    if s["ports"] == [22]:
        out.append(b("SSH only", "info", "Shodan saw only port 22 open"))
    for p in s["products"][:3]:
        out.append(b(p, "info", "from the CPE list Shodan returned"))
    for t in s["tags"][:6]:
        out.append(b(t, "caution" if t in CAUTION_TAGS else "info", f"Shodan tag '{t}'"))
    if s["vulns"]:
        out.append(b(f"{len(s['vulns'])} CVE{'s' * (len(s['vulns']) != 1)} listed", "caution",
                     "CVEs Shodan lists for this address; not verified"))
    return out


def enrich(ans, ip=""):
    """A cached answer plus its summary, for the API (computed on read, so rule changes apply to old rows)."""
    if not ans:
        return ans
    s = summarize(ans, ip)
    return {**ans, **{k: s[k] for k in ("domains", "products", "summary", "service") if k in s}} if s else ans


class AutoShodan:
    """One serial worker: looks up the busiest unknown remote hosts, a few per hour. Never started with --demo or --offline."""
    BUDGET_KEY = ("shodan-auto", "budget")

    def __init__(self, lookups, per_hour=30, gap=2.0, ttl=TTL, clock=time.time, sleep=time.sleep):
        self.lk, self.per_hour, self.gap, self.ttl = lookups, max(1, min(int(per_hour), 120)), gap, ttl
        self.clock, self.sleep = clock, sleep
        self.paused_until, self.backoff = 0.0, 300.0
        self.fails = {}            # ip -> (count, last failure); 3 failures: leave it for a day
        self.done = self.errors = 0
        self.lock = threading.Lock()

    # ---- budget (persisted so a restart cannot reset it)
    def _stamps(self):
        v = self.lk.store.get(self.BUDGET_KEY[0], self.BUDGET_KEY[1], 10 * DAY) or {}
        return [t for t in v.get("t", []) if self.clock() - t < 3600]

    def left(self):
        return self.per_hour - len(self._stamps())

    def _spend(self):
        self.lk.store.put(self.BUDGET_KEY[0], self.BUDGET_KEY[1], {"t": self._stamps() + [self.clock()]})

    # ---- who is unknown
    @staticmethod
    def candidates(state):
        """Remote, global hosts with no useful name, busiest first: [(bytes, ip)]."""
        with state.lock:
            hosts = [(h.bytes_in + h.bytes_out, ip, list(h.names), h.hostname, h.hn_prio, getattr(h, "shodan_name", ""))
                     for ip, h in state.hosts.items() if h.kind == "remote"]
        out = []
        for b, ip, names, hostname, prio, sname in sorted(hosts, reverse=True):
            if hostname and prio >= 2:
                continue
            if sname or any(not is_generic_ptr(ip, n) for n in names):
                continue
            if is_global(ip):
                out.append((b, ip))
        return out

    def step(self, state, limit=200):
        """Apply cached answers to unnamed hosts, then make at most one lookup. Returns the IP asked about, or ''."""
        if self.clock() < self.paused_until:
            return ""
        for _b, ip in self.candidates(state)[:limit]:
            hit = self.lk.shodan_peek(ip, self.ttl)
            if hit is not None:
                name = best_name(hit, ip)
                if name:
                    state.apply_shodan_name(ip, name)
                continue
            n, last = self.fails.get(ip, (0, 0))
            if n >= 3 and self.clock() - last < DAY:
                continue
            if self.left() <= 0:
                return ""
            self._spend()
            try:
                ans = self.lk.shodan_lookup(ip, self.ttl, origin="auto")
            except Exception:   # any failure pauses the whole worker; the address is not retried at once
                self.errors += 1
                self.fails[ip] = (n + 1, self.clock())
                self.paused_until = self.clock() + self.backoff
                self.backoff = min(self.backoff * 2, 3600.0)
                return ip
            self.backoff = 300.0
            self.done += 1
            if isinstance(ans, dict) and ans.get("error"):   # refused (e.g. not global): count it, do not retry
                self.fails[ip] = (3, self.clock())
                return ip
            name = best_name(ans, ip)
            if name:
                state.apply_shodan_name(ip, name)
            return ip
        return ""

    def status(self):
        return {"per_hour": self.per_hour, "left": self.left(), "done": self.done, "errors": self.errors,
                "paused_until": self.paused_until if self.paused_until > self.clock() else None}

    def run(self, state, idle=30.0):
        while True:
            try:
                asked = self.step(state)
            except Exception:
                asked = ""
            self.sleep(self.gap if asked else idle)
