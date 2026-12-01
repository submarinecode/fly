// AirLabs Schedules API (free plan: 1,000 queries/month, 50 results,
// about 10 hours ahead). Key is FLY_API_KEY or AIRLABS_API_KEY.
// When no key is set, or the 1,000-query monthly budget is nearly gone,
// return clearly labeled EXAMPLE / DEMO rows. Never present those as live.
// Live AirLabs results are cached 60 minutes per airport (in-memory best-effort
// plus CDN). A 30-minute TTL would exceed the 1,000-query month if the board
// stays open. AirLabs is called only on a cache miss for an airport someone views.

import { readFileSync } from "node:fs";

const KEY = process.env.FLY_API_KEY || process.env.AIRLABS_API_KEY || "";
const IATA = /^[A-Z]{3}$/;


const HUBS = [
  ["ATL","US"],["ORD","US"],["DFW","US"],["DEN","US"],["LAX","US"],["JFK","US"],["EWR","US"],["SFO","US"],
  ["SEA","US"],["MIA","US"],["BOS","US"],["PHX","US"],["IAH","US"],["MSP","US"],["DTW","US"],["PHL","US"],
  ["CLT","US"],["LAS","US"],["MCO","US"],["SLC","US"],["DCA","US"],["BWI","US"],["SAN","US"],["TPA","US"],
  ["PDX","US"],["AUS","US"],["RDU","US"],["STL","US"],["IND","US"],["MCI","US"],["CLE","US"],["PIT","US"],
  ["BNA","US"],["CMH","US"],["MSN","US"],["DSM","US"],["OMA","US"],["FAR","US"],["GFK","US"],["DLH","US"],
  ["YYZ","CA"],["YVR","CA"],["YUL","CA"],["YYC","CA"],["CUN","MX"],["MEX","MX"],["GDL","MX"],
  ["LHR","GB"],["LGW","GB"],["MAN","GB"],["EDI","GB"],["GLA","GB"],["BHX","GB"],["BRS","GB"],
  ["CDG","FR"],["ORY","FR"],["AMS","NL"],["FRA","DE"],["MUC","DE"],["DUS","DE"],["MAD","ES"],["BCN","ES"],
  ["FCO","IT"],["MXP","IT"],["DUB","IE"],["ZRH","CH"],["GVA","CH"],["CPH","DK"],["ARN","SE"],["OSL","NO"],
  ["HEL","FI"],["LIS","PT"],["VIE","AT"],["BRU","BE"],["WAW","PL"],
  ["NRT","JP"],["HND","JP"],["ICN","KR"],["PVG","CN"],["HKG","HK"],["TPE","TW"],["SIN","SG"],["BKK","TH"],
  ["DXB","AE"],["DOH","QA"],["AUH","AE"],["SYD","AU"],["MEL","AU"],["AKL","NZ"],["GRU","BR"],["GIG","BR"],
  ["BOG","CO"],["LIM","PE"],["SCL","CL"],["EZE","AR"],
];

const CARRIERS = {
  US: ["DL","UA","AA","WN","AS","B6","NK","SY","F9","HA"],
  CA: ["AC","WS","PD"],
  MX: ["AM","VB","Y4"],
  GB: ["BA","VS","U2","LS"],
  FR: ["AF","TO"],
  NL: ["KL"],
  DE: ["LH","EW"],
  ES: ["IB","VY"],
  IT: ["AZ"],
  IE: ["EI","FR"],
  CH: ["LX"],
  JP: ["NH","JL"],
  KR: ["KE","OZ"],
  AE: ["EK","EY"],
  QA: ["QR"],
  SG: ["SQ"],
  AU: ["QF","VA"],
  BR: ["LA","G3"],
  DEFAULT: ["DL","UA","AA","BA","AF","LH","KL","EK"],
};

