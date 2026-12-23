(function () {
  const REPO_OWNER = "henma8888";
  const REPO_NAME = "daily-dash";
  const REPO_BRANCH = "main";
  const DATA_BASE = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/data`;
  const GH_API_BASE = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents`;
  const GH_TOKEN_KEY = "dd-gh-token";
  const PUBLISHED_CACHE_PREFIX = "dd-published-cache:";
  const PUBLISHED_CACHE_TTL_MS = 10 * 60 * 1000;
  const WEATHER_ARCHIVE_KEY = "dd-weather-archive-v1";
  const MAX_LOCAL_WEATHER_DAYS = 60;

  const HKO_RHRREAD = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc";
  const HKO_FND = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=fnd&lang=tc";
  const HKO_WARNSUM = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=tc";
  const EPD_AQHI_JSON = "https://dashboard.data.gov.hk/api/aqhi-individual?format=json";

  const BOTS = {
    news: { file: "news", label: "新聞bot", page: "index.html" },
  };
  // Clinic sidebar embeds this page. 「開瀏覽器」 leaves that frame for the public site.
  const PAGES_URL = "https://henma8888.github.io/daily-dash/";

  const HEADINGS = {
    weather: "天氣",
    aqhi: "空氣質素",
    aqhi_kwun_tong: "觀塘空氣質素",
    flu: "流感",
    medical: "醫療",
    hk_news: "本地新聞",
    world_news: "國際新聞",
    trending: "熱話／文化",
    news: "新聞",
  };

  function pagesHref(date) {
    const u = new URL(PAGES_URL);
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) u.searchParams.set("date", date);
    return u.href;
  }

  function selectedDate() {
    const input = document.getElementById("date-picker");
    if (input && /^\d{4}-\d{2}-\d{2}$/.test(input.value)) return input.value;
    const q = qs("date");
    if (q && /^\d{4}-\d{2}-\d{2}$/.test(q)) return q;
    return todayHK();
  }

  function wireOpenBrowser(date) {
    const a = document.getElementById("open-browser");
    if (!a) return;
    const applyHref = () => {
      a.href = pagesHref(date || selectedDate());
    };
    applyHref();
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    if (a.dataset.wired === "1") return;
    a.dataset.wired = "1";
    a.addEventListener("click", (e) => {
      const url = pagesHref(selectedDate());
      a.href = url;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      let opened = null;
      try {
        opened = window.open(url, "_blank");
      } catch (err) {
        opened = null;
      }
      if (opened) {
        e.preventDefault();
        try { opened.opener = null; } catch (err) {}
      }
    });
  }

  function todayHK() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Hong_Kong",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }

  function formatTimeHK(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("zh-HK", {
      timeZone: "Asia/Hong_Kong",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  }

  /** Move a YYYY-MM-DD calendar date by whole days. Independent of the browser zone. */
  function shiftDate(iso, days) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!m || !Number.isFinite(days)) return null;
    const utc = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
    const y = utc.getUTCFullYear();
    const mo = String(utc.getUTCMonth() + 1).padStart(2, "0");
    const d = String(utc.getUTCDate()).padStart(2, "0");
    return y + "-" + mo + "-" + d;
  }

  function dayDiff(baseIso, targetIso) {
    const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(baseIso || ""));
    const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(targetIso || ""));
    if (!b || !t) return null;
    const bu = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
    const tu = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
    return Math.round((tu - bu) / 86400000);
  }

  function goToDate(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return;
    const u = new URL(location.href);
    if (u.searchParams.get("date") === date) return;
    u.searchParams.set("date", date);
    location.assign(u.href);
  }

  function qs(name) {
    return new URLSearchParams(location.search).get(name);
  }

  function setDateParam(date) {
    const u = new URL(location.href);
    u.searchParams.set("date", date);
    history.replaceState(null, "", u);
  }

  function readPublishedCache(date) {
    try {
      const raw = localStorage.getItem(PUBLISHED_CACHE_PREFIX + date);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || !obj.data || Date.now() - Number(obj.savedAt || 0) > PUBLISHED_CACHE_TTL_MS) {
        localStorage.removeItem(PUBLISHED_CACHE_PREFIX + date);
        return null;
      }
      return obj.data;
    } catch (e) {
      return null;
    }
  }

  function writePublishedCache(date, data) {
    try {
      localStorage.setItem(PUBLISHED_CACHE_PREFIX + date, JSON.stringify({ savedAt: Date.now(), data }));
    } catch (e) {}
  }

  async function loadJson(botKey, date) {
    const cached = readPublishedCache(date);
    if (cached) return cached;
    const name = BOTS[botKey].file;
    const file = `${name}-${date}.json`;
    const bust = `?t=${Math.floor(Date.now() / 60000)}`;
    const urls = [`${DATA_BASE}/${file}${bust}`, `data/${file}${bust}`];
    let lastErr;
    for (const url of urls) {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`找不到 ${file}`);
        return await res.json();
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error(`找不到 ${file}`);
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function stripMd(s) {
    return String(s == null ? "" : s)
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, "$1")
      .replace(/\*\*/g, "")
      .replace(/`/g, "");
  }

  function normalizeUnits(s) {
    return String(s)
      .replace(/\u00a0/g, " ")
      .replace(/℃/g, "°C")
      .replace(/％/g, "%");
  }

  function plain(s) {
    return normalizeUnits(stripMd(s)).replace(/\s+/g, " ").trim();
  }

  function parseTableRows(md) {
    const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
    const rows = [];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim().startsWith("|")) continue;
      if (i + 1 >= lines.length || !/^\s*\|?\s*:?-/.test(lines[i + 1])) continue;
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i]
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
        if (cells.length >= 2) {
          rows.push({ label: cells[0], value: cells.slice(1).join(" | ") });
        }
        i++;
      }
      i--;
    }
    return rows;
  }

  function findSection(data, re) {
    return (data.sections || []).find((s) => re.test(String(s.heading || "")));
  }

  function shortNote(s, max) {
    const t = plain(s).split(/[；;。，,]/)[0].trim();
    if (!t) return "";
    return t.length > max ? t.slice(0, max - 1) + "…" : t;
  }

  function formatMeasure(raw) {
    if (raw == null || raw === "") return null;
    const text = String(raw).trim();
    if (/[–\-—~～]/.test(text)) return text.replace(/\s+/g, "");
    const n = Number(text);
    if (!Number.isFinite(n)) return text;
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
  }

  /** Observatory temperature: prefer 氣溫 / 天文台, skip 最高 and 最低. */
  function firstTemp(text) {
    const src = plain(text);
    const re = /(\d+(?:\.\d+)?)\s*°\s*C/gi;
    const hits = [];
    let m;
    while ((m = re.exec(src))) {
      const pre = src.slice(Math.max(0, m.index - 8), m.index);
      let score = 0;
      if (/氣溫/.test(pre)) score += 5;
      if (/天文台/.test(pre)) score += 3;
      if (/現時|實況/.test(pre)) score += 2;
      if (/觀塘/.test(pre) && !/氣溫|天文台/.test(pre)) score -= 2;
      if (/最高/.test(pre)) score -= 6;
      if (/最低/.test(pre)) score -= 6;
      if (/預測|展望/.test(pre)) score -= 3;
      hits.push({ n: m[1], score, idx: m.index });
    }
    if (!hits.length) return null;
    hits.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return hits[0].n;
  }

  function firstHumidity(text) {
    const src = plain(text);
    const at = src.search(/濕度/);
    if (at < 0) return null;
    const scope = src.slice(at, at + 28);
    const range = scope.match(/(\d+(?:\.\d+)?)\s*[–\-—~～]\s*(\d+(?:\.\d+)?)\s*%/);
    if (range) return range[1] + "–" + range[2];
    const single = scope.match(/(\d+(?:\.\d+)?)\s*%/);
    return single ? single[1] : null;
  }

  function clampAqhi(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 1 || n > 12) return null;
    return n;
  }

  /** 觀塘 AQHI index. Ignores band ranges (1–3 / 4–6) and years. */
  function aqhiNumber(text) {
    let src = plain(text);
    src = src.replace(/\d+\s*[–\-—~～至]\s*\d+/g, " ");
    src = src.replace(/\b20\d{2}\b/g, " ");
    const plus = src.match(/(?:AQHI|觀塘)[^0-9]{0,30}(\d{1,2})\s*\+/i);
    if (plus) {
      const n = clampAqhi(plus[1]);
      if (n) return { n, plus: true };
    }
    const anchored = src.match(/(?:AQHI|觀塘)[^0-9]{0,30}(\d{1,2})/i);
    if (anchored) {
      const n = clampAqhi(anchored[1]);
      if (n) return { n, plus: false };
    }
    const lead = src.match(/^\s*(\d{1,2})\s*(\+)?/);
    if (lead) {
      const n = clampAqhi(lead[1]);
      if (n) return { n, plus: Boolean(lead[2]) };
    }
    return null;
  }

  function aqhiBand(n) {
    if (n == null || !Number.isFinite(n)) return { key: "unknown", label: "—" };
    if (n <= 3) return { key: "low", label: "低" };
    if (n <= 6) return { key: "mid", label: "中" };
    return { key: "high", label: "高" };
  }

  function normalizeAqhiRisk(raw, n) {
    const s = String(raw || "").trim();
    const lower = s.toLowerCase();
    if (lower === "low" || s === "低") return "低";
    if (lower === "moderate" || s === "中") return "中";
    if (lower === "high" || s === "高") return "高";
    if (lower === "very high" || s === "甚高") return "甚高";
    if (lower === "serious" || s === "嚴重") return "嚴重";
    if (n != null && Number.isFinite(n)) {
      if (n <= 3) return "低";
      if (n <= 6) return "中";
      if (n <= 7) return "高";
      if (n <= 10) return "甚高";
      return "嚴重";
    }
    return "";
  }

  function optionalFields(data) {
    const f = data && data.fields && typeof data.fields === "object" ? data.fields : null;
    if (!f) return {};
    const out = {};
    const temp = f.temperature != null ? f.temperature : f.temp;
    const humidity = f.humidity != null ? f.humidity : f.rh;
    const aqhi = f.aqhi != null ? f.aqhi : f.aqhi_kwun_tong;
    if (temp != null && temp !== "") out.temp = formatMeasure(String(temp).replace(/°\s*C/gi, ""));
    if (humidity != null && humidity !== "") out.humidity = formatMeasure(String(humidity).replace(/%/g, ""));
    if (aqhi != null && aqhi !== "") {
      const text = String(aqhi);
      const plus = /\+/.test(text);
      const n = clampAqhi(text.replace(/[^\d.]/g, ""));
      if (n) out.aqhi = { n, plus };
    }
    return out;
  }

  function extractMetrics(data) {
    const empty = {
      temp: null,
      humidity: null,
      condition: "",
      aqhi: null,
      aqhiDetail: "",
      band: aqhiBand(null),
      warnings: [],
      sourceNote: "",
    };
    if (!data) return empty;

    const weather = findSection(data, /weather|天氣/i);
    const aqhiSec = findSection(data, /aqhi|空氣/i);
    const weatherRows = weather ? parseTableRows(weather.body) : [];
    const aqhiRows = aqhiSec ? parseTableRows(aqhiSec.body) : [];

    let temp = null;
    const tempRows = weatherRows
      .map((r, idx) => {
        const label = plain(r.label);
        const value = plain(r.value);
        const blob = label + " " + value;
        let score = 0;
        if (/氣溫/.test(label)) score += 6;
        else if (/氣溫/.test(value)) score += 4;
        if (/°\s*C/i.test(blob)) score += 1;
        if (/實況|現時/.test(blob)) score += 2;
        if (/預測|展望|風|來源|日期/.test(label) && !/氣溫/.test(label)) score -= 5;
        return { blob, score, idx };
      })
      .filter((r) => r.score > 0 && /°\s*C/i.test(r.blob))
      .sort((a, b) => b.score - a.score || a.idx - b.idx);
    if (tempRows.length) temp = firstTemp(tempRows[0].blob);
    if (!temp && weather) temp = firstTemp(weather.body);
    if (!temp && data.summary) temp = firstTemp(data.summary);

    let humidity = null;
    const humidRows = weatherRows.filter((r) => /濕度/.test(plain(r.label) + " " + plain(r.value)));
    const humidBlob = humidRows.map((r) => plain(r.label) + " " + plain(r.value)).join(" ");
    if (humidBlob) humidity = firstHumidity(humidBlob);
    if (!humidity && weather) humidity = firstHumidity(weather.body);
    if (!humidity && data.summary) humidity = firstHumidity(data.summary);

    const sky =
      weatherRows.find((r) => /^天氣/.test(plain(r.label))) ||
      weatherRows.find((r) => /今日天氣|今日預測|天氣概況|概況/.test(plain(r.label)));
    const condition = sky ? shortNote(sky.value, 42) : "";

    let aqhi = null;
    let aqhiDetail = "";
    const aqhiRanked = aqhiRows
      .map((r, idx) => {
        const label = plain(r.label);
        const value = plain(r.value);
        let score = 0;
        if (/觀塘/.test(label)) score += 5;
        if (/AQHI/i.test(label)) score += 3;
        if (/觀塘/.test(value)) score += 1;
        if (/分級|其他|預報|忠告|來源|預測/.test(label)) score -= 6;
        return { label, value, score, idx };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score || a.idx - b.idx);
    if (aqhiRanked.length) {
      const row = aqhiRanked[0];
      aqhi = aqhiNumber(row.label + " " + row.value);
      const paren = row.value.match(/（([^）]+)）/);
      if (paren) aqhiDetail = shortNote(paren[1], 24);
    }
    if (!aqhi && aqhiSec) aqhi = aqhiNumber(aqhiSec.body);
    if (!aqhi && data.summary) aqhi = aqhiNumber(data.summary);

    const override = optionalFields(data);
    if (override.temp) temp = override.temp;
    if (override.humidity) humidity = override.humidity;
    if (override.aqhi) aqhi = override.aqhi;

    const band = aqhiBand(aqhi ? aqhi.n : null);
    return {
      temp: formatMeasure(temp),
      humidity: formatMeasure(humidity),
      condition,
      aqhi,
      aqhiDetail,
      band,
      warnings: [],
      sourceNote: "",
    };
  }

  // ---------- Live Weather & Kwun Tong AQHI Fetcher ----------

  async function fetchJsonSafe(url, timeoutMs) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || 8000) : null;
    try {
      const res = await fetch(url, {
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function loadCachedLiveWeatherFile() {
    const bust = `?t=${Math.floor(Date.now() / 60000)}`;
    const urls = [`${DATA_BASE}/live-weather.json${bust}`, `data/live-weather.json${bust}`];
    for (const url of urls) {
      const json = await fetchJsonSafe(url, 6000);
      if (json && typeof json === "object") return json;
    }
    return null;
  }

  function parseHkoForecastDate(yyyymmdd) {
    const s = String(yyyymmdd || "");
    if (!/^\d{8}$/.test(s)) return "";
    return s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);
  }

  function parseAqhiFromDirectApi(rows) {
    if (!Array.isArray(rows)) return null;
    const hit = rows.find((item) => /觀塘|Kwun Tong/i.test(String((item && (item.station || item.Station)) || "")));
    if (!hit) return null;
    const raw = String(hit.aqhi != null ? hit.aqhi : hit.AQHI || "").trim();
    const plus = raw.indexOf("+") >= 0;
    const n = clampAqhi(raw.replace(/[^\d.]/g, ""));
    if (!n) return null;
    return {
      n,
      plus,
      risk: normalizeAqhiRisk(hit.health_risk, n),
      publishedAt: String(hit.publish_date || hit.dateTime || "").trim(),
    };
  }

  async function fetchLiveWeather() {
    const today = todayHK();
    const [rhr, fnd, warn, directAqhiRaw, fileSnap] = await Promise.all([
      fetchJsonSafe(HKO_RHRREAD, 8000),
      fetchJsonSafe(HKO_FND, 8000),
      fetchJsonSafe(HKO_WARNSUM, 8000),
      fetchJsonSafe(EPD_AQHI_JSON, 6000),
      loadCachedLiveWeatherFile(),
    ]);

    let temp = null;
    let kwunTongTemp = null;
    let humidity = null;
    let uvNote = "";
    let updatedAt = "";
    let liveSources = [];

    if (rhr && typeof rhr === "object") {
      const temps = rhr.temperature && Array.isArray(rhr.temperature.data) ? rhr.temperature.data : [];
      const hko = temps.find((d) => /香港天文台/.test(String(d.place || ""))) || temps[0];
      const kt = temps.find((d) => /觀塘/.test(String(d.place || "")));
      if (hko && hko.value != null) temp = formatMeasure(hko.value);
      if (kt && kt.value != null) kwunTongTemp = formatMeasure(kt.value);
      const hum = rhr.humidity && Array.isArray(rhr.humidity.data) ? rhr.humidity.data[0] : null;
      if (hum && hum.value != null) humidity = formatMeasure(hum.value);
      const uv = rhr.uvindex && Array.isArray(rhr.uvindex.data) ? rhr.uvindex.data[0] : null;
      if (uv && uv.value != null) uvNote = `紫外線 ${uv.value}${uv.desc ? "（" + uv.desc + "）" : ""}`;
      if (rhr.updateTime) updatedAt = rhr.updateTime;
      liveSources.push("天文台即時");
    } else if (fileSnap) {
      if (fileSnap.temperature != null) temp = formatMeasure(fileSnap.temperature);
      if (fileSnap.kwun_tong_temperature != null) kwunTongTemp = formatMeasure(fileSnap.kwun_tong_temperature);
      if (fileSnap.humidity != null) humidity = formatMeasure(fileSnap.humidity);
      if (fileSnap.uv && fileSnap.uv.value != null) {
        uvNote = `紫外線 ${fileSnap.uv.value}${fileSnap.uv.desc ? "（" + fileSnap.uv.desc + "）" : ""}`;
      }
      if (fileSnap.observation_updated_at) updatedAt = fileSnap.observation_updated_at;
      liveSources.push("天文台定時");
    }

    let forecast = [];
    if (fnd && Array.isArray(fnd.weatherForecast) && fnd.weatherForecast.length) {
      forecast = fnd.weatherForecast
        .slice(0, 3)
        .map((d) => {
          const iso = parseHkoForecastDate(d.forecastDate);
          const diff = dayDiff(today, iso);
          const label = diff === 0 ? "今日" : diff === 1 ? "明日" : diff === 2 ? "後日" : String(d.week || "");
          return normalizeForecastDay({
            date: iso,
            label,
            high: d.forecastMaxtemp && d.forecastMaxtemp.value,
            low: d.forecastMintemp && d.forecastMintemp.value,
            text: d.forecastWeather || "",
          });
        })
        .filter(Boolean);
    } else if (fileSnap && Array.isArray(fileSnap.forecast_3day)) {
      forecast = fileSnap.forecast_3day.map(normalizeForecastDay).filter(Boolean).slice(0, 3);
    }

    let warnings = [];
    if (warn && typeof warn === "object") {
      warnings = Object.values(warn)
        .filter((w) => w && typeof w === "object" && w.name)
        .map((w) => String(w.type ? `${w.name}（${w.type}）` : w.name));
    } else if (fileSnap && Array.isArray(fileSnap.warnings)) {
      warnings = fileSnap.warnings.map((w) => (typeof w === "string" ? w : w && w.name)).filter(Boolean);
    }

    let aqhi = null;
    let aqhiDetail = "";
    const directAqhi = parseAqhiFromDirectApi(directAqhiRaw);
    if (directAqhi) {
      aqhi = { n: directAqhi.n, plus: directAqhi.plus };
      aqhiDetail = directAqhi.risk ? `${directAqhi.risk} · 觀塘` : "觀塘即時";
      liveSources.push("環保署即時");
    } else if (fileSnap && fileSnap.aqhi && fileSnap.aqhi.value != null) {
      const n = clampAqhi(fileSnap.aqhi.value);
      if (n) {
        aqhi = { n, plus: Boolean(fileSnap.aqhi.plus) };
        const t = formatTimeHK(fileSnap.aqhi.published_at || fileSnap.fetched_at);
        aqhiDetail = t ? `觀塘 · ${t}` : "觀塘";
        liveSources.push("環保署定時");
      }
    }

    if (temp == null && humidity == null && aqhi == null && !forecast.length) return null;

    const tempNoteParts = [];
    if (kwunTongTemp != null) tempNoteParts.push(`觀塘 ${kwunTongTemp}°C`);
    else if (forecast[0] && forecast[0].text) tempNoteParts.push(shortNote(forecast[0].text, 18));
    else tempNoteParts.push("香港天文台");

    const humidityNote = uvNote || "相對濕度";
    const timeLabel = formatTimeHK(updatedAt || (fileSnap && fileSnap.fetched_at));
    const sourceNote =
      (liveSources.length ? liveSources.join(" · ") : "即時天氣") +
      (timeLabel ? ` · ${timeLabel} 更新` : "");

    const liveResult = {
      metrics: {
        temp,
        humidity,
        condition: tempNoteParts.join(" · "),
        humidityNote,
        aqhi,
        aqhiDetail,
        band: aqhiBand(aqhi ? aqhi.n : null),
        warnings,
        sourceNote,
        isLive: true,
      },
      forecast,
    };
    saveLocalWeatherSnapshot(today, {
      temperature: temp != null ? Number(temp) : null,
      kwun_tong_temperature: kwunTongTemp != null ? Number(kwunTongTemp) : null,
      humidity: humidity != null ? Number(humidity) : null,
      uv_note: uvNote,
      condition: (forecast[0] && forecast[0].text) || "",
      aqhi: aqhi
        ? {
            value: aqhi.n,
            plus: Boolean(aqhi.plus),
            risk: normalizeAqhiRisk(directAqhi ? directAqhi.risk : fileSnap && fileSnap.aqhi && fileSnap.aqhi.risk, aqhi.n),
            published_at: (directAqhi && directAqhi.publishedAt) || (fileSnap && fileSnap.aqhi && fileSnap.aqhi.published_at) || "",
          }
        : null,
      warnings,
      forecast_3day: forecast,
      observation_updated_at: updatedAt || new Date().toISOString(),
    });
    return liveResult;
  }

  function numMin(a, b) {
    const nums = [a, b].filter((v) => typeof v === "number" && Number.isFinite(v));
    return nums.length ? Math.min(...nums) : null;
  }

  function numMax(a, b) {
    const nums = [a, b].filter((v) => typeof v === "number" && Number.isFinite(v));
    return nums.length ? Math.max(...nums) : null;
  }

  function readLocalWeatherArchiveMap() {
    try {
      const raw = localStorage.getItem(WEATHER_ARCHIVE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveLocalWeatherSnapshot(date, snap) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) || !snap) return;
    try {
      const map = readLocalWeatherArchiveMap();
      const prev = map[date] || {};
      const tVal = typeof snap.temperature === "number" && Number.isFinite(snap.temperature) ? snap.temperature : null;
      const ktVal =
        typeof snap.kwun_tong_temperature === "number" && Number.isFinite(snap.kwun_tong_temperature)
          ? snap.kwun_tong_temperature
          : null;
      const hVal = typeof snap.humidity === "number" && Number.isFinite(snap.humidity) ? snap.humidity : null;

      const prevAqhi = prev.aqhi_max || prev.aqhi || null;
      const curAqhi = snap.aqhi || null;
      const rank = (x) => (x && typeof x.value === "number" ? x.value + (x.plus ? 0.5 : 0) : -1);
      const aqhiMax = rank(curAqhi) >= rank(prevAqhi) ? curAqhi : prevAqhi;

      const warnSet = new Set();
      const warningsSeen = [];
      for (const w of [...(prev.warnings_seen || prev.warnings || []), ...(snap.warnings || [])]) {
        const name = typeof w === "string" ? w.trim() : String((w && w.name) || "").trim();
        if (name && !warnSet.has(name)) {
          warnSet.add(name);
          warningsSeen.push(name);
        }
      }

      map[date] = {
        date,
        temperature: tVal != null ? tVal : (prev.temperature != null ? prev.temperature : null),
        temp_min: numMin(prev.temp_min != null ? prev.temp_min : prev.temperature, tVal),
        temp_max: numMax(prev.temp_max != null ? prev.temp_max : prev.temperature, tVal),
        kwun_tong_temperature: ktVal != null ? ktVal : (prev.kwun_tong_temperature != null ? prev.kwun_tong_temperature : null),
        kwun_tong_temp_min: numMin(prev.kwun_tong_temp_min != null ? prev.kwun_tong_temp_min : prev.kwun_tong_temperature, ktVal),
        kwun_tong_temp_max: numMax(prev.kwun_tong_temp_max != null ? prev.kwun_tong_temp_max : prev.kwun_tong_temperature, ktVal),
        humidity: hVal != null ? hVal : (prev.humidity != null ? prev.humidity : null),
        humidity_min: numMin(prev.humidity_min != null ? prev.humidity_min : prev.humidity, hVal),
        humidity_max: numMax(prev.humidity_max != null ? prev.humidity_max : prev.humidity, hVal),
        uv_note: snap.uv_note || prev.uv_note || "",
        condition: snap.condition || prev.condition || "",
        aqhi: curAqhi || prev.aqhi || null,
        aqhi_max: aqhiMax,
        warnings_seen: warningsSeen,
        forecast_3day: snap.forecast_3day && snap.forecast_3day.length ? snap.forecast_3day : (prev.forecast_3day || []),
        observation_updated_at: snap.observation_updated_at || prev.observation_updated_at || new Date().toISOString(),
        fetched_at: new Date().toISOString(),
      };

      const keys = Object.keys(map).sort();
      while (keys.length > MAX_LOCAL_WEATHER_DAYS) {
        delete map[keys.shift()];
      }
      localStorage.setItem(WEATHER_ARCHIVE_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function formatRangeOrSingle(minVal, maxVal, fallback) {
    const a = typeof minVal === "number" && Number.isFinite(minVal) ? minVal : null;
    const b = typeof maxVal === "number" && Number.isFinite(maxVal) ? maxVal : null;
    if (a != null && b != null) {
      return a === b ? formatMeasure(a) : `${formatMeasure(a)}–${formatMeasure(b)}`;
    }
    return fallback != null ? formatMeasure(fallback) : null;
  }

  function formatArchivedWeather(record, fromLocal) {
    if (!record || typeof record !== "object") return null;
    const temp = formatRangeOrSingle(record.temp_min, record.temp_max, record.temperature);
    const ktRange = formatRangeOrSingle(record.kwun_tong_temp_min, record.kwun_tong_temp_max, record.kwun_tong_temperature);
    const humidity = formatRangeOrSingle(record.humidity_min, record.humidity_max, record.humidity);

    const bestAqhi = record.aqhi_max || record.aqhi || null;
    let aqhi = null;
    let aqhiDetail = "";
    if (bestAqhi && bestAqhi.value != null) {
      const n = clampAqhi(bestAqhi.value);
      if (n) {
        aqhi = { n, plus: Boolean(bestAqhi.plus) };
        const riskZh = normalizeAqhiRisk(bestAqhi.risk, n);
        const isMax = Boolean(record.aqhi_max && record.aqhi && record.aqhi_max.value > record.aqhi.value);
        aqhiDetail = (riskZh ? `${riskZh} · ` : "") + (isMax ? "觀塘當日最高" : "觀塘當日紀錄");
      }
    }

    const rawWarns = Array.isArray(record.warnings_seen) && record.warnings_seen.length
      ? record.warnings_seen
      : (Array.isArray(record.warnings) ? record.warnings : []);
    const warnings = rawWarns
      .map((w) => (typeof w === "string" ? w : w && w.name))
      .filter(Boolean);

    const forecast = Array.isArray(record.forecast_3day)
      ? record.forecast_3day.map(normalizeForecastDay).filter(Boolean).slice(0, 3)
      : [];

    if (temp == null && humidity == null && aqhi == null && !forecast.length) return null;

    const uvObj = record.uv_max || record.uv || null;
    const uvNote = record.uv_note
      || (uvObj && uvObj.value != null ? `最高紫外線 ${uvObj.value}${uvObj.desc ? "（" + uvObj.desc + "）" : ""}` : "");

    const tempNote = ktRange
      ? `觀塘 ${ktRange}°C`
      : (record.condition ? shortNote(record.condition, 18) : "天文台當日紀錄");
    const timeLabel = formatTimeHK(record.observation_updated_at || record.fetched_at);
    const prefix = fromLocal ? "本機已存當日天氣紀錄" : "天文台・環保署當日紀錄";
    const sourceNote = timeLabel ? `${prefix}（最後更新 ${timeLabel}）` : prefix;

    return {
      fromLocal: Boolean(fromLocal),
      metrics: {
        temp,
        humidity,
        condition: tempNote,
        humidityNote: uvNote || "當日相對濕度",
        aqhi,
        aqhiDetail,
        band: aqhiBand(aqhi ? aqhi.n : null),
        warnings,
        sourceNote,
        isLive: false,
      },
      forecast,
    };
  }

  async function loadWeatherArchive(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return null;
    const file = `weather-${date}.json`;
    const bust = `?t=${Math.floor(Date.now() / 300000)}`;
    const urls = [`${DATA_BASE}/${file}${bust}`, `data/${file}${bust}`];
    for (const url of urls) {
      const json = await fetchJsonSafe(url, 6000);
      if (json && typeof json === "object") {
        const formatted = formatArchivedWeather(json, false);
        if (formatted) return formatted;
      }
    }
    const localMap = readLocalWeatherArchiveMap();
    if (localMap[date]) {
      return formatArchivedWeather(localMap[date], true);
    }
    return null;
  }

  function hasNewsWeather(newsData) {
    if (!newsData) return false;
    const m = extractMetrics(newsData);
    return m.temp != null || m.humidity != null || m.aqhi != null;
  }

  function mergeLiveWithFallback(live, newsData) {
    const fromNews = newsData ? extractMetrics(newsData) : null;
    const forecastNews = newsData ? extractForecast(newsData) : [];
    if (!live) {
      return {
        metrics: fromNews,
        forecast: forecastNews,
      };
    }
    const m = { ...live.metrics };
    if (m.temp == null && fromNews && fromNews.temp != null) m.temp = fromNews.temp;
    if (m.humidity == null && fromNews && fromNews.humidity != null) m.humidity = fromNews.humidity;
    if (m.aqhi == null && fromNews && fromNews.aqhi != null) {
      m.aqhi = fromNews.aqhi;
      m.band = fromNews.band;
      m.aqhiDetail = fromNews.aqhiDetail || "取自新聞 JSON";
    }
    const forecast = live.forecast && live.forecast.length ? live.forecast : forecastNews;
    return { metrics: m, forecast };
  }

  function metricCard(opts) {
    const missing = opts.value == null || opts.value === "";
    const valueHtml = missing
      ? `<span class="metric-missing">—</span>`
      : `${escapeHtml(opts.value)}${opts.unit ? `<span class="metric-unit">${escapeHtml(opts.unit)}</span>` : ""}${
          opts.badge ? `<span class="metric-badge">${escapeHtml(opts.badge)}</span>` : ""
        }`;
    const compact = !missing && String(opts.value).length > 3 ? " compact" : "";
    return `
      <article class="metric ${opts.className || ""}"${opts.level ? ` data-level="${escapeHtml(opts.level)}"` : ""}>
        <h2 class="metric-label">${escapeHtml(opts.label)}</h2>
        <p class="metric-value${compact}" aria-label="${escapeHtml(opts.aria)}">${valueHtml}</p>
        <p class="metric-note">${opts.note ? escapeHtml(opts.note) : ""}</p>
      </article>`;
  }

  function renderMetricsBlock(m) {
    if (!m) return "";
    const aqhiText = m.aqhi ? String(m.aqhi.n) + (m.aqhi.plus ? "+" : "") : null;
    const aqhiClass = m.aqhi ? "metric-aqhi aqhi-" + m.band.key : "metric-aqhi";
    const aqhiNote = m.aqhiDetail || (m.aqhi ? "觀塘" : "未有觀塘 AQHI");
    const warningsHtml =
      m.warnings && m.warnings.length
        ? `<div class="warning-pills" aria-label="生效天氣警告">${m.warnings
            .map((w) => `<span class="warning-pill">⚠ ${escapeHtml(w)}</span>`)
            .join("")}</div>`
        : "";
    const liveBar = m.sourceNote
      ? `<div class="live-bar"><span class="live-status"><span class="live-dot${m.isLive ? "" : " is-fallback"}"></span>${escapeHtml(m.sourceNote)}</span></div>`
      : "";
    return `
      <section class="metrics" aria-label="天氣同空氣質素">
        ${metricCard({
          className: "metric-temp",
          label: "氣溫",
          value: m.temp,
          unit: m.temp ? "°C" : "",
          note: m.condition || (m.temp ? "天文台" : "未有氣溫"),
          aria: m.temp ? "氣溫 " + m.temp + " 度" : "未有氣溫",
        })}
        ${metricCard({
          className: "metric-humidity",
          label: "濕度",
          value: m.humidity,
          unit: m.humidity ? "%" : "",
          note: m.humidity ? (m.humidityNote || "相對濕度") : "未有濕度",
          aria: m.humidity ? "相對濕度 " + m.humidity + " %" : "未有濕度",
        })}
        ${metricCard({
          className: aqhiClass,
          level: m.band.key,
          label: "觀塘 AQHI",
          value: aqhiText,
          badge: m.aqhi ? m.band.label : "",
          note: aqhiNote,
          aria: m.aqhi ? "觀塘空氣質素指數 " + aqhiText + "，" + m.band.label : "未有觀塘空氣質素指數",
        })}
      </section>
      ${warningsHtml}
      ${liveBar}`;
  }

  function renderWeatherArea(metrics, forecast) {
    const el = document.getElementById("weather-area");
    if (!el) return;
    if (!metrics && (!forecast || !forecast.length)) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = `${renderMetricsBlock(metrics)}${renderForecast(forecast)}`;
  }

  /** Lightweight markdown: tables, bold, links, line breaks */
  function renderBody(md) {
    if (!md) return "";
    const lines = String(md).replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim().startsWith("|") && i + 1 < lines.length && /^\s*\|?\s*:?-/.test(lines[i + 1])) {
        const rows = [];
        while (i < lines.length && lines[i].trim().startsWith("|")) {
          rows.push(lines[i]);
          i++;
        }
        out.push(tableHtml(rows));
        continue;
      }
      out.push(inlineHtml(line) + (i < lines.length - 1 ? "<br>" : ""));
      i++;
    }
    return out.join("\n");
  }

  function tableHtml(rows) {
    if (rows.length < 2) return escapeHtml(rows.join("\n"));
    const parse = (r) =>
      r
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim());
    const head = parse(rows[0]);
    const bodyRows = rows.slice(2).map(parse);
    let html = "<table><thead><tr>";
    head.forEach((h) => (html += `<th>${inlineHtml(h)}</th>`));
    html += "</tr></thead><tbody>";
    bodyRows.forEach((cells) => {
      html += "<tr>";
      cells.forEach((c) => {
        const marker = isChangeMarker(c) ? ' class="chg-cell"' : "";
        html += `<td${marker}>${inlineHtml(c)}</td>`;
      });
      html += "</tr>";
    });
    html += "</tbody></table>";
    return html;
  }

  /** A cell whose whole value is a day-over-day marker, not 「來源」 or 「（日常）」. */
  function isChangeMarker(raw) {
    const t = String(raw || "")
      .trim()
      .replace(/\*\*/g, "")
      .replace(/[【】]/g, "");
    return t === "新增" || t === "更新";
  }

  function changeBadge(kind) {
    const isNew = kind === "new";
    const label = isNew ? "新增" : "更新";
    return `<span class="dd-badge ${isNew ? "dd-badge-new" : "dd-badge-upd"}">${label}</span>`;
  }

  /** **新增** / **更新** and 【新增】 / 【更新】 only. Plain 「新增」 in a sentence stays text. */
  function applyChangeBadges(html) {
    return String(html)
      .replace(/<strong>\s*新增\s*<\/strong>/g, changeBadge("new"))
      .replace(/<strong>\s*更新\s*<\/strong>/g, changeBadge("upd"))
      .replace(/\*\*\s*新增\s*\*\*/g, changeBadge("new"))
      .replace(/\*\*\s*更新\s*\*\*/g, changeBadge("upd"))
      .replace(/【新增】/g, changeBadge("new"))
      .replace(/【更新】/g, changeBadge("upd"));
  }

  function inlineHtml(s) {
    let t = escapeHtml(s);
    t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    t = applyChangeBadges(t);
    return t;
  }

  function headingLabel(heading) {
    const key = String(heading || "").trim();
    if (HEADINGS[key]) return HEADINGS[key];
    return key.replace(/_/g, " ");
  }

  const WEEKDAYS_ZH = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

  function weekdayFromIso(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!m) return "";
    const utc = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (Number.isNaN(utc.getTime())) return "";
    return WEEKDAYS_ZH[utc.getUTCDay()];
  }

  function clipText(s, max) {
    const t = plain(s);
    if (!t || t.length <= max) return t;
    return t.slice(0, max - 1) + "…";
  }

  /** Parse a supplied temperature. Missing or non-numeric values stay empty. */
  function parseTempNumber(raw) {
    if (raw == null || raw === "") return null;
    if (typeof raw === "boolean") return null;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw) || raw < -20 || raw > 50) return null;
      return Math.round(raw * 10) / 10;
    }
    const text = normalizeUnits(String(raw)).trim();
    if (!text || text === "—" || text === "-" || /^n\/?a$/i.test(text) || /未有|不適用/.test(text)) return null;
    const m = text.match(/-?\d+(?:\.\d+)?/);
    if (!m) return null;
    const n = Number(m[0]);
    if (!Number.isFinite(n) || n < -20 || n > 50) return null;
    return Math.round(n * 10) / 10;
  }

  function formatTemp(n) {
    if (n == null) return null;
    return Number.isInteger(n) ? String(n) : String(n);
  }

  function normalizeForecastDay(item) {
    if (!item || typeof item !== "object") return null;
    const date = /^\d{4}-\d{2}-\d{2}$/.exec(String(item.date || "")) ? String(item.date) : "";
    const rawLabel = plain(item.label || "");
    const label = rawLabel && !/^\d{4}-\d{2}-\d{2}$/.test(rawLabel)
      ? clipText(rawLabel, 8)
      : weekdayFromIso(date || rawLabel);
    const high = parseTempNumber(item.high);
    const low = parseTempNumber(item.low);
    const text = clipText(item.text || item.summary || "", 24);
    if (!label || (high == null && low == null && !text)) return null;
    return { date, label, high, low, text };
  }

  function forecastFromStructured(data) {
    const raw = data && data.forecast_3day;
    if (!Array.isArray(raw) || !raw.length) return [];
    return raw.map(normalizeForecastDay).filter(Boolean).slice(0, 3);
  }

  function splitTableLine(line) {
    return String(line)
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
  }

  /** Optional fallback: a sections item headed forecast_3day with a markdown table. */
  function forecastFromSection(data) {
    const sec = (data.sections || []).find((s) => /^forecast_3day$/i.test(String(s.heading || "").trim()));
    if (!sec || !sec.body) return [];
    const lines = String(sec.body).replace(/\r\n/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim().startsWith("|")) continue;
      if (i + 1 >= lines.length || !/^\s*\|?\s*:?-/.test(lines[i + 1])) continue;
      const head = splitTableLine(lines[i]).map((h) => plain(h));
      const idx = (re) => head.findIndex((h) => re.test(h));
      const dayIdx = idx(/日子|日期|date|label|星期/i);
      const highIdx = idx(/最高|high/i);
      const lowIdx = idx(/最低|low/i);
      const textIdx = idx(/概況|天氣|text|說明|預測/i);
      if (highIdx < 0 && lowIdx < 0) continue;
      const days = [];
      for (let r = i + 2; r < lines.length && lines[r].trim().startsWith("|"); r++) {
        const cells = splitTableLine(lines[r]);
        const dayCell = dayIdx >= 0 ? plain(cells[dayIdx] || "") : "";
        const iso = /^\d{4}-\d{2}-\d{2}$/.test(dayCell) ? dayCell : "";
        days.push(
          normalizeForecastDay({
            date: iso,
            label: iso ? "" : dayCell,
            high: highIdx >= 0 ? cells[highIdx] : null,
            low: lowIdx >= 0 ? cells[lowIdx] : null,
            text: textIdx >= 0 ? cells[textIdx] : "",
          })
        );
      }
      return days.filter(Boolean).slice(0, 3);
    }
    return [];
  }

  function extractForecast(data) {
    if (!data || typeof data !== "object") return [];
    if (Array.isArray(data.forecast_3day)) return forecastFromStructured(data);
    return forecastFromSection(data);
  }

  function renderForecast(days) {
    if (!days || !days.length) return "";
    const cells = days
      .map((d) => {
        const high = d.high == null ? "—" : escapeHtml(formatTemp(d.high)) + "°";
        const low = d.low == null ? "—" : escapeHtml(formatTemp(d.low)) + "°";
        const highSpoken = d.high == null ? "未有" : formatTemp(d.high) + "度";
        const lowSpoken = d.low == null ? "未有" : formatTemp(d.low) + "度";
        const text = d.text
          ? `<p class="forecast-text">${escapeHtml(d.text)}</p>`
          : "";
        return `
      <article class="forecast-day">
        <h3 class="forecast-label">${escapeHtml(d.label)}</h3>
        <p class="forecast-temps" aria-label="${escapeHtml(d.label)} 最高 ${escapeHtml(highSpoken)}，最低 ${escapeHtml(lowSpoken)}"><span class="forecast-high">${high}</span><span class="forecast-sep">/</span><span class="forecast-low">${low}</span></p>
        ${text}
      </article>`;
      })
      .join("");
    return `<section class="forecast" aria-label="三日天氣預測">${cells}</section>`;
  }

  function renderReport(data, mount, options) {
    const el = document.getElementById(mount);
    if (!el) return;
    const opts = options || {};
    if (!data) {
      el.innerHTML = `<div class="empty">呢日未有新聞摘要。</div>`;
      return;
    }
    const forecast = extractForecast(data);
    if (opts.includeWeather !== false) {
      renderWeatherArea(extractMetrics(data), forecast);
    }
    const sections = (data.sections || [])
      .filter((s) => !(forecast.length && /^forecast_3day$/i.test(String(s.heading || "").trim())))
      .map(
        (s) => `
      <div class="section">
        <h3>${escapeHtml(headingLabel(s.heading || ""))}</h3>
        <div class="body">${renderBody(s.body || "")}</div>
      </div>`
      )
      .join("");
    const links = (data.links || [])
      .map((l) => {
        if (typeof l === "string") return `<a href="${escapeHtml(l)}" target="_blank" rel="noopener noreferrer">${escapeHtml(l)}</a>`;
        return `<a href="${escapeHtml(l.url || "#")}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label || l.url || "連結")}</a>`;
      })
      .join("");
    el.innerHTML = `
      <article class="panel">
        <h2>${escapeHtml(data.title || "")}</h2>
        <p class="meta">${escapeHtml(data.bot || "")} · ${escapeHtml(data.date || "")}</p>
        <p class="summary">${applyChangeBadges(escapeHtml(data.summary || ""))}</p>
        ${sections}
        ${links ? `<div class="links">${links}</div>` : ""}
      </article>`;
  }

  // ---------- Manual Upload & Direct GitHub Publish ----------

  let localUploadSerial = 0;
  let manualToolsBound = false;
  let currentLiveWeather = null;
  let currentArchivedWeather = null;
  const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

  function getGithubToken() {
    try {
      return (localStorage.getItem(GH_TOKEN_KEY) || "").trim();
    } catch (e) {
      return "";
    }
  }

  function saveGithubToken(token) {
    try {
      const clean = String(token || "").trim();
      if (clean) localStorage.setItem(GH_TOKEN_KEY, clean);
      else localStorage.removeItem(GH_TOKEN_KEY);
      return true;
    } catch (e) {
      return false;
    }
  }

  function updateTokenUi() {
    const token = getGithubToken();
    const stateEl = document.getElementById("gh-token-state");
    const inputEl = document.getElementById("gh-token-input");
    if (stateEl) stateEl.textContent = token ? "已設定 Token" : "未設定 Token";
    if (inputEl && !token) inputEl.value = "";
  }

  function setTokenStatus(msg, kind) {
    const el = document.getElementById("gh-token-status");
    if (!el) return;
    el.classList.toggle("is-ok", kind === "ok");
    el.classList.toggle("is-err", kind === "err");
    el.textContent = msg || "";
  }

  function utf8ToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
    }
    return btoa(binary);
  }

  async function publishNewsToGitHub(data, token) {
    const date = data.date;
    const filePath = `data/news-${date}.json`;
    const apiUrl = `${GH_API_BASE}/${filePath}`;
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    };

    // 1. Check if file already exists to get its SHA (required for updates)
    let sha = null;
    const checkRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(REPO_BRANCH)}`, {
      method: "GET",
      headers,
      cache: "no-store",
    });
    if (checkRes.ok) {
      const existing = await checkRes.json();
      sha = existing && existing.sha ? existing.sha : null;
    } else if (checkRes.status === 401) {
      throw new Error("GitHub Token 無效或已過期，請重新設定 Token。");
    } else if (checkRes.status === 403) {
      throw new Error("權限不足：請確認 Token 已開啟 daily-dash 嘅 Contents (Read and write)。");
    } else if (checkRes.status !== 404) {
      throw new Error(`讀取 GitHub 檔案失敗（HTTP ${checkRes.status}）。`);
    }

    // 2. Upload formatted JSON via Contents API
    const prettyJson = JSON.stringify(data, null, 2) + "\n";
    const body = {
      message: `${sha ? "update" : "add"} news-${date}.json via dashboard`,
      content: utf8ToBase64(prettyJson),
      branch: REPO_BRANCH,
    };
    if (sha) body.sha = sha;

    const putRes = await fetch(apiUrl, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!putRes.ok) {
      if (putRes.status === 401) throw new Error("GitHub Token 無效或已過期。");
      if (putRes.status === 403) throw new Error("權限不足：請確認 Token 已開啟 Contents: Read and write。");
      if (putRes.status === 409) throw new Error("檔案版本剛被更新，請再撳一次「直接發佈到網站」。");
      let detail = "";
      try {
        const errObj = await putRes.json();
        detail = errObj && errObj.message ? `（${errObj.message}）` : "";
      } catch (e) {}
      throw new Error(`發佈失敗（HTTP ${putRes.status}）${detail}`);
    }
    return { filePath, updated: Boolean(sha) };
  }

  function validateNewsJson(data) {
    const errors = [];
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return ["最外層要係一個物件，同 data/news-YYYY-MM-DD.json 一樣。"];
    }
    if (typeof data.date === "string") data.date = data.date.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data.date || ""))) {
      errors.push("要有 date，格式 YYYY-MM-DD。");
    }
    const hasContent =
      typeof data.title === "string" ||
      typeof data.summary === "string" ||
      Array.isArray(data.sections) ||
      Array.isArray(data.forecast_3day);
    if (!hasContent) errors.push("要有 title、summary、sections 或 forecast_3day。");
    if (data.sections != null && !Array.isArray(data.sections)) errors.push("sections 要係陣列。");
    if (Array.isArray(data.sections)) {
      data.sections.forEach((s, i) => {
        const n = i + 1;
        if (!s || typeof s !== "object" || Array.isArray(s)) {
          errors.push("sections 第 " + n + " 項要係物件。");
        } else if (s.heading == null && s.body == null) {
          errors.push("sections 第 " + n + " 項要有 heading 或 body。");
        }
      });
    }
    if (data.forecast_3day != null && !Array.isArray(data.forecast_3day)) {
      errors.push("forecast_3day 要係陣列。");
    }
    if (Array.isArray(data.forecast_3day)) {
      data.forecast_3day.forEach((d, i) => {
        if (!d || typeof d !== "object" || Array.isArray(d)) {
          errors.push("forecast_3day 第 " + (i + 1) + " 項要係物件。");
        }
      });
    }
    if (data.links != null && !Array.isArray(data.links)) errors.push("links 要係陣列。");
    if (Array.isArray(data.links)) {
      data.links.forEach((l, i) => {
        const ok = typeof l === "string" || (l && typeof l === "object" && !Array.isArray(l));
        if (!ok) errors.push("links 第 " + (i + 1) + " 項要係網址或者 {label, url}。");
      });
    }
    if (data.fields != null && (typeof data.fields !== "object" || Array.isArray(data.fields))) {
      errors.push("fields 要係物件。");
    }
    return errors;
  }

  /** Accepts raw JSON or AI markdown-fenced ```json ... ``` blocks. */
  function parseNewsText(text) {
    let src = String(text || "").replace(/^\uFEFF/, "").trim();
    if (!src) return { error: "未有內容。" };
    const fenced = src.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced) src = fenced[1].trim();
    let data;
    try {
      data = JSON.parse(src);
    } catch (e) {
      return { error: "呢段唔係有效 JSON（請檢查引號或逗號）。" };
    }
    const errors = validateNewsJson(data);
    if (errors.length) return { error: errors.join("") };
    return { data };
  }

  function setUploadStatus(message, kind) {
    const status = document.getElementById("upload-status");
    if (!status) return;
    status.classList.toggle("is-ok", kind === "ok");
    status.classList.toggle("is-err", kind === "err");
    status.textContent = message || "";
  }

  function showLocalNews(data, detail, published) {
    try {
      const isToday = data.date === todayHK();
      if (isToday && currentLiveWeather) {
        const merged = mergeLiveWithFallback(currentLiveWeather, data);
        renderWeatherArea(merged.metrics, merged.forecast);
        renderReport(data, "report", { includeWeather: false });
      } else if (!isToday && currentArchivedWeather && !hasNewsWeather(data)) {
        const merged = mergeLiveWithFallback(currentArchivedWeather, data);
        renderWeatherArea(merged.metrics, merged.forecast);
        renderReport(data, "report", { includeWeather: false });
      } else {
        renderReport(data, "report", { includeWeather: true });
      }
    } catch (e) {
      setUploadStatus("顯示唔到呢份 JSON。", "err");
      return;
    }
    localUploadSerial += 1;
    const day = data.date || "新聞";
    const banner = document.getElementById("upload-banner");
    const text = document.getElementById("upload-banner-text");
    if (published) {
      if (banner) banner.hidden = true;
      setDateParam(day);
      const picker = document.getElementById("date-picker");
      if (picker) picker.value = day;
      const meta = document.getElementById("page-meta");
      if (meta) meta.textContent = `日期：${day}（香港時間）`;
      setUploadStatus(detail || `已發佈 ${day} 至 GitHub！`, "ok");
      const reportEl = document.getElementById("report");
      if (reportEl && reportEl.scrollIntoView) reportEl.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (text) {
      text.textContent =
        "而家預覽你貼上嘅 " +
        day +
        "（只喺呢個瀏覽器，未發佈到 GitHub）。確認無誤可以撳下面「直接發佈到網站」。";
    }
    if (banner) banner.hidden = false;
    setUploadStatus(detail || "已預覽 " + day + "（未發佈）。", "ok");
    if (banner && banner.scrollIntoView) banner.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function readFileText(file) {
    return new Promise((resolve, reject) => {
      if (!file) {
        reject(new Error("未有檔案。"));
        return;
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        reject(new Error("檔案太大（上限 2MB）。"));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("讀唔到個檔。"));
      reader.readAsText(file, "UTF-8");
    });
  }

  async function ingestFile(file) {
    const name = file && file.name ? file.name : "檔案";
    try {
      const text = await readFileText(file);
      const box = document.getElementById("upload-paste");
      if (box) {
        box.value = text;
        box.removeAttribute("aria-invalid");
      }
      const parsed = parseNewsText(text);
      if (parsed.error) {
        setUploadStatus(name + "：" + parsed.error, "err");
        return;
      }
      showLocalNews(parsed.data, "已讀取 " + name + "（" + parsed.data.date + "），撳「直接發佈到網站」即可更新。", false);
    } catch (e) {
      setUploadStatus(e && e.message ? e.message : "讀唔到個檔。", "err");
    }
  }

  function applyPastedNews() {
    const box = document.getElementById("upload-paste");
    const parsed = parseNewsText(box ? box.value : "");
    if (parsed.error) {
      setUploadStatus(parsed.error, "err");
      if (box) box.setAttribute("aria-invalid", "true");
      return;
    }
    if (box) box.removeAttribute("aria-invalid");
    showLocalNews(parsed.data, "已預覽 " + parsed.data.date + "（未發佈）。", false);
  }

  async function publishPastedNews() {
    const box = document.getElementById("upload-paste");
    const btn = document.getElementById("upload-publish");
    const parsed = parseNewsText(box ? box.value : "");
    if (parsed.error) {
      setUploadStatus(parsed.error, "err");
      if (box) box.setAttribute("aria-invalid", "true");
      return;
    }
    if (box) box.removeAttribute("aria-invalid");

    const token = getGithubToken();
    if (!token) {
      const tokenBox = document.getElementById("gh-token-box");
      if (tokenBox) tokenBox.open = true;
      const tokenInput = document.getElementById("gh-token-input");
      if (tokenInput) tokenInput.focus();
      setUploadStatus("請先喺下面「GitHub 發佈設定」貼上 Token（只需設定一次）。", "err");
      return;
    }

    if (btn) btn.disabled = true;
    setUploadStatus(`發佈緊 data/news-${parsed.data.date}.json…`, "");
    try {
      const result = await publishNewsToGitHub(parsed.data, token);
      writePublishedCache(parsed.data.date, parsed.data);
      const verb = result.updated ? "已更新" : "已新增";
      showLocalNews(
        parsed.data,
        `${verb} ${result.filePath}！所有裝置約 1 分鐘內同步睇到。`,
        true
      );
    } catch (err) {
      setUploadStatus(err && err.message ? err.message : "發佈失敗，請稍後再試。", "err");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function templateText() {
    const code = document.getElementById("json-template-text");
    if (!code) return "";
    return code.textContent.replace(/^\n/, "").replace(/\n$/, "");
  }

  function setTemplateStatus(message, kind) {
    const status = document.getElementById("json-template-status");
    if (!status) return;
    status.classList.toggle("is-ok", kind === "ok");
    status.classList.toggle("is-err", kind === "err");
    status.textContent = message || "";
  }

  function fallbackCopy(text) {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.left = "0";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.focus();
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (err) {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  }

  function copyTemplate() {
    const text = templateText();
    if (!text) {
      setTemplateStatus("搵唔到模版。", "err");
      return;
    }
    const done = (ok) => setTemplateStatus(ok ? "已複製" : "複製失敗，請手動選取下面 JSON。", ok ? "ok" : "err");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => done(true),
        () => done(fallbackCopy(text))
      );
      return;
    }
    done(fallbackCopy(text));
  }

  function bindManualTools() {
    if (manualToolsBound) return;
    const upload = document.getElementById("manual-upload");
    const template = document.getElementById("json-template");
    if (!upload && !template) return;
    manualToolsBound = true;

    const drop = document.getElementById("upload-drop");
    const input = document.getElementById("upload-file");
    const browse = document.getElementById("upload-browse");
    const apply = document.getElementById("upload-apply");
    const publish = document.getElementById("upload-publish");
    const paste = document.getElementById("upload-paste");
    const revert = document.getElementById("upload-revert");
    const copyBtn = document.getElementById("json-template-copy");
    const tokenInput = document.getElementById("gh-token-input");
    const tokenSave = document.getElementById("gh-token-save");
    const tokenClear = document.getElementById("gh-token-clear");

    updateTokenUi();

    if (tokenSave && tokenInput) {
      tokenSave.addEventListener("click", () => {
        const val = tokenInput.value.trim();
        if (!val) {
          setTokenStatus("請先貼上 Token。", "err");
          return;
        }
        if (saveGithubToken(val)) {
          tokenInput.value = "";
          updateTokenUi();
          setTokenStatus("已儲存喺呢部瀏覽器，下次唔使再貼。", "ok");
        } else {
          setTokenStatus("呢部瀏覽器擋住咗本機儲存。", "err");
        }
      });
    }
    if (tokenClear) {
      tokenClear.addEventListener("click", () => {
        saveGithubToken("");
        updateTokenUi();
        setTokenStatus("已清除呢部瀏覽器嘅 Token。", "ok");
      });
    }

    if (browse && input) {
      browse.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        input.click();
      });
    }
    if (drop && input) {
      drop.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        input.click();
      });
    }
    const fileDrag = (e) => {
      const types = e.dataTransfer ? Array.from(e.dataTransfer.types || []) : [];
      return types.indexOf("Files") !== -1;
    };
    if (upload) {
      const markDrag = (on) => {
        upload.classList.toggle("is-dragover", on);
        if (drop) drop.classList.toggle("is-dragover", on);
      };
      ["dragenter", "dragover"].forEach((name) => {
        upload.addEventListener(name, (e) => {
          if (!fileDrag(e)) return;
          e.preventDefault();
          e.stopPropagation();
          markDrag(true);
        });
      });
      upload.addEventListener("dragleave", (e) => {
        if (upload.contains(e.relatedTarget)) return;
        markDrag(false);
      });
      upload.addEventListener("drop", (e) => {
        if (!fileDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        markDrag(false);
        upload.open = true;
        const file = e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) ingestFile(file);
      });
    }
    document.addEventListener("dragover", (e) => {
      if (fileDrag(e)) e.preventDefault();
    });
    document.addEventListener("drop", (e) => {
      if (!fileDrag(e)) return;
      if (upload && upload.contains(e.target)) return;
      e.preventDefault();
    });
    if (input) {
      input.addEventListener("click", (e) => e.stopPropagation());
      input.addEventListener("change", () => {
        const file = input.files && input.files[0];
        input.value = "";
        if (file) ingestFile(file);
      });
    }
    if (apply) apply.addEventListener("click", applyPastedNews);
    if (publish) publish.addEventListener("click", () => { void publishPastedNews(); });
    if (paste) {
      paste.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          applyPastedNews();
        }
      });
    }
    if (revert) revert.addEventListener("click", () => location.reload());
    if (copyBtn) copyBtn.addEventListener("click", copyTemplate);
    try {
      JSON.parse(templateText());
    } catch (e) {
      setTemplateStatus("模版唔係有效 JSON。", "err");
    }
  }

  function wireDatePicker(date) {
    const input = document.getElementById("date-picker");
    if (input) {
      input.value = date;
      input.addEventListener("change", () => {
        if (input.value) goToDate(input.value);
      });
    }
    const prev = document.getElementById("date-prev");
    const next = document.getElementById("date-next");
    const todayBtn = document.getElementById("date-today");
    if (prev) prev.addEventListener("click", () => goToDate(shiftDate(date, -1)));
    if (next) next.addEventListener("click", () => goToDate(shiftDate(date, 1)));
    if (todayBtn) {
      const onToday = date === todayHK();
      todayBtn.classList.toggle("is-today", onToday);
      todayBtn.setAttribute("aria-current", onToday ? "date" : "false");
      todayBtn.addEventListener("click", () => goToDate(todayHK()));
    }
  }

  function renderMissingNews(date, isToday, hasWeather) {
    const report = document.getElementById("report");
    if (!report) return;
    const prevDay = shiftDate(date, -1);
    const note = isToday
      ? "上方天氣已即時更新；今日嘅 AI 新聞摘要未上載。"
      : hasWeather
        ? `上方係 ${escapeHtml(date)} 自動記低嘅天氣；呢日未有 AI 新聞摘要。`
        : `未有 ${escapeHtml(date)} 嘅新聞摘要。`;
    report.innerHTML = `
      <div class="empty">
        <p>${note}</p>
        <div class="empty-actions">
          <button type="button" class="manual-btn manual-btn-primary" id="open-upload-now">上載／發佈新聞 JSON</button>
          ${prevDay ? `<button type="button" class="manual-btn" id="jump-prev-day">睇返前一日（${escapeHtml(prevDay)}）</button>` : ""}
        </div>
      </div>`;
    const openBtn = document.getElementById("open-upload-now");
    if (openBtn) {
      openBtn.addEventListener("click", () => {
        const box = document.getElementById("manual-upload");
        if (box) {
          box.open = true;
          box.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    }
    const prevBtn = document.getElementById("jump-prev-day");
    if (prevBtn && prevDay) {
      prevBtn.addEventListener("click", () => goToDate(prevDay));
    }
  }

  async function initPage(botKey) {
    if (!BOTS[botKey]) botKey = "news";
    bindManualTools();
    const date = qs("date") || todayHK();
    const isToday = date === todayHK();
    const serialAtStart = localUploadSerial;
    wireOpenBrowser(date);
    wireDatePicker(date);
    setDateParam(date);
    const meta = document.getElementById("page-meta");
    if (meta) meta.textContent = `日期：${date}（香港時間）`;

    let newsData = null;

    if (isToday) {
      // Load live weather and today's news in parallel so weather shows up even without a news JSON.
      const livePromise = fetchLiveWeather().then((live) => {
        if (serialAtStart !== localUploadSerial) return;
        currentLiveWeather = live;
        const merged = mergeLiveWithFallback(live, newsData);
        renderWeatherArea(merged.metrics, merged.forecast);
      });

      try {
        newsData = await loadJson(botKey, date);
        if (serialAtStart !== localUploadSerial) return;
        const merged = mergeLiveWithFallback(currentLiveWeather, newsData);
        renderWeatherArea(merged.metrics, merged.forecast);
        renderReport(newsData, "report", { includeWeather: false });
      } catch (e) {
        if (serialAtStart !== localUploadSerial) return;
        renderMissingNews(date, true);
      }

      await livePromise;
      return;
    }

    // Historical date: load daily weather archive (GitHub weather-YYYY-MM-DD.json or local backup) + archived news JSON in parallel.
    const [archiveRes, newsRes] = await Promise.allSettled([
      loadWeatherArchive(date),
      loadJson(botKey, date),
    ]);
    if (serialAtStart !== localUploadSerial) return;

    const archivedWeather = archiveRes.status === "fulfilled" ? archiveRes.value : null;
    currentArchivedWeather = archivedWeather;
    newsData = newsRes.status === "fulfilled" ? newsRes.value : null;

    if (archivedWeather && !archivedWeather.fromLocal) {
      // Official daily archive file exists on GitHub: show it (falling back to newsData for any missing fields).
      const merged = mergeLiveWithFallback(archivedWeather, newsData);
      renderWeatherArea(merged.metrics, merged.forecast);
      if (newsData) renderReport(newsData, "report", { includeWeather: false });
      else renderMissingNews(date, false, true);
      return;
    }

    if (newsData && hasNewsWeather(newsData)) {
      // Legacy news JSON with embedded weather (e.g. older Dec 2026 files): preserve original weather.
      renderReport(newsData, "report", { includeWeather: true });
      return;
    }

    if (archivedWeather) {
      // Browser-saved weather backup when GitHub archive file is not present and news JSON has no weather.
      const merged = mergeLiveWithFallback(archivedWeather, newsData);
      renderWeatherArea(merged.metrics, merged.forecast);
      if (newsData) renderReport(newsData, "report", { includeWeather: false });
      else renderMissingNews(date, false, true);
      return;
    }

    if (newsData) {
      renderReport(newsData, "report", { includeWeather: true });
    } else {
      renderWeatherArea(null, []);
      renderMissingNews(date, false, false);
    }
  }

  function initHome() {
    return initPage("news");
  }

  window.DailyDash = {
    initPage,
    initHome,
    todayHK,
    shiftDate,
    extractMetrics,
    extractForecast,
    renderBody,
    aqhiBand,
    fetchLiveWeather,
  };
})();

(function () {
  var FONT_KEY = "dd-font";
  var THEME_KEY = "dd-theme";
  var FONT_MIN = 14;
  var FONT_MAX = 22;
  var FONT_DEFAULT = 17;
  var FONT_STEP = 1;

  function clampFont(n) {
    n = parseInt(n, 10);
    if (isNaN(n)) n = FONT_DEFAULT;
    return Math.max(FONT_MIN, Math.min(FONT_MAX, n));
  }

  function applyFont(size) {
    size = clampFont(size);
    document.documentElement.style.setProperty("--base-font", size + "px");
    try { localStorage.setItem(FONT_KEY, String(size)); } catch (e) {}
    var minus = document.getElementById("font-minus");
    var plus = document.getElementById("font-plus");
    if (minus) minus.disabled = size <= FONT_MIN;
    if (plus) plus.disabled = size >= FONT_MAX;
    return size;
  }

  function currentFont() {
    var raw = getComputedStyle(document.documentElement).getPropertyValue("--base-font");
    return clampFont(parseInt(raw, 10) || FONT_DEFAULT);
  }

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  function applyTheme(theme) {
    theme = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "light" ? "#f4f7fb" : "#0a1020");
    var btn = document.getElementById("theme-toggle");
    if (btn) {
      var toLight = theme !== "light";
      btn.textContent = toLight ? "淺色" : "深色";
      var action = toLight ? "轉做淺色" : "轉做深色";
      btn.title = action;
      btn.setAttribute("aria-label", action);
    }
    return theme;
  }

  function bindUi() {
    var themeBtn = document.getElementById("theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", function () {
        applyTheme(currentTheme() === "light" ? "dark" : "light");
      });
    }
    var savedTheme = "dark";
    try {
      var stored = localStorage.getItem(THEME_KEY);
      if (stored === "light" || stored === "dark") savedTheme = stored;
    } catch (e) {}
    applyTheme(savedTheme);

    var refresh = document.getElementById("refresh-btn");
    if (refresh) {
      refresh.addEventListener("click", function () { location.reload(); });
    }
    var minus = document.getElementById("font-minus");
    var plus = document.getElementById("font-plus");
    if (minus) {
      minus.addEventListener("click", function () {
        applyFont(currentFont() - FONT_STEP);
      });
    }
    if (plus) {
      plus.addEventListener("click", function () {
        applyFont(currentFont() + FONT_STEP);
      });
    }
    var saved = FONT_DEFAULT;
    try { saved = localStorage.getItem(FONT_KEY); } catch (e) {}
    applyFont(saved != null ? saved : FONT_DEFAULT);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindUi);
  } else {
    bindUi();
  }
})();
