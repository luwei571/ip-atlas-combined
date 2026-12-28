(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const HISTORY_KEY = "ip-atlas-combined-history-v1";
  const MAX_HISTORY = 30;
  const IS_LOCAL_HOST = ["127.0.0.1", "localhost", "::1"].includes(window.location.hostname);
  const IS_DEMO = Boolean(window.IP_ATLAS_DEMO);

  const el = {
    form: $("#search-form"),
    input: $("#ip-input"),
    clearInput: $("#clear-input"),
    selfIp: $("#self-ip"),
    toggleBatch: $("#toggle-batch"),
    batchPanel: $("#batch-panel"),
    closeBatch: $("#close-batch"),
    batchInput: $("#batch-input"),
    runBatch: $("#run-batch"),
    batchExample: $("#batch-example"),
    batchError: $("#batch-error"),
    resultGrid: $(".result-grid"),
    resultCard: $("#result-card"),
    resultSource: $("#result-source"),
    idle: $("#idle-state"),
    loading: $("#loading-state"),
    error: $("#error-state"),
    data: $("#data-state"),
    errorMessage: $("#error-message"),
    retryBtn: $("#retry-btn"),
    apiState: $("#api-state"),
    systemBanner: $("#system-banner"),
    flag: $("#flag"),
    resultIp: $("#result-ip"),
    resultType: $("#result-type"),
    ipClassBadge: $("#ip-class-badge"),
    countryCode: $("#country-code"),
    mappedNote: $("#mapped-note"),
    specialNote: $("#special-note"),
    locationPath: $("#location-path"),
    country: $("#country"),
    continent: $("#continent"),
    region: $("#region"),
    regionCode: $("#region-code"),
    city: $("#city"),
    postal: $("#postal"),
    coords: $("#coords"),
    timezone: $("#timezone"),
    asn: $("#asn"),
    isp: $("#isp"),
    network: $("#network"),
    sourcePill: $("#source-pill"),
    sourceReason: $("#source-reason"),
    primarySource: $("#primary-source"),
    accuracyRadius: $("#accuracy-radius"),
    classType: $("#class-type"),
    conflictNote: $("#conflict-note"),
    queryTime: $("#query-time"),
    copyJson: $("#copy-json"),
    copyLink: $("#copy-link"),
    routingRule: $("#routing-rule"),
    noteList: $("#note-list"),
    dbIpipDate: $("#db-ipip-date"),
    dbMaxmindDate: $("#db-maxmind-date"),
    dbAsnDate: $("#db-asn-date"),
    dbCnprovDate: $("#db-cnprov-date"),
    footerDbs: $("#footer-dbs"),
    footerDataNote: $("#footer-data-note"),
    compareIpip: $("#compare-ipip"),
    compareIpipState: $("#compare-ipip-state"),
    compareIpipPlace: $("#compare-ipip-place"),
    compareIpipDetail: $("#compare-ipip-detail"),
    compareMaxmind: $("#compare-maxmind"),
    compareMaxmindState: $("#compare-maxmind-state"),
    compareMaxmindPlace: $("#compare-maxmind-place"),
    compareMaxmindDetail: $("#compare-maxmind-detail"),
    compareAsn: $("#compare-asn"),
    compareAsnState: $("#compare-asn-state"),
    compareAsnPlace: $("#compare-asn-place"),
    compareAsnDetail: $("#compare-asn-detail"),
    cidrCard: $("#cidr-card"),
    cidrCopyJson: $("#cidr-copy-json"),
    cidrTitle: $("#cidr-title"),
    cidrNetwork: $("#cidr-network"),
    cidrRange: $("#cidr-range"),
    cidrCount: $("#cidr-count"),
    cidrUsable: $("#cidr-usable"),
    cidrNote: $("#cidr-note"),
    cidrSamples: $("#cidr-samples"),
    batchResultSection: $("#batch-result-section"),
    batchSummary: $("#batch-summary"),
    batchTbody: $("#batch-tbody"),
    exportCsv: $("#export-csv"),
    exportJson: $("#export-json"),
    historyList: $("#history-list"),
    clearHistory: $("#clear-history")
  };

  const state = {
    current: null,
    batchResults: [],
    batchMeta: null,
    lastQuery: "",
    lookupSeq: 0,
    batchSeq: 0,
    activeController: null,
    history: loadHistory(),
    health: null
  };

  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function formatCount(value) {
    return String(value ?? "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function formatLocalTime(value) {
    if (!value) return "—";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleString("zh-CN", {
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  }

  function formatDbDate(info, optional = false) {
    if (!info) return "—";
    if (!info.ready) return optional ? "未配置（可选）" : "未加载";
    const build = info.build ? info.build : "日期未知";
    return `${build}${info.stale ? " · 过期" : ""}`;
  }

  function normalizeInput(raw) {
    return String(raw ?? "").trim();
  }

  function looksLikeBatch(value) {
    return /[\n,，]/.test(value);
  }

  function updateClearButton() {
    el.clearInput.hidden = el.input.value.length === 0;
  }

  function setResultSource(text) {
    el.resultSource.innerHTML = `<i></i>${escapeHTML(text)}`;
  }

  function setAPIState(kind, label) {
    el.apiState.classList.remove("warn", "error");
    if (kind === "warn") el.apiState.classList.add("warn");
    if (kind === "error") el.apiState.classList.add("error");
    el.apiState.querySelector("span").textContent = label || (kind === "error" ? (IS_LOCAL_HOST ? "LOCAL DB ERROR" : "DATABASE ERROR") : kind === "warn" ? (IS_LOCAL_HOST ? "LOCAL DB · WARN" : "DATABASE · WARN") : (IS_LOCAL_HOST ? "LOCAL DB" : "DATABASE"));
  }

  function showState(name) {
    ["idle", "loading", "error", "data"].forEach(key => { el[key].hidden = key !== name; });
    el.resultCard.classList.remove("reveal");
    if (name === "data") {
      void el.resultCard.offsetWidth;
      el.resultCard.classList.add("reveal");
    }
  }

  function showError(message) {
    el.errorMessage.textContent = message;
    showState("error");
  }

  function setSingleView() {
    el.resultGrid.hidden = false;
    el.cidrCard.hidden = true;
    el.batchResultSection.hidden = true;
  }

  async function fetchJSON(url, options = {}) {
    const response = await fetch(url, {
      cache: "no-store",
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.headers || {})
      }
    });
    let data = null;
    try { data = await response.json(); } catch (error) { data = null; }
    if (!response.ok || !data || data.success === false) {
      const message = data && data.message ? data.message : `请求失败（HTTP ${response.status}）。`;
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  /* ===== 健康状态与数据库版本 ===== */

  function renderBanner(text, tone) {
    if (!text) {
      el.systemBanner.hidden = true;
      el.systemBanner.textContent = "";
      el.systemBanner.removeAttribute("data-tone");
      return;
    }
    el.systemBanner.hidden = false;
    el.systemBanner.dataset.tone = tone || "warn";
    el.systemBanner.textContent = text;
  }

  function renderDemoHealth() {
    const noteCard = $(".note-card");
    if (noteCard) {
      const label = noteCard.querySelector(".card-label");
      if (label) label.textContent = "DATA SOURCE";
      const sourceState = noteCard.querySelector(".source-state");
      if (sourceState) sourceState.innerHTML = "<i></i>PUBLIC API";
      const kicker = noteCard.querySelector(".note-kicker");
      if (kicker) kicker.textContent = "演示说明";
    }
    if (el.noteList) {
      el.noteList.innerHTML = [
        "<div><span>托管方式</span><b>GitHub Pages</b></div>",
        "<div><span>查询方式</span><b>浏览器直连 ipwho.is</b></div>",
        "<div><span>本地数据库</span><b>演示版未加载</b></div>",
        "<div><span>特殊地址</span><b>前端本地识别</b></div>",
        "<div><span>数据流向</span><b>查询 IP 发送至公共 API</b></div>"
      ].join("");
    }
    el.routingRule.textContent = "GitHub Pages 纯前端演示：查询由浏览器直接调用公共 IP API（ipwho.is）完成，不经过本站服务器，也不使用 IPIP / MaxMind 本地数据库；结果可能与本地版存在差异。";
    const lede = $(".lede");
    if (lede) {
      lede.textContent = "输入 IPv4、IPv6 或 CIDR 网段。当前为 GitHub Pages 纯前端演示：查询由浏览器直连公共 IP API 完成，不使用本地 IPIP / MaxMind 数据库；特殊地址仍由浏览器本地识别。";
    }
    el.footerDbs.textContent = "ipwho.is 公共 API";
    el.footerDataNote.textContent = "GitHub Pages 纯前端演示；查询 IP 会发送到 ipwho.is，结果仅供演示参考。";
    const badge = $("#compare-badge");
    if (badge) badge.innerHTML = "<i></i>演示数据源";
    const compareLabel = $("#compare-card .card-label");
    if (compareLabel) compareLabel.textContent = "DATA SOURCE";
    const ipipLabel = el.compareIpip.querySelector(".compare-head span");
    if (ipipLabel) ipipLabel.textContent = "本地库";
    const publicApiLabel = el.compareMaxmind.querySelector(".compare-head span");
    if (publicApiLabel) publicApiLabel.textContent = "公共 API";
    setAPIState("ok", "PUBLIC API");
    renderBanner("当前为 GitHub Pages 纯前端演示，查询由浏览器直连公共 IP API（ipwho.is）完成，不使用本地数据库。", "warn");
  }

  function renderHealth(health) {
    state.health = health;
    if (IS_DEMO) {
      renderDemoHealth();
      return;
    }
    const db = health.databases || {};
    el.dbIpipDate.textContent = formatDbDate(db.ipip);
    el.dbMaxmindDate.textContent = formatDbDate(db.maxmind);
    el.dbAsnDate.textContent = formatDbDate(db.asn, true);
    el.dbCnprovDate.textContent = formatDbDate(db.cnprov);

    const ipipStale = Boolean(db.ipip && db.ipip.ready && db.ipip.stale);
    el.routingRule.textContent = ipipStale
      ? "IPIP 数据已过期：公网查询整体改用 MaxMind City；IPv6 使用 MaxMind；仍缺城市则用 cn_prov 补省份或回退国家级。IPIP 仅作为 MaxMind 完全未命中时的最后兜底。"
      : "中国 IPv4 优先用 IPIP 城市库；海外 IP 与 IPv6 使用 MaxMind；缺城市时回退 MaxMind、cn_prov 省库或国家级。";

    const readyNames = [
      db.ipip && db.ipip.ready ? "IPIP" : null,
      db.maxmind && db.maxmind.ready ? "MaxMind City" : null,
      db.asn && db.asn.ready ? "MaxMind ASN" : null,
      db.cnprov && db.cnprov.ready ? "cn_prov" : null
    ].filter(Boolean);
    el.footerDbs.textContent = readyNames.length ? readyNames.join(" + ") : "数据库未加载";
    const versions = [
      db.ipip && db.ipip.ready ? `IPIP ${db.ipip.build || "日期未知"}` : null,
      db.maxmind && db.maxmind.ready ? `${db.maxmind.name} ${db.maxmind.build || "日期未知"}` : null,
      db.asn && db.asn.ready ? `${db.asn.name} ${db.asn.build || "日期未知"}` : null
    ].filter(Boolean);
    const dataLocationNote = "数据版本从本地库自动读取，服务仅监听 127.0.0.1。";
    const missingDbNote = "未检测到可用数据库；请检查 data 目录，服务仅监听 127.0.0.1。";
    el.footerDataNote.textContent = versions.length
      ? `${versions.join(" · ")}；${dataLocationNote}`
      : missingDbNote;

    const statePrefix = "LOCAL DB";
    if (health.status === "degraded") {
      setAPIState("error", `${statePrefix} · DEGRADED`);
    } else if (health.status === "stale") {
      setAPIState("warn", `${statePrefix} · STALE`);
    } else {
      setAPIState("ok", statePrefix);
    }

    const warnings = Array.isArray(health.warnings) ? health.warnings : [];
    if (warnings.length) renderBanner(warnings.join("；"), health.status === "degraded" ? "danger" : "warn");
    else renderBanner("", "warn");
  }

  async function loadHealth() {
    try {
      const health = await fetchJSON("/api/health");
      renderHealth(health);
    } catch (error) {
      setAPIState("error", IS_DEMO ? "PUBLIC API ERROR" : "LOCAL DB ERROR");
      renderBanner(IS_DEMO ? "公共 IP API 连接失败，请稍后刷新重试。" : "本地服务连接失败，请确认 IP Atlas 服务正在运行。", "danger");
    }
  }

  /* ===== 单 IP 结果 ===== */

  function sourcePlace(source) {
    return source && source.label ? source.label : "—";
  }

  function renderComparison(data) {
    const comparison = data.comparison || {};
    const selected = String(comparison.selected || (data.source && data.source.code) || "").toUpperCase();
    const special = selected === "SPECIAL";

    const setRow = (key, item, isSelected) => {
      const row = el[`compare${key}`];
      const stateEl = el[`compare${key}State`];
      const placeEl = el[`compare${key}Place`];
      const detailEl = el[`compare${key}Detail`];
      row.classList.toggle("selected", Boolean(isSelected));
      if (special) {
        stateEl.textContent = "未查询";
        placeEl.textContent = "—";
        detailEl.textContent = "特殊地址不参与公网库查询";
        return;
      }
      if (item && item.hit) {
        const place = [item.country, item.province, item.city].filter(Boolean).join(" / ");
        stateEl.textContent = isSelected ? "已采用" : "命中（未采用）";
        placeEl.textContent = place || item.country_code || "已命中";
        const details = [];
        if (item.country_code) details.push(item.country_code);
        if (item.isp) details.push(`运营商 ${item.isp}`);
        detailEl.textContent = details.join(" · ") || "该库有记录";
      } else {
        stateEl.textContent = "未命中";
        placeEl.textContent = "—";
        detailEl.textContent = "该库没有记录";
      }
    };

    if (IS_DEMO) {
      const ipipLabel = el.compareIpip.querySelector(".compare-head span");
      if (ipipLabel) ipipLabel.textContent = "本地库";
      const publicApiLabel = el.compareMaxmind.querySelector(".compare-head span");
      if (publicApiLabel) publicApiLabel.textContent = "公共 API";
      el.compareIpip.classList.remove("selected");
      if (special) {
        el.compareIpipState.textContent = "未查询";
        el.compareIpipPlace.textContent = "—";
        el.compareIpipDetail.textContent = "特殊地址不参与公网库查询";
      } else {
        el.compareIpipState.textContent = "未加载";
        el.compareIpipPlace.textContent = "—";
        el.compareIpipDetail.textContent = "GitHub Pages 演示版不使用本地数据库";
      }
      setRow("Maxmind", comparison.maxmind, true);
    } else {
      setRow("Ipip", comparison.ipip, selected.includes("IPIP"));
      setRow("Maxmind", comparison.maxmind, selected === "MAXMIND");
    }

    el.compareAsn.classList.remove("selected");
    const asnData = comparison.asn;
    if (special) {
      el.compareAsnState.textContent = "未查询";
      el.compareAsnPlace.textContent = "—";
      el.compareAsnDetail.textContent = "特殊地址不参与 ASN 查询";
    } else if (asnData && asnData.hit) {
      el.compareAsnState.textContent = "已命中";
      el.compareAsnPlace.textContent = `AS${asnData.asn}${asnData.org ? ` · ${asnData.org}` : ""}`;
      el.compareAsnDetail.textContent = asnData.network ? `网络段 ${asnData.network}` : (IS_DEMO ? "公共 IP API 返回" : "ASN 库命中");
    } else if (IS_DEMO) {
      el.compareAsnState.textContent = "未返回";
      el.compareAsnPlace.textContent = "—";
      el.compareAsnDetail.textContent = "公共 IP API 未返回 ASN 信息。";
    } else {
      el.compareAsnState.textContent = state.health && state.health.databases && state.health.databases.asn && state.health.databases.asn.ready ? "未命中" : "未配置";
      el.compareAsnPlace.textContent = "—";
      el.compareAsnDetail.textContent = "配置 data/maxmind-asn.mmdb 后显示 ASN / 网络段信息。";
    }
  }

  function renderResult(data) {
    state.current = data;
    const cls = data.ip_class || { code: "public", label: "公网地址", description: "", is_public: true };
    const special = !cls.is_public;
    const specialMarks = {
      private: "LAN", link_local: "LL", loopback: "LOOP", cgnat: "CGNAT",
      documentation: "DOC", multicast: "MC", broadcast: "BC", reserved: "RSV",
      benchmarking: "BENCH", unique_local: "ULA", nat64: "NAT64", discard: "DROP",
      unspecified: "NONE"
    };

    el.flag.textContent = data.country_code || (special ? (specialMarks[cls.code] || "SYS") : "🌐");
    el.resultIp.textContent = data.ip || "—";
    el.resultType.textContent = [
      data.type || "IP",
      data.mapped_from ? "IPv4 映射" : "",
      data.input_ip ? `原输入 ${data.input_ip}` : ""
    ].filter(Boolean).join(" · ");
    el.ipClassBadge.hidden = false;
    el.ipClassBadge.textContent = cls.label || "地址类型";
    el.ipClassBadge.classList.toggle("warn", special);
    el.countryCode.textContent = data.country_code || (special ? "SPECIAL" : "—");
    el.countryCode.hidden = false;

    el.mappedNote.hidden = !data.mapped_from;
    el.mappedNote.textContent = data.mapped_from ? `输入的 ${data.mapped_from} 是 IPv4 映射 IPv6 地址，已按 IPv4 查询。` : "";

    el.specialNote.hidden = !special;
    el.specialNote.textContent = special
      ? `${cls.label}：${cls.description || "该地址不对应公网地理位置"}。不参与公网归属地查询。`
      : "";

    el.locationPath.hidden = special;
    if (!special) {
      el.country.textContent = data.country || "未知";
      el.continent.textContent = data.continent || "—";
      el.region.textContent = data.region || "未知";
      el.regionCode.textContent = data.region_code || "—";
      el.city.textContent = data.city || "未知";
      el.postal.textContent = data.postal ? `邮编 ${data.postal}` : "—";
    }

    const lat = Number(data.latitude);
    const lon = Number(data.longitude);
    el.coords.textContent = !special && Number.isFinite(lat) && Number.isFinite(lon) && data.city
      ? `${lat.toFixed(4)}, ${lon.toFixed(4)}`
      : "—";

    const zone = data.timezone || {};
    el.timezone.textContent = zone.id ? `${zone.id}${zone.utc ? ` · ${zone.utc}` : ""}` : "—";

    const source = data.source || {};
    el.sourcePill.textContent = source.label || "—";
    el.sourceReason.textContent = source.reason || "—";
    el.primarySource.textContent = sourcePlace(source);
    el.accuracyRadius.textContent = typeof data.accuracy_radius === "number"
      ? `±${data.accuracy_radius} km`
      : "—";
    el.conflictNote.hidden = !source.conflict;

    const connection = data.connection || {};
    el.asn.textContent = connection.asn || "—";
    el.isp.textContent = connection.isp || connection.as_org || "—";
    el.network.textContent = connection.network || "—";
    el.classType.textContent = cls.is_public ? "公网地址" : `${cls.label}（非公网）`;

    el.resultSource.innerHTML = `<i></i>${escapeHTML(source.label || "本地库")}`;
    el.queryTime.textContent = new Date().toLocaleString("zh-CN", {
      hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
    });
    renderComparison(data);
    showState("data");
  }

  /* ===== CIDR ===== */

  function renderCIDR(data) {
    state.current = data;
    el.resultGrid.hidden = true;
    el.cidrCard.hidden = false;
    el.batchResultSection.hidden = true;
    el.cidrTitle.textContent = data.cidr || "—";
    el.cidrNetwork.textContent = data.network || "—";
    el.cidrRange.textContent = data.first && data.last ? `${data.first} – ${data.last}` : "—";
    el.cidrCount.textContent = formatCount(data.address_count);
    el.cidrUsable.textContent = formatCount(data.usable_count);
    const notes = [`IPv${data.version} /${data.prefix}`];
    if (data.broadcast) notes.push(`广播地址 ${data.broadcast}`);
    const cls = data.ip_class;
    if (cls) notes.push(`网段类型：${cls.label}${cls.is_public ? "" : "（非公网）"}`);
    notes.push("样本取自首/中/尾可用地址");
    el.cidrNote.textContent = `${notes.join("；")}。`;

    const samples = Array.isArray(data.samples) ? data.samples : [];
    if (!samples.length) {
      el.cidrSamples.innerHTML = '<tr><td colspan="4">没有样本结果</td></tr>';
    } else {
      el.cidrSamples.innerHTML = samples.map(sample => {
        const place = sample.success
          ? ([sample.country, sample.region, sample.city].filter(Boolean).join(" / ") || (sample.ip_class && sample.ip_class.label) || "—")
          : "查询失败";
        const provinceCity = sample.success ? ([sample.region, sample.city].filter(Boolean).join(" / ") || "—") : (sample.message || "—");
        const source = sample.success && sample.source ? sample.source.label : "—";
        return `<tr>
          <td class="cell-strong">${escapeHTML(sample.ip || "—")}</td>
          <td>${escapeHTML(sample.success ? (sample.country || (sample.ip_class && sample.ip_class.label) || "—") : "—")}</td>
          <td>${escapeHTML(provinceCity)}</td>
          <td>${escapeHTML(source)}</td>
        </tr>`;
      }).join("");
    }
  }

  /* ===== 批量查询 ===== */

  function showBatchPanel(show) {
    el.batchPanel.hidden = !show;
    el.toggleBatch.setAttribute("aria-expanded", String(show));
    if (show) el.batchInput.focus();
  }

  function setBatchError(message) {
    if (!message) {
      el.batchError.hidden = true;
      el.batchError.textContent = "";
      return;
    }
    el.batchError.hidden = false;
    el.batchError.textContent = message;
  }

  function parseBatchInput(text) {
    const items = String(text || "").split(/[\s,，]+/).map(item => item.trim()).filter(Boolean);
    return [...new Set(items)];
  }

  function joinPlace(item) {
    if (!item || !item.success) return "—";
    if (item.kind === "cidr") return `CIDR /${item.prefix} · ${formatCount(item.address_count)} 个地址`;
    const place = [item.country, item.region, item.city].filter(Boolean).join(" · ");
    if (place) return place;
    if (item.ip_class && item.ip_class.label) return item.ip_class.label;
    return item.country_code || "未知";
  }

  function joinNetwork(connection) {
    if (!connection) return "—";
    const asn = connection.asn || "";
    const isp = connection.isp || connection.as_org || "";
    return [asn, isp].filter(Boolean).join(" · ") || "—";
  }

  function renderBatch(data) {
    state.batchResults = Array.isArray(data.results) ? data.results : [];
    state.batchMeta = data;
    el.resultGrid.hidden = true;
    el.cidrCard.hidden = true;
    el.batchResultSection.hidden = false;
    el.batchSummary.textContent = `共 ${data.total || state.batchResults.length} 条，成功 ${data.ok || 0}，失败 ${data.failed || 0}。`;
    if (!state.batchResults.length) {
      el.batchTbody.innerHTML = '<tr><td colspan="5">没有结果</td></tr>';
      return;
    }
    el.batchTbody.innerHTML = state.batchResults.map(item => {
      if (!item || item.success === false) {
        return `<tr>
          <td>${escapeHTML(item && item.input || "—")}</td>
          <td>—</td>
          <td class="cell-error">失败：${escapeHTML(item && item.message || "未知错误")}</td>
          <td>—</td>
          <td>—</td>
        </tr>`;
      }
      const input = item.input || item.ip || item.cidr || "—";
      const type = item.kind === "cidr" ? `CIDR /${item.prefix}` : (item.type || "IP");
      const source = item.source && item.source.label ? item.source.label : "—";
      return `<tr>
        <td>${escapeHTML(input)}</td>
        <td>${escapeHTML(type)}</td>
        <td>${escapeHTML(joinPlace(item))}</td>
        <td>${escapeHTML(source)}</td>
        <td>${escapeHTML(joinNetwork(item.connection))}</td>
      </tr>`;
    }).join("");
  }

  async function runBatch(text) {
    const items = parseBatchInput(text);
    if (!items.length) {
      setBatchError("请至少输入一个 IP 或 CIDR。");
      return;
    }
    if (items.length > 200) {
      setBatchError("一次最多查询 200 条，请减少输入。");
      return;
    }
    if (state.activeController) state.activeController.abort();
    const seq = ++state.batchSeq;
    const controller = new AbortController();
    state.activeController = controller;
    setBatchError("");
    el.runBatch.disabled = true;
    el.runBatch.textContent = "查询中…";
    el.resultGrid.hidden = true;
    el.cidrCard.hidden = true;
    el.batchResultSection.hidden = false;
    el.batchSummary.textContent = `正在查询 ${items.length} 条…`;
    el.batchTbody.innerHTML = '<tr><td colspan="5">查询中…</td></tr>';
    try {
      const data = await fetchJSON("/api/lookup-batch", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inputs: items })
      });
      if (seq !== state.batchSeq) return;
      renderBatch(data);
    } catch (error) {
      if (error && error.name === "AbortError") return;
      if (seq !== state.batchSeq) return;
      setBatchError(error && error.message ? error.message : "批量查询失败。");
      el.batchTbody.innerHTML = '<tr><td colspan="5" class="cell-error">批量查询失败</td></tr>';
    } finally {
      if (seq === state.batchSeq) {
        el.runBatch.disabled = false;
        el.runBatch.textContent = "批量查询";
      }
    }
  }

  /* ===== 历史记录 ===== */

  function loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(item => item && typeof item.ip === "string" && item.ip)
        .map(item => ({
          ip: item.ip,
          country: item.country || "",
          region: item.region || "",
          city: item.city || "",
          country_code: item.country_code || "",
          source: item.source || "",
          type: item.type || "IP",
          ts: item.ts || Date.now(),
          pinned: Boolean(item.pinned)
        }))
        .slice(0, MAX_HISTORY);
    } catch (error) {
      return [];
    }
  }

  function saveHistory() {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history)); } catch (error) {}
  }

  function sortHistory() {
    state.history.sort((a, b) => (Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))) || (b.ts || 0) - (a.ts || 0));
  }

  function addHistory(data) {
    const existing = state.history.find(item => item.ip === data.ip);
    const item = {
      ip: data.ip,
      country: data.country || "",
      region: data.region || "",
      city: data.city || "",
      country_code: data.country_code || "",
      source: (data.source && data.source.label) || "",
      type: data.type || "IP",
      ts: Date.now(),
      pinned: Boolean(existing && existing.pinned)
    };
    state.history = [item, ...state.history.filter(old => old.ip !== item.ip)];
    sortHistory();
    state.history = state.history.slice(0, MAX_HISTORY);
    saveHistory();
    renderHistory();
  }

  function renderHistory() {
    if (!state.history.length) {
      el.historyList.innerHTML = '<div class="history-empty">还没有记录。查询完成后会自动保存在当前浏览器，最多保留 30 条。</div>';
      return;
    }
    sortHistory();
    el.historyList.innerHTML = state.history.map(item => {
      const place = [item.country, item.region, item.city].filter(Boolean).join(" · ") || "未知归属地";
      const source = item.source ? ` · ${item.source}` : "";
      const time = item.ts ? new Date(item.ts).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
      return `<div class="history-row${item.pinned ? " pinned" : ""}" data-ip="${escapeHTML(item.ip)}">
        <button class="history-main" type="button" data-action="open" data-ip="${escapeHTML(item.ip)}">
          <span class="history-primary"><span class="history-flag">${escapeHTML(item.country_code || "—")}</span><span class="history-ip">${escapeHTML(item.ip)}</span>${item.pinned ? '<span class="history-pin">置顶</span>' : ""}</span>
          <span class="history-place">${escapeHTML(place + source)}</span>
          <time class="history-time">${escapeHTML(time)}</time>
        </button>
        <span class="history-actions">
          <button type="button" data-action="copy" data-ip="${escapeHTML(item.ip)}">复制</button>
          <button type="button" data-action="pin" data-ip="${escapeHTML(item.ip)}">${item.pinned ? "取消置顶" : "置顶"}</button>
          <button type="button" data-action="delete" data-ip="${escapeHTML(item.ip)}">删除</button>
        </span>
      </div>`;
    }).join("");
  }

  /* ===== 查询入口 ===== */

  function updateURL(ip) {
    try {
      const url = new URL(window.location.href);
      if (ip) url.searchParams.set("ip", ip);
      else url.searchParams.delete("ip");
      window.history.replaceState(null, "", `${url.pathname}${url.search ? url.search : ""}${url.hash || ""}`);
    } catch (error) {}
  }

  async function runLookup(raw) {
    const input = normalizeInput(raw);
    if (looksLikeBatch(input)) {
      showBatchPanel(true);
      el.batchInput.value = input;
      return runBatch(input);
    }

    if (state.activeController) state.activeController.abort();
    showBatchPanel(false);
    const seq = ++state.lookupSeq;
    const controller = new AbortController();
    state.activeController = controller;
    state.lastQuery = input;
    if (input) el.input.value = input;
    else el.input.value = "";
    updateClearButton();
    setSingleView();
    showState("loading");
    setResultSource(IS_DEMO ? "公共 IP API 解析中…" : "本地库解析中…");

    try {
      const query = input
        ? `/api/lookup?ip=${encodeURIComponent(input)}`
        : "/api/lookup?refresh=1";
      const data = await fetchJSON(query, { signal: controller.signal });
      if (seq !== state.lookupSeq) return;
      if (data.kind === "cidr") {
        renderCIDR(data);
        updateURL(data.cidr);
        return;
      }
      if (!input) {
        el.input.value = data.ip;
        updateClearButton();
        state.lastQuery = data.ip;
      }
      renderResult(data);
      addHistory(data);
      updateURL(data.ip);
    } catch (error) {
      if (error && error.name === "AbortError") return;
      if (seq !== state.lookupSeq) return;
      if (!error || error.status !== 400) setAPIState("error", IS_DEMO ? "PUBLIC API ERROR" : "LOCAL DB ERROR");
      setResultSource("查询失败");
      showError(error && error.message ? error.message : (IS_DEMO ? "查询失败，请检查网络后重试。" : "查询失败，请检查本地服务后重试。"));
    }
  }

  /* ===== 复制与导出 ===== */

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (copyError) { ok = false; }
      area.remove();
      return ok;
    }
  }

  function feedback(button, text) {
    const original = button.textContent;
    button.textContent = text;
    window.setTimeout(() => { button.textContent = original; }, 1500);
  }

  function downloadFile(filename, content, contentType) {
    const blob = new Blob([content], { type: contentType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function csvCell(value) {
    return `"${String(value ?? "").replace(/"/g, '""')}"`;
  }

  function exportCSV() {
    const rows = state.batchResults;
    if (!rows.length) return;
    const header = ["输入", "类型", "成功", "国家/地区", "省", "城市", "来源", "ASN", "运营商/组织", "网络段", "说明"];
    const lines = [header.map(csvCell).join(",")];
    for (const item of rows) {
      if (item.success === false) {
        lines.push([item.input || "", "", "否", "", "", "", "", "", "", "", item.message || "查询失败"].map(csvCell).join(","));
        continue;
      }
      const connection = item.connection || {};
      const type = item.kind === "cidr" ? `CIDR /${item.prefix}` : (item.type || "IP");
      const note = item.kind === "cidr" ? `网段 ${item.address_count} 个地址，可用 ${item.usable_count} 个` : "";
      lines.push([
        item.input || item.ip || item.cidr || "",
        type,
        "是",
        item.country || "",
        item.region || "",
        item.city || "",
        (item.source && item.source.label) || "",
        connection.asn || "",
        connection.isp || connection.as_org || "",
        connection.network || "",
        note
      ].map(csvCell).join(","));
    }
    downloadFile(`ip-atlas-batch-${new Date().toISOString().slice(0, 10)}.csv`, `\uFEFF${lines.join("\r\n")}`, "text/csv;charset=utf-8");
  }

  function exportJSON() {
    if (!state.batchResults.length) return;
    const payload = {
      generated_at: (state.batchMeta && state.batchMeta.generated_at) || new Date().toISOString(),
      total: state.batchMeta && state.batchMeta.total || state.batchResults.length,
      ok: state.batchMeta && state.batchMeta.ok || 0,
      failed: state.batchMeta && state.batchMeta.failed || 0,
      results: state.batchResults
    };
    downloadFile(`ip-atlas-batch-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload, null, 2), "application/json;charset=utf-8");
  }

  /* ===== 事件绑定 ===== */

  el.form.addEventListener("submit", event => {
    event.preventDefault();
    runLookup(el.input.value);
  });

  el.input.addEventListener("input", updateClearButton);
  el.input.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      el.input.value = "";
      updateClearButton();
      el.input.focus();
    }
  });

  el.clearInput.addEventListener("click", () => {
    el.input.value = "";
    updateClearButton();
    el.input.focus();
  });

  $$(".quick-row [data-ip]").forEach(button => {
    button.addEventListener("click", () => runLookup(button.dataset.ip));
  });

  el.selfIp.addEventListener("click", () => {
    el.input.value = "";
    updateClearButton();
    runLookup("");
  });

  el.retryBtn.addEventListener("click", () => {
    if (state.lastQuery) runLookup(state.lastQuery);
    else el.input.focus();
  });

  el.toggleBatch.addEventListener("click", () => {
    const show = el.batchPanel.hidden;
    showBatchPanel(show);
    if (show) setBatchError("");
  });

  el.closeBatch.addEventListener("click", () => showBatchPanel(false));

  el.batchExample.addEventListener("click", () => {
    el.batchInput.value = "223.5.5.5\n8.8.8.8\n192.168.1.1\n2400:3200::1\n223.5.5.0/24";
    setBatchError("");
    el.batchInput.focus();
  });

  el.runBatch.addEventListener("click", () => runBatch(el.batchInput.value));

  el.batchInput.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      runBatch(el.batchInput.value);
    }
  });

  el.copyJson.addEventListener("click", async () => {
    if (!state.current) return;
    const ok = await copyText(JSON.stringify(state.current, null, 2));
    feedback(el.copyJson, ok ? "已复制" : "复制失败");
  });

  el.cidrCopyJson.addEventListener("click", async () => {
    if (!state.current || state.current.kind !== "cidr") return;
    const ok = await copyText(JSON.stringify(state.current, null, 2));
    feedback(el.cidrCopyJson, ok ? "已复制" : "复制失败");
  });

  el.copyLink.addEventListener("click", async () => {
    if (!state.current) return;
    const value = state.current.kind === "cidr" ? state.current.cidr : state.current.ip;
    if (!value) return;
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("ip", value);
    const ok = await copyText(url.toString());
    feedback(el.copyLink, ok ? "链接已复制" : "复制失败");
  });

  el.clearHistory.addEventListener("click", () => {
    if (!state.history.length) return;
    if (!window.confirm("清空当前浏览器里的查询记录？")) return;
    state.history = [];
    saveHistory();
    renderHistory();
  });

  el.historyList.addEventListener("click", async event => {
    const actionEl = event.target.closest("[data-action]");
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const ip = actionEl.dataset.ip;
    if (!ip) return;
    if (action === "open") {
      runLookup(ip);
    } else if (action === "copy") {
      const ok = await copyText(ip);
      feedback(actionEl, ok ? "已复制" : "失败");
    } else if (action === "pin") {
      const item = state.history.find(entry => entry.ip === ip);
      if (item) {
        item.pinned = !item.pinned;
        saveHistory();
        renderHistory();
      }
    } else if (action === "delete") {
      state.history = state.history.filter(entry => entry.ip !== ip);
      saveHistory();
      renderHistory();
    }
  });

  el.exportCsv.addEventListener("click", exportCSV);
  el.exportJson.addEventListener("click", exportJSON);

  document.addEventListener("keydown", event => {
    if (event.key === "/" && document.activeElement !== el.input && document.activeElement !== el.batchInput && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      el.input.focus();
    }
  });

  /* ===== 初始化 ===== */

  renderHistory();
  updateClearButton();
  loadHealth();

  const presetIP = new URLSearchParams(window.location.search).get("ip");
  if (presetIP) runLookup(presetIP);
  else el.input.focus();
})();