const SLOTS = [
  { min: -28, status: "departed", delay: 0, intl: false },
  { min: 16, status: "boarding", delay: 0, intl: false },
  { min: 38, status: "delayed", delay: 24, intl: false },
  { min: 55, status: "on_time", delay: 0, intl: false },
  { min: 78, status: "delayed", delay: 19, intl: true },
  { min: 96, status: "on_time", delay: 0, intl: false },
  { min: 118, status: "on_time", delay: 0, intl: false },
  { min: 142, status: "delayed", delay: 27, intl: false },
  { min: 168, status: "boarding", delay: 0, intl: false },
  { min: 192, status: "on_time", delay: 0, intl: false },
  { min: 214, status: "delayed", delay: 16, intl: true },
  { min: 236, status: "on_time", delay: 0, intl: false },
  { min: 258, status: "on_time", delay: 0, intl: true },
  { min: 282, status: "delayed", delay: 33, intl: false },
  { min: 308, status: "on_time", delay: 0, intl: false },
  { min: 336, status: "on_time", delay: 0, intl: true },
  { min: 368, status: "delayed", delay: 21, intl: false },
  { min: 402, status: "on_time", delay: 0, intl: false },
  { min: 434, status: "on_time", delay: 0, intl: true },
  { min: 472, status: "delayed", delay: 14, intl: false },
  { min: 512, status: "on_time", delay: 0, intl: false },
  { min: 558, status: "on_time", delay: 0, intl: true },
];

const GATES = ["A2","A8","A12","B4","B9","B16","C3","C7","C14","D5","D11","E3","E8","F2","F6","F14","G4","G9","G16","H5"];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function pick(rand, list) {
  return list[Math.floor(rand() * list.length)];
}

function roundIso(date) {
  const ms = 5 * 60 * 1000;
  return new Date(Math.round(date.getTime() / ms) * ms).toISOString();
}

function demoFlights(originIata, originCc) {
  const cc = String(originCc || "").toUpperCase() || "US";
  const seed = hashStr(`${originIata}|${cc}|${Math.floor(Date.now() / 60000)}`);
  const rand = mulberry32(seed);
  const now = Date.now();
  const domestic = HUBS.filter((h) => h[0] !== originIata && h[1] === cc);
  const intl = HUBS.filter((h) => h[0] !== originIata && h[1] !== cc);
  const used = new Set();
  const flights = [];
  const localCarriers = CARRIERS[cc] || CARRIERS.DEFAULT;
  const intlCarriers = [...new Set([...localCarriers, ...CARRIERS.DEFAULT, "BA","AF","LH","KL","EK","QR"])];

  for (let i = 0; i < SLOTS.length; i++) {
    const slot = SLOTS[i];
    const pool = (slot.intl ? intl : domestic).length ? (slot.intl ? intl : domestic) : (slot.intl ? intl : HUBS).filter((h) => h[0] !== originIata);
    let dest = pick(rand, pool);
    let guard = 0;
    while (used.has(dest[0]) && guard++ < 30) dest = pick(rand, pool);
    used.add(dest[0]);
    const airline = pick(rand, slot.intl ? intlCarriers : localCarriers);
    const num = 200 + Math.floor(rand() * 7600);
    const delay = slot.delay || 0;
    const estDate = new Date(now + slot.min * 60 * 1000);
    const schedDate = new Date(estDate.getTime() - delay * 60 * 1000);
    const scheduled = roundIso(schedDate);
    const estimated = roundIso(estDate);
    const actual = slot.status === "departed" ? roundIso(new Date(now - 8 * 60 * 1000)) : null;
    flights.push({
      flight: `${airline}${num}`,
      airlineIata: airline,
      destIata: dest[0],
      scheduled,
      estimated,
      actual,
      scheduledLocal: null,
      estimatedLocal: null,
      gate: slot.status === "cancelled" ? null : GATES[(hashStr(originIata + dest[0] + airline) + i) % GATES.length],
      terminal: null,
      status: slot.status,
      delayMin: delay || null,
      rawStatus: "demo",
      demo: true,
    });
  }

  flights.sort((a, b) => {
    const ta = Date.parse(a.estimated || a.scheduled || 0) || 0;
    const tb = Date.parse(b.estimated || b.scheduled || 0) || 0;
    return ta - tb;
  });
  return flights;
}



const CACHE_TTL_SEC = 60 * 60;
const QUOTA_LIMIT = 1000;
const QUOTA_RESERVE = 20;

