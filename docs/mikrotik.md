# MikroTik

> [!CAUTION]
> **None of the MikroTik options have been tested against real RouterOS hardware yet**: not IPFIX/NetFlow from Traffic Flow, not the TZSP sniffer stream, not the REST topology poller. They follow MikroTik's documentation and are covered by unit tests with synthetic data. Reports and fixes are welcome.

## Run pewpew in a VM

pewpew is meant to run on a small VM. The router and switches send it data; nothing runs on the MikroTik itself.

**1. Flows (IPFIX recommended).** On the router, with `192.0.2.10` standing for your pewpew VM:

```
/ip/traffic-flow/set enabled=yes interfaces=all active-flow-timeout=1m
/ip/traffic-flow/target/add dst-address=192.0.2.10 port=2055 version=ipfix
```

```bash
python3 server.py --source flow --listen-port 2055 --allow-exporter <router-ip> --watch <your-wan-ip>=wan
```

- `active-flow-timeout=1m`: the default of 30m means long connections only show up every half hour.
- IPFIX carries IPv6 plus post-NAT addresses and ports. NAT fields are on by default under `/ip/traffic-flow/ipfix`.
- v9 and v5 also work.
- Traffic Flow only sees packets that reach the router's CPU. Hardware-offloaded bridging between switch-chip ports is invisible, and so are mirrored packets. Use a mirror port with `--source tshark` (or TZSP) on the VM if you want LAN-internal traffic. FastTracked connections may also be under-counted.
- The collector's own port and the other common flow ports (2055, 4739, 6343, 9995, 9996) plus TZSP 37008 are **dropped from the map**, so the feed doesn't draw itself. Add more with `--exclude-port`.

**2. Packets instead of flows (optional).** Stream a sniffer to the VM:

```
/tool/sniffer/set streaming-enabled=yes streaming-server=192.0.2.10:37008 filter-stream=yes
/tool/sniffer/start
```

```bash
python3 server.py --source tzsp
```

**3. Switch hops and hostnames (optional).** Create a read-only REST user on each device:

```
/user/group/add name=pewpew-ro policy=read,api,rest-api
/user/add name=pewpew group=pewpew-ro password=<something-long>
```

```bash
PEWPEW_MIKROTIK_PASSWORD=... python3 server.py --source flow --mikrotik https://pewpew@192.0.2.1 --mikrotik https://pewpew@192.0.2.2
```

pewpew reads identity, interfaces, bridge hosts, neighbours (MNDP/LLDP), ARP and DHCP leases every 60 s. Use `--mikrotik-insecure` for self-signed certificates.

MikroTik's Traffic Flow documentation: <https://manual.mikrotik.com/docs/diagnostics-monitoring-and-troubleshooting/traffic-flow/>
