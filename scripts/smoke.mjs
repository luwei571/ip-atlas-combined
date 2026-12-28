import { chromium } from "playwright";

const BASE_URL = process.env.DEMO_URL || "https://ip.sceau.de/";
const SCREENSHOT_PATH = process.env.SMOKE_SCREENSHOT || "smoke-screenshot.png";

const consoleErrors = [];
const pageErrors = [];
const upstreamRequests = [];
let page = null;
let browser = null;
let screenshotSaved = false;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function query(pageInstance, value) {
  await pageInstance.fill("#ip-input", value);
  await pageInstance.press("#ip-input", "Enter");
}

async function saveScreenshot() {
  if (!page || screenshotSaved) return;
  try {
    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true });
    screenshotSaved = true;
  } catch (error) {
    console.error(`Screenshot failed: ${error.message}`);
  }
}

try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: "zh-CN"
  });
  page = await context.newPage();

  page.on("console", message => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", error => pageErrors.push(String(error)));
  page.on("request", request => {
    if (request.url().startsWith("https://ipwho.is/")) upstreamRequests.push(request.url());
  });

  await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForSelector("#ip-input", { timeout: 15000 });

  const initialText = await page.locator("body").innerText();
  assert(initialText.includes("GitHub Pages 纯前端演示"), "页面没有显示 GitHub Pages 演示模式提示");

  // 1. 公网 IPv4：223.5.5.5 -> 中国 / 浙江省 / 杭州 / AS45102
  await query(page, "223.5.5.5");
  await page.waitForFunction(() => {
    const ip = document.querySelector("#result-ip")?.textContent.trim();
    const country = document.querySelector("#country")?.textContent.trim();
    return ip === "223.5.5.5" && country === "中国";
  }, null, { timeout: 25000 });

  const place = await page.evaluate(() => ({
    ip: document.querySelector("#result-ip")?.textContent.trim(),
    country: document.querySelector("#country")?.textContent.trim(),
    region: document.querySelector("#region")?.textContent.trim(),
    city: document.querySelector("#city")?.textContent.trim(),
    asn: document.querySelector("#asn")?.textContent.trim(),
    source: document.querySelector("#result-source")?.textContent.trim()
  }));
  assert(place.country.includes("中国"), `国家异常：${place.country}`);
  assert(place.region.includes("浙江"), `省份异常：${place.region}`);
  assert(place.city.includes("杭州"), `城市异常：${place.city}`);
  assert(/^AS\d+$/.test(place.asn), `ASN 异常：${place.asn}`);
  assert(place.source.includes("公共 IP API"), `来源异常：${place.source}`);

  // 2. 特殊地址：127.0.0.1 必须由前端本地识别，不请求公共 API
  const upstreamBeforeSpecial = upstreamRequests.length;
  await query(page, "127.0.0.1");
  await page.waitForFunction(() => {
    const ip = document.querySelector("#result-ip")?.textContent.trim();
    const badge = document.querySelector("#ip-class-badge")?.textContent.trim() || "";
    return ip === "127.0.0.1" && badge.includes("回环");
  }, null, { timeout: 10000 });
  await page.waitForTimeout(400);

  const special = await page.evaluate(() => ({
    badge: document.querySelector("#ip-class-badge")?.textContent.trim(),
    note: document.querySelector("#special-note")?.textContent.trim() || "",
    noteHidden: Boolean(document.querySelector("#special-note")?.hidden)
  }));
  assert(!special.noteHidden && special.note.includes("回环"), "特殊地址说明未显示");
  assert(upstreamRequests.length === upstreamBeforeSpecial, "特殊地址不应请求公共 IP API");

  // 3. CIDR：223.5.5.0/30 -> 可用 2 个地址，样本可解析
  await query(page, "223.5.5.0/30");
  await page.waitForFunction(() => {
    const card = document.querySelector("#cidr-card");
    const title = document.querySelector("#cidr-title")?.textContent.trim();
    const usable = document.querySelector("#cidr-usable")?.textContent.trim();
    return card && !card.hidden && title === "223.5.5.0/30" && usable === "2";
  }, null, { timeout: 25000 });
  await page.waitForFunction(() => {
    const body = document.querySelector("#cidr-samples");
    if (!body) return false;
    const rows = body.querySelectorAll("tr");
    return rows.length >= 2 && !body.textContent.includes("查询失败");
  }, null, { timeout: 25000 });

  // 4. 批量查询：2 条均成功
  await page.click("#toggle-batch");
  await page.fill("#batch-input", "223.5.5.5\n8.8.8.8");
  await page.click("#run-batch");
  await page.waitForFunction(() => /共\s*2\s*条/.test(document.querySelector("#batch-summary")?.textContent || ""), null, { timeout: 30000 });
  const batch = await page.evaluate(() => ({
    summary: document.querySelector("#batch-summary")?.textContent.trim(),
    rows: document.querySelectorAll("#batch-tbody tr").length,
    text: document.querySelector("#batch-tbody")?.textContent.trim()
  }));
  assert(batch.rows === 2, `批量结果行数异常：${batch.rows}`);
  assert(batch.summary.includes("成功 2"), `批量查询有失败：${batch.summary}`);
  assert(batch.text.includes("中国") && batch.text.includes("美国"), "批量结果缺少 223.5.5.5 / 8.8.8.8 的归属地");

  await page.waitForTimeout(300);
  assert(pageErrors.length === 0, `页面脚本报错：${pageErrors.join(" | ")}`);
  assert(consoleErrors.length === 0, `浏览器控制台报错：${consoleErrors.join(" | ")}`);

  await saveScreenshot();
  console.log(JSON.stringify({
    ok: true,
    url: BASE_URL,
    checks: {
      publicIpv4: place,
      specialIp: special,
      cidr: "223.5.5.0/30",
      batch
    },
    consoleErrors,
    pageErrors,
    screenshot: screenshotSaved ? SCREENSHOT_PATH : null
  }, null, 2));
} catch (error) {
  await saveScreenshot();
  console.error(JSON.stringify({
    ok: false,
    url: BASE_URL,
    error: error && error.message ? error.message : String(error),
    consoleErrors,
    pageErrors,
    screenshot: screenshotSaved ? SCREENSHOT_PATH : null
  }, null, 2));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
}