// Best-effort per serverless isolate. No Upstash/KV is attached to this project.
const flightCache = new Map();
let quotaState = { month: null, used: 0 };

function calendarMonthUtc() {
  return new Date().toISOString().slice(0, 7);
}

function getQuota() {
  const month = calendarMonthUtc();
  if (quotaState.month !== month) quotaState = { month, used: 0 };
  return {
    limit: QUOTA_LIMIT,
    used: quotaState.used,
    remaining: Math.max(0, QUOTA_LIMIT - quotaState.used),
    month,
    persisted: false,
  };
}

function recordQuery() {
  getQuota();
  quotaState.used += 1;
  return getQuota();
}

function decorate(payload, { cached = false, storedAt } = {}) {
  const now = Date.now();
  const at = storedAt || now;
  return {
    ...payload,
    quota: getQuota(),
    cached,
    cachedAt: new Date(at).toISOString(),
    cacheTtlSec: CACHE_TTL_SEC,
  };
}

function remainingCacheSec(storedAt) {
  return Math.max(0, CACHE_TTL_SEC - Math.round((Date.now() - storedAt) / 1000));
}

function demoPayload(iata, originCc, notice) {
  const flights = demoFlights(iata, originCc);
  return {
    source: "Demo",
    demo: true,
    fetched: new Date().toISOString(),
    airport: iata,
    flights,
    truncated: false,
    count: flights.length,
    notice: notice || "Example departures only. These are not live flights.",
    horizon: "Demo rows are generated from the current time for the selected airport.",
  };
}

function json(res, status, body, cacheSeconds) {
  // Avoid res.json(), which can overwrite Cache-Control with a bare "public".
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const cache = status === 200
    ? `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${Math.max(cacheSeconds, 60)}`
    : "public, s-maxage=30, must-revalidate";
  res.setHeader("Cache-Control", cache);
  res.setHeader("CDN-Cache-Control", cache);
  res.setHeader("Vercel-CDN-Cache-Control", cache);
  res.end(payload);
}

function mapRow(row, timeZone) {
  const flight = String(row.flight_iata || `${row.airline_iata || ""}${row.flight_number || ""}` || "").toUpperCase().trim();
  if (!flight) return null;
  const scheduled = toIso(row.dep_time_ts, row.dep_time_utc, row.dep_time, timeZone);
  const estimated = toIso(row.dep_estimated_ts, row.dep_estimated_utc, row.dep_estimated, timeZone);
  const actual = toIso(row.dep_actual_ts, row.dep_actual_utc, row.dep_actual, timeZone);
  return {
    flight,
    airlineIata: String(row.airline_iata || "").toUpperCase() || null,
    destIata: String(row.arr_iata || "").toUpperCase() || null,
    scheduled,
    estimated,
    actual,
    scheduledLocal: row.dep_time || null,
    estimatedLocal: row.dep_estimated || null,
    gate: row.dep_gate ? String(row.dep_gate).trim() : null,
    terminal: row.dep_terminal ? String(row.dep_terminal).trim() : null,
    status: mapStatus(row, scheduled, estimated),
    delayMin: Number.isFinite(Number(row.delayed)) ? Number(row.delayed) : null,
    rawStatus: row.status || null,
  };
}

function departMillis(f) {
  return Date.parse(f.estimated || f.scheduled || f.actual || 0) || 0;
}

function isUseful(f, now = Date.now()) {
  const t = departMillis(f);
  if (!t) return false;
  // Keep upcoming flights and those that left in the last 45 minutes.
  return t >= now - 45 * 60 * 1000;
}

const MAX_PAGES = 3;

async function fetchAirLabsPage(iata, offset) {
  const url = new URL("https://airlabs.co/api/v9/schedules");
  url.searchParams.set("dep_iata", iata);
  url.searchParams.set("api_key", KEY);
  url.searchParams.set("limit", "50");
  if (offset) url.searchParams.set("offset", String(offset));
  const r = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "fly-departures/1.0 (https://github.com/submarinecode/fly)" },
    signal: AbortSignal.timeout(8000),
  });
  const body = await r.json().catch(() => null);
  recordQuery();
  return { r, body };
}

