"use strict";

const http = require("http");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const net = require("net");
const zlib = require("zlib");
const crypto = require("crypto");
const maxmind = require("maxmind");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8097);
const ROOT = __dirname;
const DATA = path.join(ROOT, "data");
const PUBLIC = path.join(ROOT, "public");

const IPIP_DB = process.env.IPIP_DB || path.join(DATA, "ipip-cn.mmdb");
const MAXMIND_DB = process.env.MAXMIND_DB || path.join(DATA, "maxmind-city.mmdb");
const ASN_DB = process.env.ASN_DB || path.join(DATA, "maxmind-asn.mmdb");
const CN_PROV_BIN = process.env.CN_PROV_BIN || path.join(DATA, "cn-prov.bin");
const CN_PROV_TXT = process.env.CN_PROV_TXT || path.join(DATA, "cn-prov.txt");

const STALE_DAYS = Math.max(1, Number(process.env.STALE_DAYS || 180));
const SELF_IP_TTL_MS = 60 * 1000;
const BATCH_LIMIT = 200;
const BATCH_BODY_LIMIT = 128 * 1024;

const readers = { ipip: null, maxmind: null, asn: null };
let cnProv = null;
let selfIPCache = { value: "", expires: 0, fetchedAt: 0 };

const dbState = {
  ipip: { name: "IPIP 中国城市库", coverage: "中国 IPv4 城市 / 海外国家", required: true, ready: false, error: "尚未加载", build: "", age_days: null, stale: false, size: 0, sha256: "" },
  maxmind: { name: "MaxMind City", coverage: "全球 IPv4/IPv6 城市", required: true, ready: false, error: "尚未加载", build: "", age_days: null, stale: false, size: 0, sha256: "" },
  asn: { name: "MaxMind ASN", coverage: "全球 IPv4/IPv6 自治系统", required: false, ready: false, error: "尚未加载", build: "", age_days: null, stale: false, size: 0, sha256: "" },
  cnprov: { name: "cn_prov 省级兜底库", coverage: "中国 IPv4 省份", required: true, ready: false, error: "尚未加载", build: "", age_days: null, stale: false, size: 0, sha256: "" }
};

const DB_DEFS = {
  ipip: { key: "ipip", path: IPIP_DB, name: "IPIP 中国城市库", coverage: "中国 IPv4 城市 / 海外国家", required: true },
  maxmind: { key: "maxmind", path: MAXMIND_DB, name: "MaxMind City", coverage: "全球 IPv4/IPv6 城市", required: true },
  asn: { key: "asn", path: ASN_DB, name: "MaxMind ASN", coverage: "全球 IPv4/IPv6 自治系统", required: false }
};

const COMMON_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

const staticCache = new Map();

/* ===== 文件与数据库元数据 ===== */

function fileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function dbDate(reader) {
  if (!reader || !reader.metadata || !reader.metadata.buildEpoch) return "";
  const date = reader.metadata.buildEpoch instanceof Date
    ? reader.metadata.buildEpoch
    : new Date(reader.metadata.buildEpoch);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

function ageInDays(build) {
  const time = Date.parse(`${build}T00:00:00Z`);
  if (!Number.isFinite(time)) return null;
  return Math.max(0, Math.floor((Date.now() - time) / 86400000));
}

function maxmindDisplayName(reader) {
  const type = reader && reader.metadata ? String(reader.metadata.databaseType || "") : "";
  if (/GeoIP2/i.test(type)) return "MaxMind GeoIP2 City";
  if (/GeoLite2/i.test(type)) return "MaxMind GeoLite2 City";
  return "MaxMind City";
}

function asnDisplayName(reader) {
  const type = reader && reader.metadata ? String(reader.metadata.databaseType || "") : "";
  if (/GeoIP2/i.test(type)) return "MaxMind GeoIP2 ASN";
  if (/GeoLite2/i.test(type)) return "MaxMind GeoLite2 ASN";
  return "MaxMind ASN";
}

async function loadMmdb(key) {
  const def = DB_DEFS[key];
  const info = {
    name: def.name,
    coverage: def.coverage,
    required: def.required,
    ready: false,
    error: null,
    build: "",
    age_days: null,
    stale: false,
    size: 0,
    sha256: ""
  };
  if (!fs.existsSync(def.path)) {
    info.error = "数据文件不存在";
    return info;
  }
  try {
    const stat = await fsp.stat(def.path);
    info.size = stat.size;
    info.sha256 = await fileSha256(def.path);
    const reader = await maxmind.open(def.path);
    readers[key] = reader;
    info.ready = true;
    info.build = dbDate(reader);
    if (key === "ipip") info.name = "IPIP 中国城市库";
    if (key === "maxmind") info.name = maxmindDisplayName(reader);
    if (key === "asn") info.name = asnDisplayName(reader);
    if (info.build) {
      info.age_days = ageInDays(info.build);
      info.stale = info.age_days !== null && info.age_days > STALE_DAYS;
    } else {
      info.stale = true;
      info.error = "无法读取数据库构建日期";
    }
  } catch (error) {
    readers[key] = null;
    info.error = error && error.message ? error.message : String(error);
  }
  return info;
}

async function loadCNProvince() {
  const info = { name: "cn_prov 省级兜底库", coverage: "中国 IPv4 省份", required: true, ready: false, error: null, build: "", age_days: null, stale: false, size: 0, sha256: "" };
  if (!fs.existsSync(CN_PROV_BIN) || !fs.existsSync(CN_PROV_TXT)) {
    info.error = "数据文件不存在";
    return info;
  }
  try {
    const [stat, buffer, text] = await Promise.all([
      fsp.stat(CN_PROV_BIN),
      fsp.readFile(CN_PROV_BIN),
      fsp.readFile(CN_PROV_TXT, "utf8")
    ]);
    const names = text.split(/\r?\n/).filter(Boolean);
    const count = Math.floor(buffer.length / 9);
    if (!count || !names.length) throw new Error("省级数据为空或格式无效");
    cnProv = { buffer, names, count };
    info.ready = true;
    info.size = stat.size;
    info.sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
    info.build = stat.mtime.toISOString().slice(0, 10);
    info.age_days = ageInDays(info.build);
    info.stale = info.age_days !== null && info.age_days > STALE_DAYS;
  } catch (error) {
    cnProv = null;
    info.error = error && error.message ? error.message : String(error);
  }
  return info;
}

async function loadAllDatabases() {
  const [ipip, maxmind, asn, cnprov] = await Promise.all([
    loadMmdb("ipip"),
    loadMmdb("maxmind"),
    loadMmdb("asn"),
    loadCNProvince()
  ]);
  Object.assign(dbState, { ipip, maxmind, asn, cnprov });
}

function databaseInfo() {
  const out = {};
  for (const key of Object.keys(dbState)) {
    const item = dbState[key];
    out[key] = {
      name: item.name,
      build: item.build || "",
      coverage: item.coverage,
      ready: Boolean(item.ready),
      required: item.required !== false,
      error: item.error || null,
      size: item.size || 0,
      sha256: item.sha256 || "",
      age_days: item.age_days,
      stale: Boolean(item.stale)
    };
  }
  return out;
}

function healthPayload() {
  const databases = databaseInfo();
  const requiredKeys = ["ipip", "maxmind", "cnprov"];
  const requiredMissing = requiredKeys.filter(key => !databases[key].ready);
  const staleKeys = ["ipip", "maxmind"].filter(key => databases[key].ready && databases[key].stale);
  const warnings = [];
  for (const key of requiredMissing) {
    warnings.push(`${databases[key].name} 未加载：${databases[key].error || "文件不可用"}`);
  }
  if (databases.ipip.ready && databases.ipip.stale) {
    warnings.push(`IPIP 数据构建于 ${databases.ipip.build || "未知日期"}，已超过 ${STALE_DAYS} 天；公网查询将改用 MaxMind 兜底，不再采用旧 IPIP 记录。`);
  }
  if (databases.maxmind.ready && databases.maxmind.stale) {
    warnings.push(`MaxMind City 数据构建于 ${databases.maxmind.build || "未知日期"}，已超过 ${STALE_DAYS} 天，建议更新。`);
  }
  const optionalWarnings = databases.asn.ready
    ? []
    : ["ASN 库未配置：ASN 字段会留空，不影响基础归属地查询。"];
  const status = requiredMissing.length ? "degraded" : (staleKeys.length ? "stale" : "ok");
  return {
    success: true,
    status,
    stale: staleKeys.length > 0,
    time: new Date().toISOString(),
    stale_days: STALE_DAYS,
    warnings,
    optional_warnings: optionalWarnings,
    self_ip_cache_seconds: Math.round(SELF_IP_TTL_MS / 1000),
    databases
  };
}

/* ===== IP 解析、CIDR 与特殊地址分类 ===== */

function ipv4ToBigInt(ip) {
  const parts = String(ip).split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const number = Number(part);
    if (number < 0 || number > 255) return null;
    value = (value << 8n) + BigInt(number);
  }
  return value;
}

function bigIntToIPv4(value) {
  return [24n, 16n, 8n, 0n].map(shift => String((value >> shift) & 255n)).join(".");
}

