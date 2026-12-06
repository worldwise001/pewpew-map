# MikroTik

> [!CAUTION]
> **The MikroTik REST topology poller has not been tested against real RouterOS hardware yet.** It follows MikroTik's documentation and is covered by unit tests with synthetic data. Reports and fixes are welcome.

Flow logs (Traffic Flow NetFlow/IPFIX) and the TZSP sniffer stream are not supported yet. They are on the [to-do list](roadmap.md).

In the examples, `192.0.2.1` and `192.0.2.2` stand for your MikroTik devices.

## 1. Capture on a mirror port

Mirror the uplink (or any port you want to watch) to the port where the pewpew machine is plugged in, then capture there:

```bash
pewpew-map -i <mirror-interface> --watch <your-wan-ip>=wan
```

Port mirroring is set on the switch chip; see MikroTik's switch chip documentation for your model.

### Ports left off the map

UDP traffic on the common flow-collector ports (2055, 4739, 6343, 9995, 9996, 37008) is dropped from the map, so a router's feed to another collector doesn't show as traffic. Add more with `--exclude-port`, or turn this off with `--no-exclude`.

## 2. Add switch hops and hostnames (optional)

Create a read-only REST user on each device:

```
/user/group/add name=pewpew-ro policy=read,api,rest-api
/user/add name=pewpew group=pewpew-ro password=<something-long>
```

On the VM, pass one `--mikrotik` URL per device and the password in the environment:

```bash
PEWPEW_MIKROTIK_PASSWORD=... pewpew-map -i <mirror-interface> --mikrotik https://pewpew@192.0.2.1 --mikrotik https://pewpew@192.0.2.2
```

Use `--mikrotik-insecure` for self-signed certificates.

Every 60 s, pewpew reads from each device:

- identity
- interfaces
- bridge hosts
- neighbours (MNDP/LLDP)
- ARP
- DHCP leases
