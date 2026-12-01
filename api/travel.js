// Driving time via the public OSRM demo router. Labeled as driving time.
// The demo server is a fair-use public instance, not an SLA. Cache 15 minutes.
// If routing fails, return available:false — never invent a duration.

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

function coord(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function parsePair(s) {
  if (!s) return null;
  const [a, b] = String(s).split(",");
  const lat = coord(a, -90, 90);
  const lon = coord(b, -180, 180);
  if (lat == null || lon == null) return null;
  return { lat, lon };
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

  const from = parsePair(req.query?.from);
  const to = parsePair(req.query?.to);
  if (!from || !to) {
    return json(
      res,
      400,
      { error: "Pass from=lat,lon and to=lat,lon", code: "BAD_COORDS", available: false },
      0,
    );
  }

  const path = `${from.lon},${from.lat};${to.lon},${to.lat}`;
  const url = `https://router.project-osrm.org/route/v1/driving/${path}?overview=false&alternatives=false&steps=false`;

  try {
    const r = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "fly-departures/1.0 (https://github.com/submarinecode/fly)" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      return json(
        res,
        200,
        {
          available: false,
          error: `Routing server responded ${r.status}. Travel time is unavailable; flights are not hidden.`,
          source: "OSRM",
        },
        60,
      );
    }
    const body = await r.json();
    const route = body?.routes?.[0];
    if (body?.code !== "Ok" || !route || !Number.isFinite(route.duration)) {
      return json(
        res,
        200,
        {
          available: false,
          error: "No driving route was found between your position and the airport.",
          source: "OSRM",
          code: body?.code || "NO_ROUTE",
        },
        120,
      );
    }
    return json(
      res,
      200,
      {
        available: true,
        source: "OSRM",
        profile: "driving",
        durationSec: Math.round(route.duration),
        distanceM: Math.round(route.distance),
        from,
        to,
        note: "Driving time from the public OSRM router, not including traffic.",
      },
      900,
    );
  } catch (e) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return json(
      res,
      200,
      {
        available: false,
        error: timeout
          ? "The routing server timed out. Travel time is unavailable; flights are not hidden."
          : `Routing failed: ${e.message || e}. Travel time is unavailable; flights are not hidden.`,
        source: "OSRM",
      },
      60,
    );
  }
}
