// AirLabs Schedules API (free plan: 1,000 queries/month, 50 results,
// about 10 hours ahead). Key is FLY_API_KEY or AIRLABS_API_KEY.
// Never invent flights. Cache at the edge for 5 minutes to protect quota.

const KEY = process.env.FLY_API_KEY || process.env.AIRLABS_API_KEY || "";
const IATA = /^[A-Z]{3}$/;

function json(res, status, body, cacheSeconds) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader(
    "Cache-Control",
    status === 200
      ? `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds * 2}`
      : "public, s-maxage=30",
  );
  res.status(status).json(body);
}

function toIso(ts, utcString) {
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
  return null;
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

  if (!KEY) {
    return json(
      res,
      503,
      {
        error: "No departure data source is configured.",
        code: "NO_KEY",
        source: "AirLabs",
        setup: "Create a free AirLabs key at https://airlabs.co/signup (no card required) and add it to the Vercel project as FLY_API_KEY.",
      },
      15,
    );
  }

  const url = new URL("https://airlabs.co/api/v9/schedules");
  url.searchParams.set("dep_iata", iata);
  url.searchParams.set("api_key", KEY);
  url.searchParams.set("limit", "50");

  try {
    const r = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "fly-departures/1.0 (https://github.com/submarinecode/fly)" },
      signal: AbortSignal.timeout(8000),
    });
    const body = await r.json().catch(() => null);

    if (body?.error) {
      const msg = body.error.message || body.error.code || "AirLabs error";
      const code = String(body.error.code || r.status);
      const unauthorized = /auth|key|forbidden|permission/i.test(String(msg) + code) || r.status === 401 || r.status === 403;
      const limited = /limit|quota|rate/i.test(String(msg) + code) || r.status === 429;
      return json(
        res,
        limited ? 429 : unauthorized ? 502 : 502,
        {
          error: limited
            ? "AirLabs rate limit or monthly quota was hit. The board will retry after the cache window."
            : unauthorized
              ? "AirLabs rejected the API key. Check FLY_API_KEY in the Vercel project."
              : `AirLabs error: ${msg}`,
          code: limited ? "RATE_LIMIT" : unauthorized ? "BAD_KEY" : "UPSTREAM",
          source: "AirLabs",
        },
        limited ? 120 : 30,
      );
    }

    if (!r.ok) {
      return json(
        res,
        502,
        { error: `AirLabs responded ${r.status}`, code: r.status === 429 ? "RATE_LIMIT" : "UPSTREAM", source: "AirLabs" },
        r.status === 429 ? 120 : 30,
      );
    }

    const rows = Array.isArray(body?.response) ? body.response : [];
    const seen = new Set();
    const flights = [];
    for (const row of rows) {
      const flight = String(row.flight_iata || `${row.airline_iata || ""}${row.flight_number || ""}` || "").toUpperCase().trim();
      if (!flight) continue;
      const scheduled = toIso(row.dep_time_ts, row.dep_time_utc);
      const estimated = toIso(row.dep_estimated_ts, row.dep_estimated_utc);
      const actual = toIso(row.dep_actual_ts, row.dep_actual_utc);
      const key = `${flight}|${scheduled || row.dep_time || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      flights.push({
        flight,
        airlineIata: String(row.airline_iata || "").toUpperCase() || null,
        destIata: String(row.arr_iata || "").toUpperCase() || null,
        scheduled,
        estimated,
        actual,
        // Airport-local wall times as AirLabs sent them, for display if TZ conversion fails.
        scheduledLocal: row.dep_time || null,
        estimatedLocal: row.dep_estimated || null,
        gate: row.dep_gate ? String(row.dep_gate).trim() : null,
        terminal: row.dep_terminal ? String(row.dep_terminal).trim() : null,
        status: mapStatus(row, scheduled, estimated),
        delayMin: Number.isFinite(Number(row.delayed)) ? Number(row.delayed) : null,
        rawStatus: row.status || null,
      });
    }

    flights.sort((a, b) => {
      const ta = Date.parse(a.estimated || a.scheduled || 0) || 0;
      const tb = Date.parse(b.estimated || b.scheduled || 0) || 0;
      return ta - tb;
    });

    const hasMore = Boolean(body?.request?.has_more);
    return json(
      res,
      200,
      {
        source: "AirLabs",
        fetched: new Date().toISOString(),
        airport: iata,
        flights,
        truncated: hasMore || rows.length >= 50,
        horizon: "AirLabs returns about the next 10 hours, 50 flights on the free plan.",
        count: flights.length,
      },
      300,
    );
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
