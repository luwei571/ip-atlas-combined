# IP Atlas · Local IP Geolocation Lookup

[简体中文](README.md) | **English**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=nodejs&logoColor=white)](https://nodejs.org/)
[![Local only](https://img.shields.io/badge/network-127.0.0.1-blue)](http://127.0.0.1:8097/)

**Live demo (GitHub Pages): <https://ip.sceau.de/>**

A local-first IP lookup tool running on `127.0.0.1`. It combines IPIP and MaxMind databases with special-address classification, IPv4-mapped IPv6 normalization, ASN / organization / network data, CIDR summary, batch lookup, side-by-side database comparison, history, and health checks. All geolocation lookups are resolved locally; the page loads no external fonts, images, or analytics scripts.

![IP Atlas screenshot](docs/screenshot.png)

## Online Demo (GitHub Pages)

- Demo URL: <https://ip.sceau.de/>
- The demo is hosted on GitHub Pages and published from `public/` by GitHub Actions (`.github/workflows/pages.yml`).
- Frontend-only demo mode: only when the page is not served from `127.0.0.1` / `localhost`, `public/demo-shim.js` handles `/api/*` in the browser and calls the public `https://ipwho.is` API directly. It does not use the local IPIP / MaxMind databases, and results may differ from the local version.
- Privacy note: queried IP addresses are sent to `ipwho.is`. Private, loopback, documentation, and other special addresses are still classified locally in the browser without any request.
- Local mode keeps using the Node server and local databases; it is unaffected by the demo adapter.

### Demo Automation

| Workflow | File | Trigger | What it does |
|---|---|---|---|
| Deploy GitHub Pages demo | `.github/workflows/pages.yml` | push to `main` / manual | Syntax check and deploy `public/` to GitHub Pages |
| Smoke test demo | `.github/workflows/smoke.yml` | after GitHub Pages deployment / manual | Runs Playwright against `https://ip.sceau.de/`, verifies `223.5.5.5`, `127.0.0.1`, CIDR, batch lookup, and a clean console; uploads a screenshot artifact and opens or updates an Issue on failure |
| Upstream API check | `.github/workflows/upstream-check.yml` | daily at 01:00 UTC (09:00 Beijing) / manual | Verifies `ipwho.is` IPv4 / IPv6 response schema, CORS header, and key fields; opens or updates an Issue on failure |

Local checks (smoke test requires Playwright: `npm install --no-save --package-lock=false playwright@1.66.1 && npx playwright install chromium`):

```bash
npm run check
npm run check:upstream
npm run smoke
```

## Features

- **Local combined lookup**: China IPv4 prefers IPIP, while overseas IPv4 and IPv6 use MaxMind, with automatic fallback when data is stale or city data is missing.
- **Visible data versions**: reads MMDB build dates, age, file size, and SHA-256; marks databases stale after a configurable threshold.
- **Special-address classification**: private, loopback, link-local, CGNAT, multicast, documentation, reserved, and other non-public ranges are classified correctly instead of being reported as "private" or "unknown".
- **IPv4-mapped IPv6**: `::ffff:223.5.5.5` is normalized to `223.5.5.5` for lookup, with the original input shown.
- **ASN information**: optional GeoLite2-ASN provides `ASxxxx`, organization name, and announced network.
- **CIDR summary**: IPv4 / IPv6 CIDR with network address, usable range, total addresses, and first / middle / last samples.
- **Batch lookup and export**: newline or comma separated input, up to 200 entries, exportable as CSV / JSON.
- **Database comparison**: side-by-side hit status for IPIP, MaxMind, and ASN, plus the selected source.
- **History**: stores the latest 30 lookups locally; supports pin, delete, and copy.
- **Request race protection**: a new query aborts the previous one so stale responses cannot overwrite newer results; self public IP is cached for 60 seconds.
- **Health checks and graceful degradation**: missing or stale databases are never faked; `/api/health` reports `ok` / `stale` / `degraded`.
- **HTTP hardening**: `HEAD`, gzip, ETag / 304, Host allowlist, CSP, `X-Frame-Options: DENY`, and more.

## Quick Start

Requires Node.js 18+.

```bash
git clone https://github.com/luwei571/ip-atlas-combined.git
cd ip-atlas-combined
npm install
```

Place database files into `data/` (**database files are not included in this repository**; see "Data and Licensing" below):

```bash
mkdir -p data
curl -L -o data/maxmind-city.mmdb https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-City.mmdb
curl -L -o data/maxmind-asn.mmdb  https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-ASN.mmdb
```

> P3TERX/GeoLite.mmdb is a community mirror and is not affiliated with this project. You can also download the files from MaxMind with your own account and rename them as shown above. With only `maxmind-city.mmdb` the service still starts, but without IPIP China-city preference, ASN data, or province fallback.

Start the server:

```bash
npm start
```

On Windows you can also double-click `start.bat`. Open <http://127.0.0.1:8097/>. The service listens on `127.0.0.1` by default.

```text
http://127.0.0.1:8097/?ip=223.5.5.5
http://127.0.0.1:8097/?ip=223.5.5.0%2F24
```

## Data Files

| File | Required | Notes |
|---|---|---|
| `data/maxmind-city.mmdb` | Recommended | MaxMind GeoLite2-City or GeoIP2-City, global IPv4 / IPv6 city data |
| `data/maxmind-asn.mmdb` | Optional | MaxMind GeoLite2-ASN or GeoIP2-ASN for ASN, organization, and network |
| `data/ipip-cn.mmdb` | Optional | IPIP-derived China city database; bring your own licensed copy. Schema documented below. |
| `data/cn-prov.bin` + `data/cn-prov.txt` | Optional | China IPv4 province fallback table; bring your own licensed source. |

Without `ipip-cn.mmdb` or `cn-prov`, the service still runs and resolves through MaxMind; `/api/health` reports `degraded` and shows a banner in the UI. See [data/README.md](data/README.md) for details.

## Lookup Rules

Each lookup is resolved at request time; the two databases are never physically merged:

1. **IPv4 + IPIP says China + IPIP has city + IPIP is fresh**: use the full IPIP record.
2. **Else MaxMind has city**: use the full MaxMind record (including China IPv4 fallback when IPIP has no city or is stale, and all IPv6).
3. **Else MaxMind has country**: use MaxMind country-level result.
4. **Else IPIP says China + has province**: use IPIP province-level result; if IPIP has no province, fill province from `cn_prov` and leave city and coordinates empty.
5. **Else IPIP has country**: use IPIP country-level result only when MaxMind missed.
6. If neither database matches, return "not found".

Details:

- **Staleness policy**: an MMDB built more than `STALE_DAYS` days ago (default 180) is considered stale. When IPIP is stale, public lookups prefer MaxMind instead of using stale IPIP records; IPIP is kept only as a last-resort fallback when MaxMind has no record, with an explicit reason.
- City names are never mixed with coordinates from another database: the selected database supplies city, coordinates, and timezone together.
- When IPIP and MaxMind disagree on country, the preferred source in the selection order wins and `source.conflict` is set.
- The IPIP preview database is **IPv4-only**; IPv6 skips IPIP.
- `accuracy_radius` is returned only when MaxMind with city data is selected; it is a city-level estimate, not an exact radius.
- Special addresses do not query public geolocation databases; `source.code` is `SPECIAL` and `is_public` is `false`.

## API

### `GET /api/lookup`

```text
GET /api/lookup?ip=223.5.5.5
GET /api/lookup?ip=2400:3200::1
GET /api/lookup?ip=223.5.5.0/24
GET /api/lookup
GET /api/lookup?refresh=1
```

- Without `ip`: fetches the machine's public IP from `api64.ipify.org`, falling back to `ipwho.is`; the result is cached for 60 seconds and `refresh=1` forces a refresh.
- Geolocation itself is always resolved by local databases; target IPs are never sent to third-party geolocation APIs.
- Supports `IP`, `IP:port`, `[IPv6]:port`, `IPv4-mapped IPv6`, and CIDR.
- Invalid input returns HTTP 400 with a message.

Sample single-IP response (excerpt):

```json
{
  "success": true,
  "ip": "223.5.5.5",
  "type": "IPv4",
  "is_public": true,
  "ip_class": { "code": "public", "label": "公网地址" },
  "country": "中国",
  "country_code": "CN",
  "region": "浙江",
  "city": "杭州",
  "latitude": 30.2943,
  "longitude": 120.1663,
  "connection": {
    "asn": "AS45102",
    "asn_number": 45102,
    "as_org": "Alibaba (US) Technology Co., Ltd.",
    "isp": "Alibaba (US) Technology Co., Ltd.",
    "network": "223.5.5.0/24"
  },
  "source": {
    "code": "MaxMind",
    "label": "MaxMind GeoLite2 City",
    "reason": "IPIP 数据已过期，中国 IPv4 改由 MaxMind 城市兜底",
    "conflict": false,
    "ipip_stale": true
  },
  "comparison": {
    "ipip": { "hit": true },
    "maxmind": { "hit": true },
    "asn": { "hit": true, "asn": 45102, "org": "Alibaba (US) Technology Co., Ltd.", "network": "223.5.5.0/24" },
    "selected": "MaxMind"
  }
}
```

`source.code` can be `IPIP`, `IPIP+CNPROV`, `MaxMind`, `SPECIAL`, or `NONE`.

CIDR lookups return `kind: "cidr"` with `cidr`, `network`, `first`, `last`, `usable_first`, `usable_last`, `broadcast`, `address_count`, `usable_count`, `ip_class`, and `samples` (first / middle / last).

### `POST /api/lookup-batch`

```http
POST /api/lookup-batch
Content-Type: application/json

{ "inputs": ["223.5.5.5", "8.8.8.8", "192.168.1.1", "223.5.5.0/24"] }
```

- `ips` is accepted as an alias for `inputs`; maximum 200 entries per request; supports IPs and CIDRs.
- An invalid entry does not fail the whole batch; that result contains `success: false` and `message`.
- Response: `{ success, total, ok, failed, results, generated_at }`.

### `GET /api/health`

Returns `status` (`ok` / `stale` / `degraded`), `warnings`, `optional_warnings`, and `databases` (build date, age in days, size, SHA-256, stale flag).

### Request Governance

- Only Host values `127.0.0.1`, `localhost`, or `[::1]` matching the active port are accepted; other Host values receive HTTP 403.
- Static files support `ETag` / `304`, `HEAD`, and gzip.
- The page enables CSP (`script-src 'self'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and related headers.
- Request body limit is 128 KB; batch limit is 200 entries; unknown API endpoints return JSON 404.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8097` | Listening port |
| `HOST` | `127.0.0.1` | Listening address |
| `IPIP_DB` | `data/ipip-cn.mmdb` | IPIP database path |
| `MAXMIND_DB` | `data/maxmind-city.mmdb` | MaxMind City database path |
| `ASN_DB` | `data/maxmind-asn.mmdb` | MaxMind ASN database path (optional) |
| `CN_PROV_BIN` | `data/cn-prov.bin` | Province lookup binary path |
| `CN_PROV_TXT` | `data/cn-prov.txt` | Province name table path |
| `STALE_DAYS` | `180` | Staleness threshold in days |

Replace database files and restart; the code does not depend on version numbers beyond the file paths:

- MaxMind GeoIP2-City / GeoLite2-City → overwrite `data/maxmind-city.mmdb`
- MaxMind GeoIP2-ASN / GeoLite2-ASN → overwrite `data/maxmind-asn.mmdb`
- New IPIP database → overwrite `data/ipip-cn.mmdb` (schema: `country.country`, `country.en_short_code`, `country.province`, `country.city`, `country.latitude`, `country.longitude`; if converted to standard MaxMind schema, update `normalizeIPIP()`)

The server automatically displays `GeoIP2` or `GeoLite2` names based on MMDB metadata.

## Security and Privacy

- Listens on `127.0.0.1` by default; there is no authentication, rate limiting, audit log, or reverse-proxy setup. Do not expose port 8097 directly to the public internet.
- Normal lookups never send the target IP to a third party. Only the "Query my IP" action or `/api/lookup` without `ip` contacts `api64.ipify.org` / `ipwho.is` to discover the machine's public IP.
- No external fonts, images, or analytics scripts; icons are inline SVG and scripts are served from same-origin `public/app.js`.
- Batch API is capped at 200 entries; static and API responses carry baseline security headers.

## Data and Licensing

- **Code**: released under the [MIT License](LICENSE).
- **GeoLite2**: use of GeoLite2 data is subject to MaxMind's CC BY-SA 4.0 license and attribution requirements; see [NOTICE.md](NOTICE.md) and <https://www.maxmind.com>. **This repository does not include GeoLite2 database files.**
- **IPIP-derived data**: rights belong to IPIP.net. This repository does not include or redistribute it; obtain your own licensed copy and place it at `data/ipip-cn.mmdb`.
- **cn_prov**: not included; verify the original source and license before using it.
- Database versions shown in the UI come from the files actually loaded on each machine.

## Project Layout

```text
ip-atlas-combined/
├─ server.js              # Node.js local server (API, static files, MMDB reader)
├─ public/
│  ├─ index.html          # Page structure and styles
│  └─ app.js              # Frontend lookup, batch, history, export logic
├─ data/
│  └─ README.md           # How to obtain and place data files (databases are not committed)
├─ docs/
│  └─ screenshot.png      # README screenshot
├─ start.bat              # Windows launcher
├─ package.json
├─ LICENSE
├─ NOTICE.md
├─ README.md              # Simplified Chinese README
└─ README.en.md           # English README
```

## Development Check

```bash
npm run check
```

Runs `node --check server.js` and `node --check public/app.js`; this is syntax checking only and does not require database files.

## Known Limitations

- IP geolocation reflects network registration / routing, not a device's physical location; mobile networks, proxies, VPNs, CDNs, and Anycast can cause large deviations.
- Free GeoLite2 city databases do not cover every address; Anycast addresses may resolve only to country level.
- This is a single-user local tool; there is no multi-user support, authentication, rate limiting, or public deployment setup.
- IPIP and `cn_prov` data are not bundled; bring your own licensed data for China city-level precision.

## License

[MIT](LICENSE) © 2026 luwei571