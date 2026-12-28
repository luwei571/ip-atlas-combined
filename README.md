# IP Atlas · 本地 IP 归属地查询

**简体中文** | [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=nodejs&logoColor=white)](https://nodejs.org/)
[![Local only](https://img.shields.io/badge/network-127.0.0.1-blue)](http://127.0.0.1:8097/)

**在线演示（GitHub Pages）：<https://ip.sceau.de/>**

一个运行在 `127.0.0.1` 的本地 IP 查询工具：组合 IPIP 与 MaxMind 数据库，支持特殊地址分类、IPv4-mapped IPv6 归一化、ASN / 运营商 / 网络段、CIDR 网段、批量查询、双库对照、历史记录与健康检查。所有归属地查询都在本地完成，页面不加载外部字体、图片或分析脚本。

![IP Atlas 界面截图](docs/screenshot.png)

## 在线演示（GitHub Pages）

- 演示地址：<https://ip.sceau.de/>
- 演示站由 GitHub Pages 托管，通过 GitHub Actions（`.github/workflows/pages.yml`）发布 `public/` 目录。
- 纯前端演示模式：仅当页面不在 `127.0.0.1` / `localhost` 时，`public/demo-shim.js` 会接管 `/api/*`，由浏览器直接调用公共 API `https://ipwho.is` 完成查询；不使用本地 IPIP / MaxMind 数据库，结果可能与本地版不同。
- 隐私提示：查询的 IP 地址会发送到 `ipwho.is`；内网、回环、文档示例等特殊地址仍由浏览器本地识别，不会发出请求。
- 本地运行仍使用 Node 服务与本地数据库，不受演示适配影响。

### 演示站自动化

| 工作流 | 文件 | 触发方式 | 内容 |
|---|---|---|---|
| Deploy GitHub Pages demo | `.github/workflows/pages.yml` | push `main` / 手动 | 语法检查并部署 `public/` 到 GitHub Pages |
| Smoke test demo | `.github/workflows/smoke.yml` | GitHub Pages 部署完成后 / 手动 | Playwright 访问 `https://ip.sceau.de/`，验证 `223.5.5.5`、`127.0.0.1`、CIDR、批量查询与控制台无报错，上传截图 artifact；失败时自动创建/更新 Issue |
| Upstream API check | `.github/workflows/upstream-check.yml` | 每天 01:00 UTC（北京时间 09:00）/ 手动 | 校验 `ipwho.is` 的 IPv4 / IPv6 返回结构、CORS 头与关键字段；失败时自动创建/更新 Issue |

本地也可以运行检查脚本（冒烟测试需要先安装 Playwright：`npm install --no-save --package-lock=false playwright@1.66.1 && npx playwright install chromium`）：

```bash
npm run check
npm run check:upstream
npm run smoke
```

## 功能

- **本地组合查询**：中国 IPv4 优先 IPIP，海外 IPv4 与 IPv6 使用 MaxMind；数据过期或缺城市时自动回退。
- **数据版本可见**：读取 MMDB 构建日期、年龄、文件大小与 SHA-256，超过阈值标记为过期。
- **特殊地址分类**：内网、回环、链路本地、CGNAT、组播、文档示例、保留段等不会误报为“内网地址”或“未知”。
- **IPv4-mapped IPv6**：`::ffff:223.5.5.5` 自动按 `223.5.5.5` 查询并提示原输入。
- **ASN 信息**：可选的 GeoLite2-ASN 提供 `ASxxxx`、组织名与宣告网段。
- **CIDR 查询**：支持 IPv4 / IPv6 网段，展示网络地址、可用范围、地址总数与首/中/尾样本。
- **批量查询与导出**：多行或逗号分隔输入，最多 200 条，支持导出 CSV / JSON。
- **双库对照**：并排显示 IPIP、MaxMind、ASN 的命中情况与最终采用来源。
- **历史记录**：本地保存最近 30 条，支持置顶、删除、复制。
- **并发保护**：快速连续查询会取消旧请求，避免旧结果覆盖新结果；本机 IP 结果缓存 60 秒。
- **健康检查与降级**：任一库缺失或过期不会伪造数据，`/api/health` 明确返回 `ok` / `stale` / `degraded`。
- **HTTP 基础治理**：`HEAD`、gzip、ETag / 304、Host 白名单、CSP、`X-Frame-Options: DENY` 等。

## 快速开始

要求 Node.js 18+。

```bash
git clone https://github.com/luwei571/ip-atlas-combined.git
cd ip-atlas-combined
npm install
```

把数据文件放入 `data/` 目录（**仓库不包含数据库文件**，原因见下方“数据与许可”）：

```bash
mkdir -p data
curl -L -o data/maxmind-city.mmdb https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-City.mmdb
curl -L -o data/maxmind-asn.mmdb  https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-ASN.mmdb
```

> 上面的 P3TERX/GeoLite.mmdb 是社区镜像，与本项目无关；也可以从 MaxMind 官方用自己的账号下载并重命名。只放 `maxmind-city.mmdb` 也能启动，但不会有 IPIP 中国城市优先、ASN 和省级兜底。

启动：

```bash
npm start
```

Windows 也可以双击 `start.bat`。打开 <http://127.0.0.1:8097/>。服务默认只监听 `127.0.0.1`。

```text
http://127.0.0.1:8097/?ip=223.5.5.5
http://127.0.0.1:8097/?ip=223.5.5.0%2F24
```

## 数据文件

| 文件 | 是否必需 | 说明 |
|---|---|---|
| `data/maxmind-city.mmdb` | 建议必需 | MaxMind GeoLite2-City 或 GeoIP2-City，全球 IPv4 / IPv6 城市 |
| `data/maxmind-asn.mmdb` | 可选 | MaxMind GeoLite2-ASN 或 GeoIP2-ASN，ASN、组织与网络段 |
| `data/ipip-cn.mmdb` | 可选 | IPIP 派生中国城市库，需自备合法授权；字段结构见“替换数据” |
| `data/cn-prov.bin` + `data/cn-prov.txt` | 可选 | 中国 IPv4 省级兜底表，需自备合法来源与授权 |

没有 `ipip-cn.mmdb` 或 `cn-prov` 时服务仍可运行，查询结果来自 MaxMind，`/api/health` 会显示 `degraded` 并在页面顶部提示。更多说明见 [data/README.md](data/README.md)。

## 查询规则

运行时逐条判断，不做两个数据库的物理合并：

1. **IPv4 + IPIP 判断为中国 + IPIP 有城市 + IPIP 未过期**：采用 IPIP 整条记录。
2. **否则 MaxMind 有城市**：采用 MaxMind 整条记录（含中国 IPv4 的 IPIP 无城市 / 过期回退，以及全部 IPv6）。
3. **否则 MaxMind 有国家**：采用 MaxMind 国家级结果。
4. **否则 IPIP 判断为中国 + 有省**：采用 IPIP 省级结果；IPIP 无省时用 `cn_prov` 补省份，城市与坐标留空。
5. **否则 IPIP 有国家**：仅在 MaxMind 未命中时采用 IPIP 国家级结果。
6. 都没有命中则返回“未命中”。

约束与细节：

- **过期策略**：MMDB 构建日期超过 `STALE_DAYS`（默认 180 天）视为过期。IPIP 过期后公网查询整体优先 MaxMind，不再采用旧 IPIP 记录；只有 MaxMind 完全未命中时才保留 IPIP 兜底，并明确标注原因。
- 不把 A 库的城市名与 B 库的坐标拼接；采用哪个库的城市，就采用该库的城市、坐标和时区。
- 两个库国家冲突时保留当前选择顺序中的首选源，并在 `source.conflict` 标记。
- IPIP 预览库是 **IPv4-only**，IPv6 直接跳过 IPIP。
- `accuracy_radius` 只在最终采用 MaxMind 且城市存在时返回，表示城市级估算半径。
- 特殊地址不参与公网库查询，`source.code` 为 `SPECIAL`，`is_public` 为 `false`。

## API

### `GET /api/lookup`

```text
GET /api/lookup?ip=223.5.5.5
GET /api/lookup?ip=2400:3200::1
GET /api/lookup?ip=223.5.5.0/24
GET /api/lookup
GET /api/lookup?refresh=1
```

- 不传 `ip`：获取本机公网 IP（`api64.ipify.org`，失败回退 `ipwho.is`），结果缓存 60 秒；`refresh=1` 强制刷新。
- 归属地解析始终由本地库完成，不会把目标 IP 发给第三方归属地接口。
- 支持 `IP`、`IP:port`、`[IPv6]:port`、`IPv4-mapped IPv6` 与 CIDR。
- 非法输入返回 HTTP 400 和中文错误说明。

单 IP 响应节选：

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

`source.code` 可能为：`IPIP`、`IPIP+CNPROV`、`MaxMind`、`SPECIAL`、`NONE`。

CIDR 查询返回 `kind: "cidr"`，包含 `cidr`、`network`、`first`、`last`、`usable_first`、`usable_last`、`broadcast`、`address_count`、`usable_count`、`ip_class` 与 `samples`（首 / 中 / 尾样本）。

### `POST /api/lookup-batch`

```http
POST /api/lookup-batch
Content-Type: application/json

{ "inputs": ["223.5.5.5", "8.8.8.8", "192.168.1.1", "223.5.5.0/24"] }
```

- 字段名兼容 `ips`；一次最多 200 条；支持 IP 与 CIDR。
- 单条非法输入不会导致整批失败，会在对应结果中返回 `success: false` 和 `message`。
- 返回 `{ success, total, ok, failed, results, generated_at }`。

### `GET /api/health`

返回 `status`（`ok` / `stale` / `degraded`）、`warnings`、`optional_warnings` 与 `databases`（构建日期、年龄天数、大小、SHA-256、是否过期）。

### 请求治理

- 只接受 Host 为 `127.0.0.1`、`localhost`、`[::1]` 且端口匹配当前端口的请求，其他 Host 返回 403。
- 静态文件支持 `ETag` / `304`、`HEAD` 与 gzip。
- 页面启用 CSP（`script-src 'self'`）、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer` 等安全头。
- 请求体上限 128 KB；批量上限 200 条；未知 API 返回 JSON 404。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8097` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `IPIP_DB` | `data/ipip-cn.mmdb` | IPIP 库路径 |
| `MAXMIND_DB` | `data/maxmind-city.mmdb` | MaxMind City 库路径 |
| `ASN_DB` | `data/maxmind-asn.mmdb` | MaxMind ASN 库路径（可选） |
| `CN_PROV_BIN` | `data/cn-prov.bin` | 省库二进制路径 |
| `CN_PROV_TXT` | `data/cn-prov.txt` | 省库名称表路径 |
| `STALE_DAYS` | `180` | 数据过期阈值（天） |

替换数据后重启即可，代码不依赖具体文件名以外的版本号：

- MaxMind GeoIP2-City / GeoLite2-City → 覆盖 `data/maxmind-city.mmdb`
- MaxMind GeoIP2-ASN / GeoLite2-ASN → 覆盖 `data/maxmind-asn.mmdb`
- 新版 IPIP 库 → 覆盖 `data/ipip-cn.mmdb`（需保持字段：`country.country`、`country.en_short_code`、`country.province`、`country.city`、`country.latitude`、`country.longitude`；若改为标准 MaxMind schema，需要同步调整 `normalizeIPIP()`）

服务端会根据 MMDB 元数据自动显示 `GeoIP2` 或 `GeoLite2` 名称。

## 安全与隐私

- 默认只监听 `127.0.0.1`，没有登录、限流、审计和反向代理配置；不要直接把 8097 暴露到公网。
- 普通查询不会向第三方发送 IP；只有点击“查询本机 IP”或无 `ip` 参数调用 `/api/lookup` 时，才会访问 `api64.ipify.org` / `ipwho.is` 获取本机公网 IP。
- 前端无外部字体、图片、统计脚本；图标为内联 SVG，脚本为同源 `public/app.js`。
- 批量接口有 200 条上限，静态与 API 响应带基础安全头。

## 数据与许可

- **代码**：本项目代码以 [MIT License](LICENSE) 发布。
- **GeoLite2**：使用 GeoLite2 数据时需遵守 MaxMind 的 CC BY-SA 4.0 许可并保留归属声明，详见 [NOTICE.md](NOTICE.md) 与 <https://www.maxmind.com>。**本仓库不附带 GeoLite2 数据文件**。
- **IPIP 派生库**：权利归 IPIP.net；本仓库不附带，也不授权再分发。请自行确认授权后放置于 `data/ipip-cn.mmdb`。
- **cn_prov**：本仓库不附带。请自行确认来源与授权。
- 页面上显示的数据库版本来自本机实际加载的文件，不同用户环境可能不同。

## 目录结构

```text
ip-atlas-combined/
├─ server.js              # Node.js 本地服务（API、静态资源、MMDB 读取）
├─ public/
│  ├─ index.html          # 页面结构与样式
│  └─ app.js              # 前端查询、批量、历史记录、导出逻辑
├─ data/
│  └─ README.md           # 数据文件获取与放置说明（数据库文件不提交）
├─ docs/
│  └─ screenshot.png      # README 截图
├─ start.bat              # Windows 启动脚本
├─ package.json
├─ LICENSE
├─ NOTICE.md
├─ README.md              # 简体中文说明
└─ README.en.md           # English README
```

## 开发检查

```bash
npm run check
```

该命令执行 `node --check server.js` 与 `node --check public/app.js`，只做语法检查，不依赖数据库文件。

## 已知限制

- IP 归属地是网络登记 / 路由归属，不是设备真实位置；移动网络、代理、VPN、CDN、Anycast 都可能产生偏差。
- 免费 GeoLite2 城市库不保证覆盖所有地址；Anycast 地址可能只能到国家。
- 本地工具定位为单机使用，不包含多用户、权限、限流与公网部署能力。
- 本项目不附带 IPIP 与 `cn_prov` 数据；需要中国城市精度时请自行准备合法数据源。

## License

[MIT](LICENSE) © 2026 luwei571