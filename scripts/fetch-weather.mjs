import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const OUT_PATH = "data/live-weather.json";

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
    risk: String(row.health_risk || aqhiRiskLabel(num)).trim(),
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

function readPrevious() {
  try {
    return JSON.parse(readFileSync(OUT_PATH, "utf-8"));
  } catch {
    return null;
  }
}

async function main() {
  const prev = readPrevious();
  const today = todayHK();

  const [rhrRes, fndRes, warnRes, aqhiJsonRes, aqhiRssRes] = await Promise.allSettled([
    fetchJson(HKO_RHRREAD),
    fetchJson(HKO_FND),
    fetchJson(HKO_WARNSUM),
    fetchJson(EPD_AQHI_JSON),
    fetchText(EPD_AQHI_RSS),
  ]);

  let temperature = prev?.temperature ?? null;
  let kwunTongTemp = prev?.kwun_tong_temperature ?? null;
  let humidity = prev?.humidity ?? null;
  let uv = prev?.uv ?? null;
  let obsUpdatedAt = prev?.observation_updated_at ?? null;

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

  let forecast3 = prev?.forecast_3day ?? [];
  let forecastUpdatedAt = prev?.forecast_updated_at ?? null;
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

  let warnings = prev?.warnings ?? [];
  if (warnRes.status === "fulfilled" && warnRes.value && typeof warnRes.value === "object") {
    warnings = Object.values(warnRes.value)
      .filter((w) => w && typeof w === "object" && w.name)
      .map((w) => ({
        name: String(w.type ? `${w.name}（${w.type}）` : w.name),
        code: String(w.code || ""),
        issueTime: String(w.issueTime || ""),
      }));
  }

  let aqhi = prev?.aqhi ?? null;
  if (aqhiJsonRes.status === "fulfilled") {
    const parsed = parseAqhiFromJson(aqhiJsonRes.value);
    if (parsed) aqhi = parsed;
  }
  if ((!aqhi || aqhiJsonRes.status !== "fulfilled") && aqhiRssRes.status === "fulfilled") {
    const parsed = parseAqhiFromRss(aqhiRssRes.value);
    if (parsed) aqhi = parsed;
  }

  const next = {
    date: today,
    temperature,
    kwun_tong_temperature: kwunTongTemp,
    humidity,
    uv,
    condition: forecast3[0]?.text || prev?.condition || "",
    aqhi,
    warnings,
    forecast_3day: forecast3,
    observation_updated_at: obsUpdatedAt,
    forecast_updated_at: forecastUpdatedAt,
    fetched_at: new Date().toISOString(),
  };

  // Avoid noisy commits if data hasn't changed (compare without fetched_at)
  const stripTime = (obj) => {
    if (!obj) return "";
    const { fetched_at: _omit, ...rest } = obj;
    return JSON.stringify(rest);
  };

  if (stripTime(prev) === stripTime(next)) {
    console.log("No weather or AQHI change; skipping file write.");
    return;
  }

  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, JSON.stringify(next, null, 2) + "\n", "utf-8");
  console.log(`Updated ${OUT_PATH}: temp=${temperature}°C, hum=${humidity}%, aqhi=${aqhi?.value ?? "—"}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
