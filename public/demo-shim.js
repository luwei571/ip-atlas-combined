/*
 * GitHub Pages pure-frontend demo adapter.
 * Only active when the page is not served from 127.0.0.1 / localhost.
 * It implements a small subset of the local Node API (/api/health, /api/lookup,
 * /api/lookup-batch) in the browser by calling the public https://ipwho.is API.
 */
(() => {
  "use strict";

  const host = window.location.hostname;
  if (["127.0.0.1", "localhost", "::1"].includes(host)) return;

  window.IP_ATLAS_DEMO = true;
  const nativeFetch = window.fetch.bind(window);
  const API_BASE = "https://ipwho.is";
  const REQUEST_TIMEOUT_MS = 9000;
  const BATCH_LIMIT = 200;
  const BATCH_CONCURRENCY = 4;

  const DEMO_SOURCE = {
    code: "PUBLIC_API",
    label: "公共 IP API",
    reason: "GitHub Pages 演示版：浏览器直接调用 ipwho.is 查询，不使用本地 IPIP / MaxMind 数据库。",
    conflict: false,
    ipip_country: "",
    maxmind_country: "",
    ipip_stale: false,
    ipip_fresh_used: false
  };

  const DEMO_DATABASES = {
    ipip: {
      name: "IPIP 中国城市库",
      build: "",
      coverage: "演示版未加载",
      ready: false,
      required: true,
      error: "GitHub Pages 纯前端演示版不加载本地数据库",
      size: 0,
      sha256: "",
      age_days: null,
      stale: false
    },
    maxmind: {
      name: "MaxMind City",
      build: "",
      coverage: "演示版未加载",
      ready: false,
      required: true,
      error: "GitHub Pages 纯前端演示版不加载本地数据库",
      size: 0,
      sha256: "",
      age_days: null,
      stale: false
    },
    asn: {
      name: "公共 IP API（ASN）",
      build: "",
      coverage: "由 ipwho.is 返回",
      ready: true,
      required: false,
      error: null,
      size: 0,
      sha256: "",
      age_days: null,
      stale: false
    },
    cnprov: {
      name: "cn_prov 省级兜底库",
      build: "",
      coverage: "演示版未加载",
      ready: false,
      required: true,
      error: "GitHub Pages 纯前端演示版不加载本地数据库",
      size: 0,
      sha256: "",
      age_days: null,
      stale: false
    }
  };

  function demoHealth() {
    return {
      success: true,
      status: "ok",
      stale: false,
      time: new Date().toISOString(),
      stale_days: 180,
      warnings: [],
      optional_warnings: [],
      self_ip_cache_seconds: 0,
      databases: DEMO_DATABASES
    };
  }

  /* ===== IP parsing / CIDR / special address classification ===== */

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

  function isStrictIPv4(input) {
    const parts = String(input).split(".");
    if (parts.length !== 4) return false;
    return parts.every(part => /^\d{1,3}$/.test(part) && !(part.length > 1 && part[0] === "0") && Number(part) <= 255);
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

  function detectIpVersion(input) {
    if (isStrictIPv4(input)) return 4;
    if (parseIPv6ToBigInt(input) !== null) return 6;
    return 0;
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

    const version = detectIpVersion(input);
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

  function numberOrNull(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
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
        ipip_stale: false,
        ipip_fresh_used: false
      },
      comparison: {
        ipip: { hit: false },
        maxmind: { hit: false },
        asn: { hit: false },
        selected: "SPECIAL"
      },
      special: { label: classification.label, description: classification.description },
      databases: DEMO_DATABASES,
      raw: { ipip: null, maxmind: null, asn: null }
    };
  }

  /* ===== Public API adapter ===== */

  async function callPublicApi(ip) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const path = ip ? encodeURIComponent(ip) : "";
    try {
      const response = await nativeFetch(`${API_BASE}/${path}?lang=zh-CN`, {
        headers: { Accept: "application/json" },
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`公共 IP API 请求失败（HTTP ${response.status}）。`);
      }
      let data;
      try {
        data = await response.json();
      } catch (error) {
        throw new Error("公共 IP API 返回了无法解析的内容。");
      }
      if (!data || data.success === false) {
        throw new Error((data && data.message) || "公共 IP API 未返回该地址的数据。");
      }
      return data;
    } catch (error) {
      if (error && error.name === "AbortError") throw new Error("公共 IP API 请求超时，请稍后重试。");
      if (error instanceof TypeError) throw new Error("无法连接公共 IP API，请检查网络或浏览器是否拦截了跨域请求。");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function mapPublicData(parsed, data) {
    const connection = data.connection || {};
    const asnNumber = typeof connection.asn === "number" && Number.isFinite(connection.asn)
      ? connection.asn
      : (connection.asn ? Number(connection.asn) || null : null);
    const asnOrg = connection.org || connection.isp || "";
    const isp = connection.isp || connection.org || "";
    const timezone = data.timezone && data.timezone.id
      ? { id: data.timezone.id, utc: data.timezone.utc || "" }
      : null;
    const country = data.country || data.country_code || "未知";
    const region = data.region || "";
    const city = data.city || "";

    return {
      success: true,
      ip: parsed.ip,
      input_ip: parsed.input !== parsed.ip ? parsed.input : "",
      type: `IPv${parsed.version}`,
      version: parsed.version,
      mapped_from: parsed.mappedFrom || "",
      is_public: true,
      ip_class: { code: "public", label: "公网地址", description: "可路由的公网地址", is_public: true },
      country,
      country_code: data.country_code || "",
      continent: data.continent || "",
      region,
      region_code: data.region_code || "",
      city,
      postal: data.postal || "",
      latitude: numberOrNull(data.latitude),
      longitude: numberOrNull(data.longitude),
      accuracy_radius: null,
      timezone,
      connection: {
        asn: asnNumber ? `AS${asnNumber}` : "",
        asn_number: asnNumber,
        as_org: asnOrg,
        isp,
        network: ""
      },
      source: { ...DEMO_SOURCE },
      comparison: {
        ipip: { hit: false },
        maxmind: {
          hit: true,
          country,
          country_code: data.country_code || "",
          province: region,
          city,
          isp
        },
        asn: asnNumber
          ? { hit: true, asn: asnNumber, org: asnOrg, network: "" }
          : { hit: false },
        selected: "MAXMIND"
      },
      databases: DEMO_DATABASES,
      raw: { ipip: null, maxmind: data, asn: null }
    };
  }

  async function lookup(rawIp) {
    const parsed = parseAddress(rawIp);
    if (!parsed) {
      return { success: false, message: "请输入合法的 IPv4、IPv6 或 IP:端口 地址。" };
    }
    const classification = classifyIP(parsed);
    if (!classification.is_public) {
      return specialResult(parsed, classification);
    }
    const data = await callPublicApi(parsed.queryIp);
    return mapPublicData(parsed, data);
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

  async function safeLookup(rawIp) {
    try {
      return await lookup(rawIp);
    } catch (error) {
      return { success: false, message: error && error.message ? error.message : "查询失败" };
    }
  }

  async function lookupCIDR(rawCidr) {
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
    const sampleIps = [...new Set(candidates.map(format))];
    const sampleResults = [];
    for (const ip of sampleIps) {
      sampleResults.push(compactResult(await safeLookup(ip)));
    }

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
      samples: sampleResults,
      databases: DEMO_DATABASES
    };
  }

  async function mapLimit(items, limit, worker) {
    const results = new Array(items.length);
    let index = 0;
    async function run() {
      while (true) {
        const current = index++;
        if (current >= items.length) return;
        results[current] = await worker(items[current], current);
      }
    }
    const workers = Array.from({ length: Math.min(limit, items.length) }, run);
    await Promise.all(workers);
    return results;
  }

  async function lookupBatch(payload) {
    const rawInputs = payload && Array.isArray(payload.inputs)
      ? payload.inputs
      : (payload && Array.isArray(payload.ips) ? payload.ips : null);
    if (!rawInputs) {
      return { status: 400, body: { success: false, message: "请求体需要提供 inputs 数组。" } };
    }
    const inputs = rawInputs.map(value => String(value ?? "").trim()).filter(Boolean);
    if (!inputs.length) {
      return { status: 400, body: { success: false, message: "请至少提供一条 IP 或 CIDR。" } };
    }
    if (inputs.length > BATCH_LIMIT) {
      return { status: 400, body: { success: false, message: `一次最多查询 ${BATCH_LIMIT} 条。` } };
    }
    const results = await mapLimit(inputs, BATCH_CONCURRENCY, async input => {
      let result;
      if (input.includes("/")) {
        try {
          result = await lookupCIDR(input);
        } catch (error) {
          result = { success: false, message: error && error.message ? error.message : "查询失败" };
        }
      } else {
        result = await safeLookup(input);
      }
      const item = compactResult(result || { success: false, message: "查询失败" });
      item.input = input;
      return item;
    });
    const ok = results.filter(item => item.success).length;
    return {
      status: 200,
      body: {
        success: true,
        total: inputs.length,
        ok,
        failed: inputs.length - ok,
        results,
        databases: DEMO_DATABASES,
        generated_at: new Date().toISOString()
      }
    };
  }

  async function handleLookup(url) {
    const rawInput = (url.searchParams.get("ip") || "").trim();
    if (!rawInput) {
      try {
        const data = await callPublicApi("");
        const parsed = parseAddress(data.ip);
        if (!parsed) throw new Error("公共 IP API 未返回有效的本机 IP。");
        const result = mapPublicData(parsed, data);
        result.self_ip = true;
        return { status: 200, body: result };
      } catch (error) {
        return { status: 400, body: { success: false, message: error && error.message ? error.message : "无法获取本机公网 IP，请手动输入一个 IP 地址。" } };
      }
    }
    if (rawInput.includes("/")) {
      try {
        const body = await lookupCIDR(rawInput);
        return { status: body.success ? 200 : 400, body };
      } catch (error) {
        return { status: 500, body: { success: false, message: error && error.message ? error.message : "CIDR 查询出现异常。" } };
      }
    }
    const body = await safeLookup(rawInput);
    return { status: body.success ? 200 : 400, body };
  }

  function jsonResponse(status, body) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  window.fetch = async function demoFetch(input, init) {
    let url;
    try {
      url = new URL(typeof input === "string" ? input : input.url, window.location.href);
    } catch (error) {
      return nativeFetch(input, init);
    }
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) {
      return nativeFetch(input, init);
    }

    const path = url.pathname;
    if (path === "/api/health") {
      if (init && init.method && init.method !== "GET" && init.method !== "HEAD") {
        return jsonResponse(405, { success: false, message: "Method not allowed." });
      }
      return jsonResponse(200, demoHealth());
    }

    if (path === "/api/lookup") {
      if (init && init.method && init.method !== "GET" && init.method !== "HEAD") {
        return jsonResponse(405, { success: false, message: "Method not allowed." });
      }
      try {
        const result = await handleLookup(url);
        return jsonResponse(result.status, result.body);
      } catch (error) {
        return jsonResponse(500, { success: false, message: error && error.message ? error.message : "查询出现异常。" });
      }
    }

    if (path === "/api/lookup-batch") {
      if (init && init.method !== "POST") {
        return jsonResponse(405, { success: false, message: "Method not allowed." });
      }
      let payload = null;
      try {
        const text = init && typeof init.body === "string" ? init.body : "";
        if (text.length > 128 * 1024) {
          return jsonResponse(413, { success: false, message: "请求体过大，请减少批量条目数量。" });
        }
        payload = JSON.parse(text || "{}");
      } catch (error) {
        return jsonResponse(400, { success: false, message: "请求体不是合法 JSON。" });
      }
      const result = await lookupBatch(payload);
      return jsonResponse(result.status, result.body);
    }

    return jsonResponse(404, { success: false, message: "Unknown API endpoint" });
  };
})();