function airLabsError(r, body) {
  if (body?.error) {
    const msg = body.error.message || body.error.code || "AirLabs error";
    const code = String(body.error.code || r.status);
    const unauthorized = /auth|key|forbidden|permission/i.test(String(msg) + code) || r.status === 401 || r.status === 403;
    const limited = /limit|quota|rate/i.test(String(msg) + code) || r.status === 429;
    return {
      status: limited ? 429 : 502,
      body: {
        error: limited
          ? "AirLabs rate limit or monthly quota was hit. The board will retry after the cache window."
          : unauthorized
            ? "AirLabs rejected the API key. Check FLY_API_KEY in the Vercel project."
            : `AirLabs error: ${msg}`,
        code: limited ? "RATE_LIMIT" : unauthorized ? "BAD_KEY" : "UPSTREAM",
        source: "AirLabs",
      },
      cache: limited ? 120 : 30,
    };
  }
  if (!r.ok) {
    return {
      status: 502,
      body: { error: `AirLabs responded ${r.status}`, code: r.status === 429 ? "RATE_LIMIT" : "UPSTREAM", source: "AirLabs" },
      cache: r.status === 429 ? 120 : 30,
    };
  }
  return null;
}

function toIso(ts, utcString, localString, timeZone) {
  if (ts != null && ts !== "" && Number.isFinite(Number(ts))) {
    const n = Number(ts);
    const ms = n < 1e12 ? n * 1000 : n;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (utcString) {
    const raw = String(utcString).trim();
    const d = new Date(raw.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(raw) ? raw : raw.replace(" ", "T") + "Z");
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return localToIso(localString, timeZone);
}

// AirLabs free plan advertises dep_time (airport-local) but not dep_time_ts / dep_time_utc.
// Upcoming "scheduled" rows may only have the local string; without this they sort to 1970 and get dropped.
function localToIso(local, timeZone) {
  if (!local || !timeZone) return null;
  const m = String(local).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] || 0);
  const target = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = target;
  for (let i = 0; i < 3; i += 1) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(utc));
    const get = (type) => Number(parts.find((p) => p.type === type)?.value);
    let wallHour = get("hour");
    if (wallHour === 24) wallHour = 0;
    const wall = Date.UTC(get("year"), get("month") - 1, get("day"), wallHour, get("minute"), get("second"));
    utc += target - wall;
  }
  const d = new Date(utc);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function validTimeZone(tz) {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: String(tz) });
    return true;
  } catch {
    return false;
  }
}

let tzByIata = null;
function loadTzMap() {
  if (tzByIata) return tzByIata;
  tzByIata = new Map();
  try {
    const url = new URL("../lib/airports.json", import.meta.url);
    const rows = JSON.parse(readFileSync(url, "utf8"));
    for (const row of rows) {
      if (row?.[0] && row?.[7]) tzByIata.set(String(row[0]).toUpperCase(), String(row[7]));
    }
  } catch {
    tzByIata = new Map();
  }
  return tzByIata;
}

function resolveTimeZone(iata, queryTz) {
  if (validTimeZone(queryTz)) return String(queryTz).trim();
  return loadTzMap().get(String(iata || "").toUpperCase()) || null;
}