function parseIPv6ToBigInt(input) {
  let text = String(input).toLowerCase();
  if (!text.includes(":")) return null;
  if (text.includes(".")) {
    const lastColon = text.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = ipv4ToBigInt(text.slice(lastColon + 1));
    if (v4 === null) return null;
    text = `${text.slice(0, lastColon + 1)}${((v4 >> 16n) & 0xffffn).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const parts = text.split("::");
  if (parts.length > 2) return null;
  let groups;
  if (parts.length === 1) {
    groups = parts[0].split(":");
    if (groups.length !== 8) return null;
  } else {
    const left = parts[0] ? parts[0].split(":") : [];
    const right = parts[1] ? parts[1].split(":") : [];
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill("0"), ...right];
  }
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) + BigInt(parseInt(group, 16));
  }
  return value;
}

function bigIntToIPv6(value) {
  const groups = [];
  for (let i = 7; i >= 0; i--) {
    groups.push(Number((value >> BigInt(i * 16)) & 0xffffn));
  }
  let bestStart = -1;
  let bestLength = 0;
  let currentStart = -1;
  let currentLength = 0;
  groups.forEach((group, index) => {
    if (group === 0) {
      if (currentStart === -1) currentStart = index;
      currentLength += 1;
      if (currentLength > bestLength) {
        bestStart = currentStart;
        bestLength = currentLength;
      }
    } else {
      currentStart = -1;
      currentLength = 0;
    }
  });
  const hex = groups.map(group => group.toString(16));
  if (bestLength >= 2) {
    const left = hex.slice(0, bestStart).join(":");
    const right = hex.slice(bestStart + bestLength).join(":");
    return `${left}::${right}`;
  }
  return hex.join(":");
}

function formatAddressValue(version, value) {
  return version === 4 ? bigIntToIPv4(value) : bigIntToIPv6(value);
}

function parseAddress(raw) {
  let input = String(raw ?? "").trim();
  if (!input) return null;
  const original = input;

  if (input.startsWith("[")) {
    const close = input.indexOf("]");
    if (close === -1) return null;
    const rest = input.slice(close + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    input = input.slice(1, close);
  } else {
    const v4WithPort = input.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
    if (v4WithPort) input = v4WithPort[1];
  }

  let zone = "";
  const percent = input.indexOf("%");
  if (percent !== -1) {
    zone = input.slice(percent + 1);
    input = input.slice(0, percent);
    if (!zone || input.includes("%")) return null;
  }

  const version = net.isIP(input);
  if (version === 4) {
    if (zone) return null;
    const value = ipv4ToBigInt(input);
    if (value === null) return null;
    const ip = bigIntToIPv4(value);
    return { input: original, ip, queryIp: ip, version: 4, value, zone: "", mappedFrom: "" };
  }
  if (version === 6) {
    const value = parseIPv6ToBigInt(input);
    if (value === null) return null;
    if ((value >> 32n) === 0xffffn) {
      const v4 = value & 0xffffffffn;
      const ip = bigIntToIPv4(v4);
      return { input: original, ip, queryIp: ip, version: 4, value: v4, zone: "", mappedFrom: input };
    }
    const canonical = bigIntToIPv6(value);
    return {
      input: original,
      ip: zone ? `${canonical}%${zone}` : canonical,
      queryIp: canonical,
      version: 6,
      value,
      zone,
      mappedFrom: ""
    };
  }
  return null;
}

function parseCIDR(raw) {
  const text = String(raw ?? "").trim();
  const slash = text.indexOf("/");
  if (slash <= 0 || text.indexOf("/", slash + 1) !== -1) return null;
  const prefixText = text.slice(slash + 1).trim();
  if (!/^\d{1,3}$/.test(prefixText)) return null;
  const parsed = parseAddress(text.slice(0, slash).trim());
  if (!parsed || parsed.mappedFrom) return null;
  const bits = parsed.version === 4 ? 32 : 128;
  const prefix = Number(prefixText);
  if (prefix < 0 || prefix > bits) return null;
  const hostBits = BigInt(bits - prefix);
  const mask = prefix === 0 ? 0n : (((1n << BigInt(prefix)) - 1n) << hostBits);
  const network = parsed.value & mask;
  const last = network | ((1n << hostBits) - 1n);
  return { ...parsed, prefix, bits, network, last, hostBits };
}

function inIPv4Range(value, start, end) {
  const startValue = ipv4ToBigInt(start);
  const endValue = ipv4ToBigInt(end);
  return startValue !== null && endValue !== null && value >= startValue && value <= endValue;
}

function inIPv6Prefix(value, start, prefix) {
  const startValue = parseIPv6ToBigInt(start);
  if (startValue === null) return false;
  const hostBits = BigInt(128 - prefix);
  const mask = prefix === 0 ? 0n : (((1n << BigInt(prefix)) - 1n) << hostBits);
  const endValue = startValue | ((1n << hostBits) - 1n);
  return value >= startValue && value <= endValue;
}

const IPV4_SPECIAL = [
  { start: "255.255.255.255", end: "255.255.255.255", code: "broadcast", label: "广播地址", description: "全网广播地址（255.255.255.255/32）" },
  { start: "240.0.0.0", end: "255.255.255.254", code: "reserved", label: "保留地址", description: "IANA 保留地址段（240.0.0.0/4）" },
  { start: "224.0.0.0", end: "239.255.255.255", code: "multicast", label: "组播地址", description: "IPv4 组播地址（224.0.0.0/4）" },
  { start: "203.0.113.0", end: "203.0.113.255", code: "documentation", label: "文档示例地址", description: "RFC 5737 文档示例段（203.0.113.0/24），不对应真实主机" },
  { start: "198.51.100.0", end: "198.51.100.255", code: "documentation", label: "文档示例地址", description: "RFC 5737 文档示例段（198.51.100.0/24），不对应真实主机" },
  { start: "192.0.2.0", end: "192.0.2.255", code: "documentation", label: "文档示例地址", description: "RFC 5737 文档示例段（192.0.2.0/24），不对应真实主机" },
  { start: "198.18.0.0", end: "198.19.255.255", code: "benchmarking", label: "基准测试地址", description: "RFC 2544 网络基准测试段（198.18.0.0/15）" },
  { start: "192.168.0.0", end: "192.168.255.255", code: "private", label: "私有内网地址", description: "RFC 1918 私有地址（192.168.0.0/16），仅在局域网内使用" },
  { start: "192.88.99.0", end: "192.88.99.255", code: "reserved", label: "6to4 中继保留地址", description: "RFC 7526 6to4 中继保留段（192.88.99.0/24）" },
  { start: "192.0.0.0", end: "192.0.0.255", code: "reserved", label: "IETF 协议地址", description: "IETF 协议分配保留段（192.0.0.0/24）" },
  { start: "172.16.0.0", end: "172.31.255.255", code: "private", label: "私有内网地址", description: "RFC 1918 私有地址（172.16.0.0/12），仅在局域网内使用" },
  { start: "169.254.0.0", end: "169.254.255.255", code: "link_local", label: "链路本地地址", description: "链路本地自动配置地址（169.254.0.0/16），通常不跨路由" },
  { start: "127.0.0.0", end: "127.255.255.255", code: "loopback", label: "回环地址", description: "本机回环地址（127.0.0.0/8），不会离开当前设备" },
  { start: "100.64.0.0", end: "100.127.255.255", code: "cgnat", label: "运营商级 NAT 地址", description: "RFC 6598 共享地址（100.64.0.0/10），通常用于运营商内网" },
  { start: "10.0.0.0", end: "10.255.255.255", code: "private", label: "私有内网地址", description: "RFC 1918 私有地址（10.0.0.0/8），仅在局域网内使用" },
  { start: "0.0.0.0", end: "0.255.255.255", code: "reserved", label: "本网络地址", description: "“本网络”保留地址段（0.0.0.0/8），不能作为公网目标地址" }
];

function classifyIP(parsed) {
  if (parsed.version === 4) {
    for (const range of IPV4_SPECIAL) {
      if (inIPv4Range(parsed.value, range.start, range.end)) {
        return { code: range.code, label: range.label, description: range.description, is_public: false };
      }
    }
    return { code: "public", label: "公网地址", description: "可路由的公网地址", is_public: true };
  }
  const value = parsed.value;
  if (value === 0n) return { code: "unspecified", label: "未指定地址", description: "IPv6 未指定地址（::/128）", is_public: false };
  if (value === 1n) return { code: "loopback", label: "回环地址", description: "IPv6 回环地址（::1/128），不会离开当前设备", is_public: false };
  if (inIPv6Prefix(value, "64:ff9b::", 96)) return { code: "nat64", label: "NAT64 地址", description: "NAT64 转换前缀（64:ff9b::/96）", is_public: false };
  if (inIPv6Prefix(value, "100::", 64)) return { code: "discard", label: "丢弃前缀地址", description: "RFC 6666 丢弃前缀（100::/64）", is_public: false };
  if (inIPv6Prefix(value, "2001:db8::", 32)) return { code: "documentation", label: "文档示例地址", description: "RFC 3849 文档示例段（2001:db8::/32），不对应真实主机", is_public: false };
  if (inIPv6Prefix(value, "3fff::", 20)) return { code: "documentation", label: "文档示例地址", description: "RFC 9637 文档示例段（3fff::/20），不对应真实主机", is_public: false };
  if (inIPv6Prefix(value, "2001:2::", 48)) return { code: "benchmarking", label: "基准测试地址", description: "RFC 5180 网络基准测试段（2001:2::/48）", is_public: false };
  if (inIPv6Prefix(value, "2001:20::", 28)) return { code: "reserved", label: "ORCHIDv2 地址", description: "RFC 7343 ORCHIDv2 标识符（2001:20::/28）", is_public: false };
  if (inIPv6Prefix(value, "fc00::", 7)) return { code: "unique_local", label: "唯一本地地址", description: "RFC 4193 唯一本地地址（fc00::/7），仅用于内部网络", is_public: false };
  if (inIPv6Prefix(value, "fe80::", 10)) return { code: "link_local", label: "链路本地地址", description: "IPv6 链路本地地址（fe80::/10），通常不跨路由", is_public: false };
  if (inIPv6Prefix(value, "ff00::", 8)) return { code: "multicast", label: "组播地址", description: "IPv6 组播地址（ff00::/8）", is_public: false };
  return { code: "public", label: "公网地址", description: "可路由的公网地址", is_public: true };
}

/* ===== 数据库记录标准化 ===== */

function numberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function maxMindName(object) {
  if (!object || !object.names) return "";
  return object.names["zh-CN"] || object.names.zh || object.names.en || "";
}

function normalizeIPIP(raw) {
  if (!raw || !raw.country) return null;
  const country = raw.country;
  return {
    country: country.country || "",
    countryCode: country.en_short_code || "",
    continent: "",
    province: country.province || "",
    city: country.city || "",
    postal: "",
    latitude: numberOrNull(country.latitude),
    longitude: numberOrNull(country.longitude),
    accuracyRadius: null,
    timezone: "",
    isp: country.operator || "",
    asn: "",
    network: ""
  };
}

function normalizeMaxMind(raw) {
  if (!raw) return null;
  const country = raw.country || {};
  const subdivision = (raw.subdivisions && raw.subdivisions[0]) || {};
  const city = raw.city || {};
  const location = raw.location || {};
  return {
    country: maxMindName(country),
    countryCode: country.iso_code || "",
    continent: maxMindName(raw.continent),
    province: maxMindName(subdivision),
    city: maxMindName(city),
    postal: (raw.postal && raw.postal.code) || "",
    latitude: numberOrNull(location.latitude),
    longitude: numberOrNull(location.longitude),
    accuracyRadius: numberOrNull(location.accuracy_radius),
    timezone: location.time_zone || "",
    isp: "",
    asn: "",
    network: ""
  };
}

function networkFromParsed(parsed, prefix) {
  const bits = parsed.version === 4 ? 32 : 128;
  if (prefix < 0 || prefix > bits) return "";
  const hostBits = BigInt(bits - prefix);
  const mask = prefix === 0 ? 0n : (((1n << BigInt(prefix)) - 1n) << hostBits);
  return `${formatAddressValue(parsed.version, parsed.value & mask)}/${prefix}`;
}

function normalizeASN(raw, parsed, prefix) {
  if (!raw) return null;
  const asn = raw.autonomous_system_number;
  const org = raw.autonomous_system_organization || "";
  let network = typeof raw.network === "string" ? raw.network : "";
  if (!network && Number.isInteger(prefix)) network = networkFromParsed(parsed, prefix);
  return {
    asn: asn === undefined || asn === null ? "" : asn,
    org,
    network
  };
}

function provinceForIPv4(ip) {
  if (!cnProv || !cnProv.count) return "";
  const value = ipv4ToBigInt(ip);
  if (value === null) return "";
  let low = 0;
  let high = cnProv.count - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const offset = mid * 9;
    const start = cnProv.buffer.readUInt32BE(offset);
    const end = cnProv.buffer.readUInt32BE(offset + 4);
    const target = Number(value);
    if (target < start) high = mid - 1;
    else if (target > end) low = mid + 1;
    else {
      const id = cnProv.buffer.readUInt8(offset + 8);
      return cnProv.names[id] || "";
    }
  }
  return "";
}

function chooseRecord(ipip, maxmind, province, version, ipipStale) {
  const ipipCN = Boolean(ipip && (ipip.countryCode === "CN" || ipip.country === "中国"));
  const maxMindCN = Boolean(maxmind && maxmind.countryCode === "CN");
  let selected = null;
  let source = "NONE";
  let reason = "";

  if (ipipCN && ipip.city && !ipipStale) {
    selected = { ...ipip };
    source = "IPIP";
    reason = "中国 IPv4：IPIP 城市命中";
  } else if (maxmind && maxmind.city) {
    selected = { ...maxmind };
    source = "MaxMind";
    if (maxmind.countryCode === "CN") {
      if (version === 6) reason = "中国 IPv6：MaxMind 城市命中";
      else if (ipipCN && ipipStale) reason = "IPIP 数据已过期，中国 IPv4 改由 MaxMind 城市兜底";
      else reason = "IPIP 无城市，回退 MaxMind 城市";
    } else {
      reason = "海外 IP：MaxMind 城市命中";
    }
  } else if (maxmind && (maxmind.country || maxmind.countryCode)) {
    selected = { ...maxmind };
    selected.city = "";
    selected.province = maxmind.province || "";
    selected.latitude = null;
    selected.longitude = null;
    selected.accuracyRadius = null;
    source = "MaxMind";
    reason = ipipStale && ipip ? "仅到国家：MaxMind 国家级（IPIP 已过期，不再采用旧库）" : "仅到国家：MaxMind 国家级";
  } else if (ipipCN && (ipip.city || ipip.province || province)) {
    selected = { ...ipip };
    selected.province = ipip.province || province || "";
    selected.city = ipip.city || "";
    if (!selected.city) {
      selected.latitude = null;
      selected.longitude = null;
    }
    selected.accuracyRadius = null;
    if (ipip.city || ipip.province) {
      source = "IPIP";
      reason = ipipStale ? "IPIP 数据已过期且 MaxMind 未命中，保留 IPIP 省级/城市兜底" : "中国 IPv4：IPIP 省级命中";
    } else {
      source = "IPIP+CNPROV";
      reason = "IPIP 无省市，cn_prov 省级兜底";
    }
  } else if (ipip && (ipip.country || ipip.countryCode)) {
    selected = { ...ipip };
    selected.city = "";
    selected.province = ipip.province || "";
    selected.latitude = null;
    selected.longitude = null;
    selected.accuracyRadius = null;
    source = "IPIP";
    reason = ipipStale ? "IPIP 数据已过期，MaxMind 未命中，仅保留 IPIP 国家级兜底" : "仅到国家：IPIP 国家级";
  } else {
    selected = {
      country: "",
      countryCode: "",
      continent: "",
      province: "",
      city: "",
      postal: "",
      latitude: null,
      longitude: null,
      accuracyRadius: null,
      timezone: "",
      isp: "",
      asn: "",
      network: ""
    };
    reason = "两个数据库都没有命中这个 IP";
  }

  const countryCode = selected.countryCode || "";
  const mmCountryMatches = Boolean(maxmind && maxmind.countryCode && maxmind.countryCode === countryCode);
  if (!selected.continent) selected.continent = mmCountryMatches ? maxmind.continent || "" : "";
  if (!selected.timezone && mmCountryMatches) selected.timezone = maxmind.timezone || "";
  if (!selected.isp && ipip && !ipipStale) selected.isp = ipip.isp || "";

  return {
    selected,
    source,
    reason,
    conflict: Boolean(ipip && maxmind && ipip.countryCode && maxmind.countryCode && ipip.countryCode !== maxmind.countryCode),
    ipipCN,
    maxMindCN
  };
}

function sourceDisplayLabel(sourceCode) {
  if (sourceCode === "IPIP") return "IPIP 库";
  if (sourceCode === "IPIP+CNPROV") return "IPIP + 省库";
  if (sourceCode === "MaxMind") return dbState.maxmind.name || "MaxMind";
  if (sourceCode === "SPECIAL") return "特殊地址分类";
  return "未命中";
}

function comparisonEntry(record) {
  if (!record) return { hit: false, country: "", country_code: "", province: "", city: "", isp: "" };
  return {
    hit: true,
    country: record.country || "",
    country_code: record.countryCode || "",
    province: record.province || "",
    city: record.city || "",
    isp: record.isp || ""
  };
}

function specialResult(parsed, classification) {
  return {
    success: true,
    ip: parsed.ip,
    input_ip: parsed.input !== parsed.ip ? parsed.input : "",
    type: `IPv${parsed.version}`,
    version: parsed.version,
    mapped_from: parsed.mappedFrom || "",
    is_public: false,
    ip_class: classification,
    country: "",
    country_code: "",
    continent: "",
    region: "",
    region_code: "",
    city: "",
    postal: "",
    latitude: null,
    longitude: null,
    accuracy_radius: null,
    timezone: null,
    connection: { asn: "", asn_number: null, as_org: "", isp: "", network: "" },
    source: {
      code: "SPECIAL",
      label: classification.label,
      reason: classification.description,
      conflict: false,
      ipip_country: "",
      maxmind_country: "",
      ipip_stale: Boolean(dbState.ipip.ready && dbState.ipip.stale),
      ipip_fresh_used: false
    },
    comparison: {
      ipip: { hit: false },
      maxmind: { hit: false },
      asn: { hit: false },
      selected: "SPECIAL"
    },
    special: { label: classification.label, description: classification.description },
    databases: databaseInfo(),
    raw: { ipip: null, maxmind: null, asn: null }
  };
}

function lookup(rawIp) {
  const parsed = parseAddress(rawIp);
  if (!parsed) {
    return { success: false, message: "请输入合法的 IPv4、IPv6 或 IP:端口 地址。" };
  }
  const classification = classifyIP(parsed);
  if (!classification.is_public) {
    return specialResult(parsed, classification);
  }

  const version = parsed.version;
  let ipipRaw = null;
  let maxmindRaw = null;
  let asnRaw = null;
  let asnPrefix = null;

  if (version === 4 && readers.ipip) {
    try { ipipRaw = readers.ipip.get(parsed.queryIp); } catch (error) { ipipRaw = null; }
  }
  if (readers.maxmind) {
    try { maxmindRaw = readers.maxmind.get(parsed.queryIp); } catch (error) { maxmindRaw = null; }
  }
  if (readers.asn) {
    try {
      if (typeof readers.asn.getWithPrefixLength === "function") {
        const result = readers.asn.getWithPrefixLength(parsed.queryIp);
        if (Array.isArray(result)) {
          asnRaw = result[0];
          asnPrefix = result[1];
        } else {
          asnRaw = result;
        }
      } else {
        asnRaw = readers.asn.get(parsed.queryIp);
      }
    } catch (error) {
      asnRaw = null;
    }
  }

  const ipip = normalizeIPIP(ipipRaw);
  const maxmind = normalizeMaxMind(maxmindRaw);
  const asn = normalizeASN(asnRaw, parsed, asnPrefix);
  const province = version === 4 ? provinceForIPv4(parsed.queryIp) : "";
  const ipipStale = Boolean(dbState.ipip.ready && dbState.ipip.stale);
  const choice = chooseRecord(ipip, maxmind, province, version, ipipStale);
  const selected = choice.selected;
  const countryCode = selected.countryCode || "";
  const hasCity = Boolean(selected.city);
  const asnOrg = asn && asn.org ? asn.org : "";
  const isp = selected.isp || asnOrg || "";
  const sourceLabel = sourceDisplayLabel(choice.source);

  const timezone = selected.timezone ? { id: selected.timezone, utc: "" } : null;

  return {
    success: true,
    ip: parsed.ip,
    input_ip: parsed.input !== parsed.ip ? parsed.input : "",
    type: `IPv${version}`,
    version,
    mapped_from: parsed.mappedFrom || "",
    is_public: true,
    ip_class: classification,
    country: selected.country || countryCode || "未知",
    country_code: countryCode,
    continent: selected.continent || "",
    region: selected.province || "",
    region_code: "",
    city: selected.city || "",
    postal: selected.postal || "",
    latitude: hasCity ? selected.latitude : null,
    longitude: hasCity ? selected.longitude : null,
    accuracy_radius: hasCity && choice.source === "MaxMind" ? selected.accuracyRadius : null,
    timezone,
    connection: {
      asn: asn && asn.asn !== "" ? `AS${asn.asn}` : "",
      asn_number: asn ? asn.asn : null,
      as_org: asnOrg,
      isp,
      network: asn ? asn.network : ""
    },
    source: {
      code: choice.source,
      label: sourceLabel,
      reason: choice.reason,
      conflict: choice.conflict,
      ipip_country: ipip ? ipip.countryCode : "",
      maxmind_country: maxmind ? maxmind.countryCode : "",
      ipip_stale: ipipStale,
      ipip_fresh_used: choice.source === "IPIP" && !ipipStale
    },
    comparison: {
      ipip: comparisonEntry(ipip),
      maxmind: comparisonEntry(maxmind),
      asn: asn ? { hit: true, asn: asn.asn, org: asn.org, network: asn.network } : { hit: false },
      selected: choice.source
    },
    databases: databaseInfo(),
    raw: {
      ipip: ipipRaw,
      maxmind: maxmindRaw,
      asn: asnRaw
    }
  };
}

function compactResult(result) {
  if (!result || typeof result !== "object") return result;
  const copy = { ...result };
  delete copy.databases;
  delete copy.raw;
  delete copy.comparison;
  if (Array.isArray(copy.samples)) copy.samples = copy.samples.map(compactResult);
  return copy;
}

function lookupCIDR(rawCidr) {
  const cidr = parseCIDR(rawCidr);
  if (!cidr) {
    return { success: false, message: "CIDR 格式无效，例如 223.5.5.0/24 或 2400:3200::/32。" };
  }
  const total = 1n << cidr.hostBits;
  let first;
  let usableLast;
  let usableCount;
  if (cidr.version === 4) {
    if (cidr.prefix === 32) {
      first = cidr.network;
      usableLast = cidr.network;
      usableCount = 1n;
    } else if (cidr.prefix === 31) {
      first = cidr.network;
      usableLast = cidr.last;
      usableCount = 2n;
    } else {
      first = cidr.network + 1n;
      usableLast = cidr.last - 1n;
      usableCount = total - 2n;
    }
  } else {
    first = cidr.network;
    usableLast = cidr.last;
    usableCount = total;
  }

  const format = value => formatAddressValue(cidr.version, value);
  const candidates = [first];
  if (cidr.hostBits > 1n) {
    const middle = cidr.network + (total >> 1n);
    if (middle > first && middle < usableLast) candidates.push(middle);
  }
  if (usableLast !== first) candidates.push(usableLast);
  const samples = [...new Set(candidates.map(format))].map(ip => compactResult(lookup(ip)));

  const networkParsed = parseAddress(format(cidr.network));
  const networkClass = networkParsed ? classifyIP(networkParsed) : { code: "public", label: "公网地址", description: "", is_public: true };
  const canonical = `${format(cidr.network)}/${cidr.prefix}`;

  return {
    success: true,
    kind: "cidr",
    input: String(rawCidr || ""),
    cidr: canonical,
    type: `IPv${cidr.version} CIDR`,
    version: cidr.version,
    prefix: cidr.prefix,
    network: format(cidr.network),
    first: format(first),
    last: format(usableLast),
    usable_first: format(first),
    usable_last: format(usableLast),
    broadcast: cidr.version === 4 && cidr.prefix <= 30 ? format(cidr.last) : null,
    address_count: total.toString(),
    usable_count: usableCount.toString(),
    ip_class: networkClass,
    samples,
    databases: databaseInfo()
  };
}

/* ===== 本机公网 IP（带 60 秒缓存） ===== */

async function getPublicIP(force = false) {
  const now = Date.now();
  if (!force && selfIPCache.value && selfIPCache.expires > now) return selfIPCache.value;

  const endpoints = [
    "https://api64.ipify.org?format=json",
    "https://ipwho.is/?lang=zh-CN"
  ];
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, {
        headers: { "Accept": "application/json" },
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) continue;
      const data = await response.json();
      const ip = data && (data.ip || data.query);
      if (ip && net.isIP(ip)) {
        selfIPCache = { value: ip, expires: now + SELF_IP_TTL_MS, fetchedAt: now };
        return ip;
      }
    } catch (error) {
      // 尝试下一个接口
    }
  }
  return "";
}

/* ===== HTTP 辅助 ===== */

function acceptsGzip(req) {
  return Boolean(req && /\bgzip\b/i.test(req.headers["accept-encoding"] || ""));
}

function isAllowedHostHeader(hostHeader) {
  if (!hostHeader) return true;
  const host = String(hostHeader).trim().toLowerCase();
  let hostname = "";
  let port = "";
  if (host.startsWith("[")) {
    const close = host.indexOf("]");
    if (close < 0) return false;
    hostname = host.slice(1, close);
    const rest = host.slice(close + 1);
    if (rest) {
      if (!rest.startsWith(":")) return false;
      port = rest.slice(1);
    }
  } else if (host.includes(":")) {
    if (host.indexOf(":") !== host.lastIndexOf(":")) return false;
    hostname = host.slice(0, host.indexOf(":"));
    port = host.slice(host.indexOf(":") + 1);
  } else {
    hostname = host;
  }
  if (!["127.0.0.1", "localhost", "::1"].includes(hostname)) return false;
  if (port && Number(port) !== PORT) return false;
  return true;
}

function send(req, res, status, body, headers = {}) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ""));
  const finalHeaders = { ...COMMON_HEADERS, ...headers };
  let out = buffer;
  if (req && acceptsGzip(req) && buffer.length > 1024 && !finalHeaders["Content-Encoding"]) {
    out = zlib.gzipSync(buffer);
    finalHeaders["Content-Encoding"] = "gzip";
  }
  finalHeaders["Vary"] = "Accept-Encoding";
  if (!finalHeaders["Content-Length"]) finalHeaders["Content-Length"] = out.length;
  res.writeHead(status, finalHeaders);
  if (req && req.method === "HEAD") res.end();
  else res.end(out);
}

function json(req, res, status, body, headers = {}) {
  send(req, res, status, JSON.stringify(body), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers
  });
}

function text(req, res, status, body, contentType = "text/plain; charset=utf-8") {
  send(req, res, status, body, {
    "Content-Type": contentType,
    "Cache-Control": "no-store"
  });
}

async function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (error) {
    text(req, res, 400, "Bad request");
    return;
  }
  if (decoded.includes("\0")) {
    text(req, res, 400, "Bad request");
    return;
  }
  if (decoded === "/") decoded = "/index.html";
  const filePath = path.resolve(PUBLIC, `.${decoded}`);
  const relative = path.relative(PUBLIC, filePath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    text(req, res, 404, "Not found");
    return;
  }
  const extension = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[extension];
  if (!contentType) {
    text(req, res, 404, "Not found");
    return;
  }
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new Error("Not a file");
    let cached = staticCache.get(filePath);
    if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
      const buffer = await fsp.readFile(filePath);
      cached = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        buffer,
        etag: `"${crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 16)}"`
      };
      staticCache.set(filePath, cached);
    }
    if (req.headers["if-none-match"] === cached.etag) {
      res.writeHead(304, {
        ...COMMON_HEADERS,
        ETag: cached.etag,
        "Cache-Control": "no-cache",
        Vary: "Accept-Encoding"
      });
      res.end();
      return;
    }
    send(req, res, 200, cached.buffer, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      ETag: cached.etag
    });
  } catch (error) {
    text(req, res, 404, "Not found");
  }
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", chunk => {
      total += chunk.length;
      if (total > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        const error = new Error("请求体过大");
        error.code = "BODY_TOO_LARGE";
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (error) {
        error.code = "BAD_JSON";
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

/* ===== API 路由 ===== */

async function handleLookup(req, res, requestURL) {
  try {
    let rawInput = (requestURL.searchParams.get("ip") || "").trim();
    const refresh = requestURL.searchParams.get("refresh") === "1";
    if (!rawInput) {
      const ip = await getPublicIP(refresh);
      if (!ip) {
        json(req, res, 400, { success: false, message: "无法获取本机公网 IP，请手动输入一个 IP 地址。" });
        return;
      }
      const result = lookup(ip);
      if (!result.success) {
        json(req, res, 400, result);
        return;
      }
      result.self_ip = true;
      json(req, res, 200, result);
      return;
    }
    if (rawInput.includes("/")) {
      const result = lookupCIDR(rawInput);
      json(req, res, result.success ? 200 : 400, result);
      return;
    }
    const result = lookup(rawInput);
    json(req, res, result.success ? 200 : 400, result);
  } catch (error) {
    json(req, res, 500, { success: false, message: "本地查询出现异常，请查看启动窗口日志。" });
  }
}

async function handleBatch(req, res) {
  try {
    const payload = await readJsonBody(req, BATCH_BODY_LIMIT);
    const rawInputs = payload && Array.isArray(payload.inputs)
      ? payload.inputs
      : (payload && Array.isArray(payload.ips) ? payload.ips : null);
    if (!rawInputs) {
      json(req, res, 400, { success: false, message: "请求体需要提供 inputs 数组。" });
      return;
    }
    const inputs = rawInputs.map(value => String(value ?? "").trim()).filter(Boolean);
    if (!inputs.length) {
      json(req, res, 400, { success: false, message: "请至少提供一条 IP 或 CIDR。" });
      return;
    }
    if (inputs.length > BATCH_LIMIT) {
      json(req, res, 400, { success: false, message: `一次最多查询 ${BATCH_LIMIT} 条。` });
      return;
    }
    const results = inputs.map(input => {
      const result = input.includes("/") ? lookupCIDR(input) : lookup(input);
      const item = compactResult(result || { success: false, message: "查询失败" });
      item.input = input;
      return item;
    });
    const ok = results.filter(item => item.success).length;
    json(req, res, 200, {
      success: true,
      total: inputs.length,
      ok,
      failed: inputs.length - ok,
      results,
      databases: databaseInfo(),
      generated_at: new Date().toISOString()
    });
  } catch (error) {
    if (error && error.code === "BODY_TOO_LARGE") {
      json(req, res, 413, { success: false, message: "请求体过大，请减少批量条目数量。" });
      return;
    }
    if (error && error.code === "BAD_JSON") {
      json(req, res, 400, { success: false, message: "请求体不是合法 JSON。" });
      return;
    }
    json(req, res, 500, { success: false, message: "批量查询出现异常。" });
  }
}

async function handleRequest(req, res) {
  try {
    const requestURL = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    if (!isAllowedHostHeader(req.headers.host)) {
      json(req, res, 403, { success: false, message: "Host not allowed." });
      return;
    }
    const pathname = requestURL.pathname;

    if (pathname === "/favicon.ico") {
      res.writeHead(204, COMMON_HEADERS);
      res.end();
      return;
    }

    if (pathname === "/api/lookup-batch") {
      if (req.method !== "POST") {
        json(req, res, 405, { success: false, message: "Method not allowed" }, { Allow: "POST" });
        return;
      }
      await handleBatch(req, res);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      json(req, res, 405, { success: false, message: "Method not allowed" }, { Allow: "GET, HEAD" });
      return;
    }

    if (pathname === "/api/health") {
      json(req, res, 200, healthPayload());
      return;
    }
    if (pathname === "/api/lookup") {
      await handleLookup(req, res, requestURL);
      return;
    }
    if (pathname.startsWith("/api/")) {
      json(req, res, 404, { success: false, message: "Unknown API endpoint" });
      return;
    }

    await serveStatic(req, res, pathname);
  } catch (error) {
    if (!res.headersSent) {
      json(req, res, 500, { success: false, message: "本地服务出现异常，请查看启动窗口日志。" });
    } else {
      res.end();
    }
  }
}

async function start() {
  await loadAllDatabases();
  const health = healthPayload();
  const server = http.createServer(handleRequest);

  server.listen(PORT, HOST, () => {
    console.log("");
    console.log("  IP Atlas · combined local lookup");
    console.log(`  http://${HOST}:${PORT}`);
    for (const key of ["ipip", "maxmind", "asn", "cnprov"]) {
      const info = health.databases[key];
      const status = info.ready ? `${info.build || "unknown"} (${info.coverage})` : `NOT LOADED: ${info.error || "unavailable"}`;
      console.log(`  ${key.padEnd(8)} ${status}`);
    }
    if (health.warnings.length) {
      for (const warning of health.warnings) console.log(`  WARN     ${warning}`);
    }
    if (health.optional_warnings.length) {
      for (const warning of health.optional_warnings) console.log(`  NOTE     ${warning}`);
    }
    console.log("");
    if (process.platform === "win32" && process.env.NO_OPEN !== "1") {
      const { spawn } = require("child_process");
      spawn("cmd", ["/c", "start", "", `http://${HOST}:${PORT}`], {
        detached: true,
        stdio: "ignore"
      }).unref();
    }
  });
}

start().catch(error => {
  console.error("Failed to start IP Atlas:", error);
  process.exit(1);
});