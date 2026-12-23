import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const LIVE_PATH = "data/live-weather.json";

const HKO_RHRREAD = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc";
const HKO_FND = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=fnd&lang=tc";
const HKO_WARNSUM = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=tc";
const EPD_AQHI_JSON = "https://dashboard.data.gov.hk/api/aqhi-individual?format=json";
const EPD_AQHI_RSS = "https://www.aqhi.gov.hk/epd/ddata/html/out/aqhi_ind_rss_ChT.xml";

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { "user-agent": "daily-dash-weather-bot/1.0" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.json();
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { "user-agent": "daily-dash-weather-bot/1.0" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.text();
}

function todayHK() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatHkoDate(yyyymmdd) {
  const s = String(yyyymmdd || "");
  if (!/^\d{8}$/.test(s)) return "";
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

function dayDiff(baseIso, targetIso) {
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIso);
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(targetIso);
  if (!b || !t) return null;
  const bu = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  const tu = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
  return Math.round((tu - bu) / 86400000);
}

function aqhiRiskLabel(n) {
  if (n == null || !Number.isFinite(n)) return "";
  if (n <= 3) return "低";
  if (n <= 6) return "中";
  if (n <= 7) return "高";
  if (n <= 10) return "甚高";
  return "嚴重";
}

function normalizeAqhiRisk(raw, n) {
  const s = String(raw || "").trim();
  const lower = s.toLowerCase();
  if (lower === "low" || s === "低") return "低";
  if (lower === "moderate" || s === "中") return "中";
  if (lower === "high" || s === "高") return "高";
  if (lower === "very high" || s === "甚高") return "甚高";
  if (lower === "serious" || s === "嚴重") return "嚴重";
  return aqhiRiskLabel(n);
}

function parseAqhiFromJson(rows) {
  if (!Array.isArray(rows)) return null;
  const row = rows.find((item) => {
    const station = String(item?.station || item?.Station || "");
    return /觀塘|Kwun Tong/i.test(station);
  });
  if (!row) return null;
  const raw = String(row.aqhi ?? row.AQHI ?? "").trim();
  const plus = raw.includes("+");
  const num = Number(raw.replace(/[^\d.]/g, ""));
  if (!Number.isFinite(num) || num < 1 || num > 12) return null;
  return {
    station: "觀塘",
    value: num,
    plus,
    risk: normalizeAqhiRisk(row.health_risk, num),
    published_at: String(row.publish_date || row.dateTime || "").trim(),
    source_url: EPD_AQHI_JSON,
  };
}

function parseAqhiFromRss(xml) {
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xml))) {
    const block = match[1];
    const title = (block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    const desc = (block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    const pubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || "").trim();
    if (!/觀塘|Kwun Tong/i.test(title + " " + desc)) continue;
    const hit = (title + " " + desc).match(/(?:指數|AQHI|[:：])\s*(\d{1,2})\s*(\+)?/i) || title.match(/(\d{1,2})\s*(\+)?/);
    if (!hit) continue;
    const num = Number(hit[1]);
    if (!Number.isFinite(num) || num < 1 || num > 12) continue;
    return {
      station: "觀塘",
      value: num,
      plus: Boolean(hit[2]),
      risk: aqhiRiskLabel(num),
      published_at: pubDate,
      source_url: EPD_AQHI_RSS,
    };
  }
  return null;
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

function numMin(a, b) {
  const nums = [a, b].filter((v) => typeof v === "number" && Number.isFinite(v));
  return nums.length ? Math.min(...nums) : null;
}

function numMax(a, b) {
  const nums = [a, b].filter((v) => typeof v === "number" && Number.isFinite(v));
  return nums.length ? Math.max(...nums) : null;
}

function aqhiRank(a) {
  if (!a || typeof a.value !== "number" || !Number.isFinite(a.value)) return -1;
  return a.value + (a.plus ? 0.5 : 0);
}

function pickHigherAqhi(prevMax, current) {
  const a = aqhiRank(prevMax);
  const b = aqhiRank(current);
  if (a < 0 && b < 0) return null;
  if (b >= a && current) {
    return {
      station: current.station || "觀塘",
      value: current.value,
      plus: Boolean(current.plus),
      risk: normalizeAqhiRisk(current.risk, current.value),
      published_at: current.published_at || "",
    };
  }
  return {
    station: prevMax.station || "觀塘",
    value: prevMax.value,
    plus: Boolean(prevMax.plus),
    risk: normalizeAqhiRisk(prevMax.risk, prevMax.value),
    published_at: prevMax.published_at || "",
  };
}

function mergeWarningNames(prevList, currentWarnings) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(prevList) ? prevList : []) {
    const name = typeof item === "string" ? item.trim() : String(item?.name || "").trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  for (const item of Array.isArray(currentWarnings) ? currentWarnings : []) {
    const name = typeof item === "string" ? item.trim() : String(item?.name || "").trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

function writeIfChanged(path, nextObj, prevObj) {
  const stripTime = (obj) => {
    if (!obj) return "";
    const { fetched_at: _omit, ...rest } = obj;
    return JSON.stringify(rest);
  };
  if (stripTime(prevObj) === stripTime(nextObj)) {
    return false;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(nextObj, null, 2) + "\n", "utf-8");
  return true;
}

async function main() {
  const today = todayHK();
  const archivePath = `data/weather-${today}.json`;
  const prevLive = readJsonFile(LIVE_PATH);
  const prevDaily = readJsonFile(archivePath);
  const prevSameDay = prevDaily || (prevLive?.date === today ? prevLive : null);

  const [rhrRes, fndRes, warnRes, aqhiJsonRes, aqhiRssRes] = await Promise.allSettled([
    fetchJson(HKO_RHRREAD),
    fetchJson(HKO_FND),
    fetchJson(HKO_WARNSUM),
    fetchJson(EPD_AQHI_JSON),
    fetchText(EPD_AQHI_RSS),
  ]);

  let temperature = prevSameDay?.temperature ?? null;
  let kwunTongTemp = prevSameDay?.kwun_tong_temperature ?? null;
  let humidity = prevSameDay?.humidity ?? null;
  let uv = prevSameDay?.uv ?? null;
  let obsUpdatedAt = prevSameDay?.observation_updated_at ?? null;

  if (rhrRes.status === "fulfilled" && rhrRes.value) {
    const r = rhrRes.value;
    const temps = Array.isArray(r.temperature?.data) ? r.temperature.data : [];
    const hko = temps.find((d) => /香港天文台/.test(String(d.place || ""))) || temps[0];
    const kt = temps.find((d) => /觀塘/.test(String(d.place || "")));
    if (hko && Number.isFinite(Number(hko.value))) temperature = Number(hko.value);
    if (kt && Number.isFinite(Number(kt.value))) kwunTongTemp = Number(kt.value);
    const hum = Array.isArray(r.humidity?.data) ? r.humidity.data[0] : null;
    if (hum && Number.isFinite(Number(hum.value))) humidity = Number(hum.value);
    const uvItem = Array.isArray(r.uvindex?.data) ? r.uvindex.data[0] : null;
    if (uvItem && Number.isFinite(Number(uvItem.value))) {
      uv = { value: Number(uvItem.value), desc: String(uvItem.desc || "").trim(), place: String(uvItem.place || "京士柏") };
    }
    if (r.updateTime) obsUpdatedAt = String(r.updateTime);
  }

  let forecast3 = prevSameDay?.forecast_3day ?? [];
  let forecastUpdatedAt = prevSameDay?.forecast_updated_at ?? null;
  if (fndRes.status === "fulfilled" && fndRes.value && Array.isArray(fndRes.value.weatherForecast)) {
    forecast3 = fndRes.value.weatherForecast.slice(0, 3).map((d) => {
      const iso = formatHkoDate(d.forecastDate);
      const diff = dayDiff(today, iso);
      const label = diff === 0 ? "今日" : diff === 1 ? "明日" : diff === 2 ? "後日" : String(d.week || "");
      return {
        date: iso,
        label,
        high: Number.isFinite(Number(d.forecastMaxtemp?.value)) ? Number(d.forecastMaxtemp.value) : null,
        low: Number.isFinite(Number(d.forecastMintemp?.value)) ? Number(d.forecastMintemp.value) : null,
        text: String(d.forecastWeather || "").replace(/\s+/g, " ").trim(),
      };
    });
    if (fndRes.value.updateTime) forecastUpdatedAt = String(fndRes.value.updateTime);
  }

  let warnings = prevSameDay?.warnings ?? [];
  if (warnRes.status === "fulfilled" && warnRes.value && typeof warnRes.value === "object") {
    warnings = Object.values(warnRes.value)
      .filter((w) => w && typeof w === "object" && w.name)
      .map((w) => ({
        name: String(w.type ? `${w.name}（${w.type}）` : w.name),
        code: String(w.code || ""),
        issueTime: String(w.issueTime || ""),
      }));
  }

  let aqhi = prevSameDay?.aqhi
    ? { ...prevSameDay.aqhi, risk: normalizeAqhiRisk(prevSameDay.aqhi.risk, prevSameDay.aqhi.value) }
    : null;
  if (aqhiJsonRes.status === "fulfilled") {
    const parsed = parseAqhiFromJson(aqhiJsonRes.value);
    if (parsed) aqhi = parsed;
  }
  if ((!aqhi || aqhiJsonRes.status !== "fulfilled") && aqhiRssRes.status === "fulfilled") {
    const parsed = parseAqhiFromRss(aqhiRssRes.value);
    if (parsed) aqhi = parsed;
  }

  const nowIso = new Date().toISOString();
  const nextLive = {
    date: today,
    temperature,
    kwun_tong_temperature: kwunTongTemp,
    humidity,
    uv,
    condition: forecast3[0]?.text || prevSameDay?.condition || "",
    aqhi,
    warnings,
    forecast_3day: forecast3,
    observation_updated_at: obsUpdatedAt,
    forecast_updated_at: forecastUpdatedAt,
    fetched_at: nowIso,
  };

  const prevUvVal = prevDaily?.uv_max?.value ?? prevDaily?.uv?.value ?? null;
  const curUvVal = uv?.value ?? null;
  const uvMax = curUvVal != null && (prevUvVal == null || curUvVal >= prevUvVal) ? uv : (prevDaily?.uv_max ?? prevDaily?.uv ?? null);

  const nextDaily = {
    date: today,
    temperature,
    temp_min: numMin(prevDaily?.temp_min ?? prevDaily?.temperature ?? null, temperature),
    temp_max: numMax(prevDaily?.temp_max ?? prevDaily?.temperature ?? null, temperature),
    kwun_tong_temperature: kwunTongTemp,
    kwun_tong_temp_min: numMin(prevDaily?.kwun_tong_temp_min ?? prevDaily?.kwun_tong_temperature ?? null, kwunTongTemp),
    kwun_tong_temp_max: numMax(prevDaily?.kwun_tong_temp_max ?? prevDaily?.kwun_tong_temperature ?? null, kwunTongTemp),
    humidity,
    humidity_min: numMin(prevDaily?.humidity_min ?? prevDaily?.humidity ?? null, humidity),
    humidity_max: numMax(prevDaily?.humidity_max ?? prevDaily?.humidity ?? null, humidity),
    uv,
    uv_max: uvMax,
    condition: nextLive.condition,
    aqhi,
    aqhi_max: pickHigherAqhi(prevDaily?.aqhi_max ?? prevDaily?.aqhi ?? null, aqhi),
    warnings,
    warnings_seen: mergeWarningNames(prevDaily?.warnings_seen ?? prevDaily?.warnings ?? [], warnings),
    forecast_3day: forecast3.length ? forecast3 : (prevDaily?.forecast_3day ?? []),
    observation_updated_at: obsUpdatedAt,
    forecast_updated_at: forecastUpdatedAt,
    first_recorded_at: prevDaily?.first_recorded_at || nowIso,
    fetched_at: nowIso,
  };

  const liveChanged = writeIfChanged(LIVE_PATH, nextLive, prevLive);
  const dailyChanged = writeIfChanged(archivePath, nextDaily, prevDaily);

  if (!liveChanged && !dailyChanged) {
    console.log("No weather or AQHI change; skipping file write.");
    return;
  }
  console.log(
    `Updated live=${liveChanged} daily(${archivePath})=${dailyChanged}: temp=${temperature}°C (${nextDaily.temp_min}–${nextDaily.temp_max}), hum=${humidity}%, aqhi=${aqhi?.value ?? "—"} (${aqhi?.risk || ""})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