function mapStatus(row, scheduledIso, estimatedIso) {
  const raw = String(row.status || "").toLowerCase();
  if (raw.includes("cancel")) return "cancelled";
  if (raw.includes("board")) return "boarding";
  if (raw.includes("divert")) return "departed";
  if (raw === "active" || raw === "landed" || raw === "departed" || row.dep_actual || row.dep_actual_ts) {
    return "departed";
  }
  const delay = Number(row.delayed);
  if (Number.isFinite(delay) && delay > 0) return "delayed";
  if (scheduledIso && estimatedIso) {
    const delta = Date.parse(estimatedIso) - Date.parse(scheduledIso);
    if (Number.isFinite(delta) && delta >= 60_000) return "delayed";
  }
  return "on_time";
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, OPTIONS");
    return res.status(204).end();
  }
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return json(res, 405, { error: "Method not allowed", code: "METHOD" }, 0);
  }

  const iata = String(req.query?.iata || "").trim().toUpperCase();
  if (!IATA.test(iata)) {
    return json(res, 400, { error: "Pass a 3-letter IATA airport code as ?iata=MSP", code: "BAD_IATA" }, 0);
  }

  const originCc = String(req.query?.cc || "").trim().toUpperCase();
  const timeZone = resolveTimeZone(iata, req.query?.tz);
  const hit = flightCache.get(iata);
  const hitFresh = hit && Date.now() - hit.storedAt < CACHE_TTL_SEC * 1000;

  if (hitFresh && !hit.payload.demo) {
    return json(res, 200, decorate(hit.payload, { cached: true, storedAt: hit.storedAt }), remainingCacheSec(hit.storedAt));
  }

  if (!KEY) {
    return json(res, 200, decorate(demoPayload(iata, originCc)), 60);
  }

  if (getQuota().remaining <= QUOTA_RESERVE) {
    if (hit && !hit.payload.demo) {
      const q = getQuota();
      const payload = {
        ...hit.payload,
        notice: `AirLabs monthly budget is nearly used (${q.used} of ${q.limit} queries). Showing the last cached live board.`,
      };
      return json(res, 200, decorate(payload, { cached: true, storedAt: hit.storedAt }), remainingCacheSec(hit.storedAt) || 60);
    }
    const q = getQuota();
    const notice = `AirLabs monthly budget is nearly used (${q.used} of ${q.limit} queries). Showing example data until the quota month resets.`;
    return json(res, 200, decorate(demoPayload(iata, originCc, notice)), 60);
  }

  try {
    const seen = new Set();
    const flights = [];
    const pageSizes = [];
    let hasMore = false;
    let pages = 0;
    const now = Date.now();

    for (let offset = 0; pages < MAX_PAGES; offset += 50) {
      if (pages > 0 && getQuota().remaining <= QUOTA_RESERVE) break;
      const { r, body } = await fetchAirLabsPage(iata, offset);
      pages += 1;
      const err = airLabsError(r, body);
      if (err) {
        if (flights.length) break;
        return json(res, err.status, err.body, err.cache);
      }
      const rows = Array.isArray(body?.response) ? body.response : [];
      pageSizes.push(rows.length);
      hasMore = Boolean(body?.request?.has_more);
      for (const row of rows) {
        const mapped = mapRow(row, timeZone);
        if (!mapped) continue;
        const key = `${mapped.flight}|${mapped.scheduled || mapped.scheduledLocal || ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        flights.push(mapped);
      }
      const upcoming = flights.filter((f) => departMillis(f) >= now).length;
      // Only spend extra pages when the first page had no upcoming flights.
      // At most 2 additional queries (3 total) while has_more is true.
      if (!hasMore || upcoming > 0 || pages >= MAX_PAGES) break;
    }

    flights.sort((a, b) => departMillis(a) - departMillis(b));
    const upcoming = flights.filter((f) => departMillis(f) >= now);
    const recent = flights.filter((f) => isUseful(f, now));
    let shown = recent.length ? recent : flights.slice(-30);
    let notice = null;
    if (!upcoming.length) {
      shown = flights.slice(-30);
      notice = "AirLabs did not return upcoming departures in this window — the free 50-result feed was already in the air or landed. Showing the most recent live flights, not example data.";
    }
    const storedAt = Date.now();
    const payload = {
      source: "AirLabs",
      demo: false,
      fetched: new Date(storedAt).toISOString(),
      airport: iata,
      flights: shown,
      truncated: hasMore,
      horizon: "AirLabs looks about 10 hours ahead. At most three pages are fetched, then cached for 60 minutes.",
      count: shown.length,
      pages,
      pageSizes,
      collected: flights.length,
      missingTime: flights.filter((f) => !departMillis(f)).length,
      notice,
    };
    flightCache.set(iata, { payload, storedAt });
    return json(res, 200, decorate(payload, { cached: false, storedAt }), CACHE_TTL_SEC);
  } catch (e) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return json(
      res,
      502,
      {
        error: timeout ? "AirLabs timed out. Try again in a minute." : `Departure fetch failed: ${e.message || e}`,
        code: timeout ? "TIMEOUT" : "UPSTREAM",
        source: "AirLabs",
      },
      30,
    );
  }
}
