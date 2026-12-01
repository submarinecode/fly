// City / place lookup via OpenStreetMap Nominatim. One search per submit, cached.
// Used when the browser will not share geolocation.

function json(res, status, body, cacheSeconds) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader(
    "Cache-Control",
    status === 200
      ? `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds}`
      : "public, s-maxage=30",
  );
  res.status(status).json(body);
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

  const q = String(req.query?.q || "").trim();
  if (q.length < 2 || q.length > 120) {
    return json(res, 400, { error: "Type a city or place name.", code: "BAD_QUERY" }, 0);
  }

  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", q);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "5");
  url.searchParams.set("addressdetails", "0");

  try {
    const r = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "fly-departures/1.0 (https://github.com/submarinecode/fly)",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      return json(res, 502, { error: `Place lookup responded ${r.status}`, code: "UPSTREAM" }, 30);
    }
    const rows = await r.json();
    const results = (Array.isArray(rows) ? rows : [])
      .map((row) => {
        const lat = Number(row.lat);
        const lon = Number(row.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        return {
          label: row.display_name,
          lat,
          lon,
        };
      })
      .filter(Boolean);
    return json(res, 200, { source: "OpenStreetMap Nominatim", results }, 86400);
  } catch (e) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return json(
      res,
      502,
      { error: timeout ? "Place lookup timed out." : `Place lookup failed: ${e.message || e}`, code: timeout ? "TIMEOUT" : "UPSTREAM" },
      30,
    );
  }
}
