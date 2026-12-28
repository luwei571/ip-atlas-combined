# NOTICE

## GeoLite2

This project is designed to work with GeoLite2 data created by MaxMind,
available from <https://www.maxmind.com>. GeoLite2 is licensed under the
Creative Commons Attribution-ShareAlike 4.0 International License
(CC BY-SA 4.0): <https://creativecommons.org/licenses/by-sa/4.0/>.

This repository does **not** distribute GeoLite2 database files. If you place
`data/maxmind-city.mmdb` or `data/maxmind-asn.mmdb` locally, keep the MaxMind
attribution and CC BY-SA 4.0 notice with any redistributed data or derivative
databases.

## IPIP-derived data

`data/ipip-cn.mmdb` is an optional IPIP-derived city database. It is not
included in this repository. Rights in the underlying IPIP data belong to
IPIP.net; obtain your own licensed copy before using it and do not redistribute
it without confirming the applicable license.

The service treats IPIP records older than `STALE_DAYS` (default 180 days) as
stale and prefers MaxMind City; IPIP is only used as a last-resort fallback
when MaxMind has no record.

## cn_prov

`data/cn-prov.bin` and `data/cn-prov.txt` are optional province fallback files
and are not included in this repository. Verify the original source and
redistribution terms before using them.

## JavaScript dependency

`maxmind` (MIT License), version 5.1.1, with its transitive dependencies
`mmdb-lib` and `tiny-lru`. See `node_modules/` for their license files after
running `npm install`.