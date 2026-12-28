# 数据文件说明 / Data files

本仓库**不包含**任何 MMDB 或省级数据文件，避免再分发受授权约束的第三方数据。首次运行前请把数据文件放到本目录。

This repository does **not** include any MMDB or province data files, to avoid redistributing third-party datasets with separate licensing terms. Place the files below into this directory before running.

| 文件 / File | 是否必需 / Required | 说明 / Notes |
|---|---|---|
| `maxmind-city.mmdb` | 建议必需 / Recommended | MaxMind GeoLite2-City 或 GeoIP2-City。缺失时只能返回未命中。MaxMind GeoLite2-City or GeoIP2-City. Without it, lookups cannot resolve locations. |
| `maxmind-asn.mmdb` | 可选 / Optional | MaxMind GeoLite2-ASN 或 GeoIP2-ASN，用于显示 ASN、组织和网络段。Used for ASN, organization and announced network. |
| `ipip-cn.mmdb` | 可选 / Optional | IPIP 派生中国城市库，需自备合法授权。字段结构见主 README。Requires your own licensed copy; schema is documented in the main README. |
| `cn-prov.bin` + `cn-prov.txt` | 可选 / Optional | 中国 IPv4 省份兜底表；需自备数据来源和授权。China IPv4 province fallback table; bring your own licensed source. |

## 快速获取 GeoLite2（下载后自行确认 MaxMind 许可）

GeoLite2 is available from MaxMind (<https://www.maxmind.com>) under CC BY-SA 4.0. A commonly used community mirror is P3TERX/GeoLite.mmdb; this project is not affiliated with that mirror:

```bash
mkdir -p data
curl -L -o data/maxmind-city.mmdb https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-City.mmdb
curl -L -o data/maxmind-asn.mmdb  https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-ASN.mmdb
```

If the mirror is unreachable, download `GeoLite2-City.mmdb` and `GeoLite2-ASN.mmdb` from MaxMind with your own account and rename them as shown above.

## 启动效果 / Startup behavior

缺少可选库不会阻止服务启动：`/api/health` 会返回 `degraded` 或 `stale`，并在页面顶部提示。只放 `maxmind-city.mmdb` 也可以启动并完成查询，只是没有 IPIP 中国城市优先、ASN 和省级兜底。

Missing optional databases do not block startup: `/api/health` reports `degraded` or `stale`, and the UI shows a banner. With only `maxmind-city.mmdb` the service still starts and resolves locations via MaxMind.