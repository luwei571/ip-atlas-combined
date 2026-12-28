const API_BASE = process.env.IPWHO_BASE || "https://ipwho.is";
const ORIGIN = "https://ip.sceau.de";
const TIMEOUT_MS = 12000;

const results = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function includesText(value, expected) {
  return typeof value === "string" && value.includes(expected);
}

async function request(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      headers: {
        Accept: "application/json",
        Origin: ORIGIN,
        "User-Agent": "ip-atlas-demo-upstream-check"
      },
      signal: controller.signal
    });
    const elapsedMs = Date.now() - startedAt;
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (error) {
      throw new Error(`${path} 返回非 JSON 内容（HTTP ${response.status}）：${text.slice(0, 120)}`);
    }
    return {
      path,
      status: response.status,
      ok: response.ok,
      elapsedMs,
      cors: response.headers.get("access-control-allow-origin") || "",
      contentType: response.headers.get("content-type") || "",
      data
    };
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error(`${path} 请求超时（${TIMEOUT_MS}ms）`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function record(name, passed, detail) {
  results.push({ name, passed, detail });
  if (!passed) console.error(`FAIL ${name}: ${detail}`);
  else console.log(`PASS ${name}: ${detail}`);
}

async function runCase(name, path, validate) {
  const response = await request(path);
  try {
    assert(response.ok, `HTTP ${response.status}`);
    assert(/application\/json/i.test(response.contentType), `Content-Type 异常：${response.contentType}`);
    const cors = response.cors;
    assert(cors === "*" || cors === ORIGIN, `CORS 头异常：${cors || "(缺失)"}`);
    validate(response.data, response);
    record(name, true, `HTTP ${response.status}，${response.elapsedMs}ms，CORS=${cors}`);
  } catch (error) {
    record(name, false, error.message);
  }
}

await runCase("IPv4 223.5.5.5 契约", "/223.5.5.5?lang=zh-CN", data => {
  assert(data && data.success === true, `success 不为 true：${JSON.stringify(data).slice(0, 160)}`);
  assert(data.ip === "223.5.5.5", `ip 字段异常：${data.ip}`);
  assert(data.country_code === "CN", `country_code 异常：${data.country_code}`);
  assert(includesText(data.country, "中国"), `country 异常：${data.country}`);
  assert(includesText(data.region, "浙江"), `region 异常：${data.region}`);
  assert(includesText(data.city, "杭州"), `city 异常：${data.city}`);
  assert(data.connection && Number(data.connection.asn) === 45102, `connection.asn 异常：${data.connection && data.connection.asn}`);
  assert(data.connection && data.connection.isp, "缺少 connection.isp");
  assert(data.timezone && data.timezone.id === "Asia/Shanghai", `timezone.id 异常：${data.timezone && data.timezone.id}`);
});

await runCase("IPv6 2400:3200::1 契约", "/2400:3200::1?lang=zh-CN", data => {
  assert(data && data.success === true, `success 不为 true：${JSON.stringify(data).slice(0, 160)}`);
  assert(data.ip === "2400:3200::1", `ip 字段异常：${data.ip}`);
  assert(data.country_code === "CN", `country_code 异常：${data.country_code}`);
  assert(includesText(data.city, "杭州"), `city 异常：${data.city}`);
  assert(data.connection && data.connection.asn, "缺少 connection.asn");
});

await runCase("IPv4 8.8.8.8 契约", "/8.8.8.8?lang=zh-CN", data => {
  assert(data && data.success === true, `success 不为 true：${JSON.stringify(data).slice(0, 160)}`);
  assert(data.ip === "8.8.8.8", `ip 字段异常：${data.ip}`);
  assert(data.country_code === "US", `country_code 异常：${data.country_code}`);
  assert(data.connection && Number(data.connection.asn) === 15169, `connection.asn 异常：${data.connection && data.connection.asn}`);
});

const failed = results.filter(item => !item.passed);
const summary = {
  ok: failed.length === 0,
  checked_at: new Date().toISOString(),
  api: API_BASE,
  results
};
console.log(JSON.stringify(summary, null, 2));

if (process.env.GITHUB_STEP_SUMMARY) {
  const lines = [
    "## ipwho.is 上游契约巡检",
    "",
    `- 时间：${summary.checked_at}`,
    `- 上游：${API_BASE}`,
    `- 结果：${failed.length === 0 ? "全部通过" : `${failed.length} 项失败`}`,
    "",
    "| 检查项 | 结果 | 详情 |",
    "|---|---|---|",
    ...results.map(item => `| ${item.name} | ${item.passed ? "PASS" : "FAIL"} | ${String(item.detail).replace(/\|/g, "\\|")} |`)
  ];
  try {
    const fs = await import("node:fs");
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  } catch (error) {
    // 摘要写入失败不影响巡检结果
  }
}

if (failed.length > 0) process.exitCode = 1;