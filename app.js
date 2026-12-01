const CT_TZ = "America/Chicago";
const STORE_KEY = "fly.v1";
const DEFAULTS = {
  bufferMin: 15,
  domMin: 120,
  intlMin: 180,
  showLate: false,
  showUtc: false,
};

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const state = {
  airports: [],
  airlines: {},
  byIata: new Map(),
  airport: null, // last chosen, persisted
  origin: null, // { lat, lon, label, source }
  travel: null, // { available, durationSec, distanceM, error, source }
  flights: [],
  meta: { source: null, fetched: null, truncated: false, error: null, code: null, setup: null, horizon: null, demo: false, notice: null, quota: null, cachedAt: null, cacheTtlSec: null, cached: false },
  settings: { ...DEFAULTS },
  loading: { airports: true, flights: false, travel: false, geo: false },
  tick: 0,
};

function loadStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!raw || typeof raw !== "object") return;
    if (raw.airportIata) state._wantIata = String(raw.airportIata).toUpperCase();
    if (raw.origin && Number.isFinite(raw.origin.lat) && Number.isFinite(raw.origin.lon)) {
      state.origin = raw.origin;
    }
    const s = raw.settings || {};
    state.settings = {
      bufferMin: clampNum(s.bufferMin, 0, 180, DEFAULTS.bufferMin),
      domMin: clampNum(s.domMin, 0, 360, DEFAULTS.domMin),
      intlMin: clampNum(s.intlMin, 0, 480, DEFAULTS.intlMin),
      showLate: Boolean(s.showLate),
      showUtc: Boolean(s.showUtc),
    };
  } catch {
    /* ignore broken storage */
  }
}

function saveStore() {
  try {
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({
        airportIata: state.airport?.iata || state._wantIata || null,
        origin: state.origin,
        settings: state.settings,
      }),
    );
  } catch {
    /* quota */
  }
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function rec(row) {
  return {
    iata: row[0],
    icao: row[1] || "",
    name: row[2] || "",
    city: row[3] || "",
    cc: row[4] || "",
    lat: row[5],
    lon: row[6],
    tz: row[7] || "UTC",
  };
}

function shortCity(city) {
  if (!city) return "";
  return city.split("(")[0].split(",")[0].trim();
}

function fmtCoord(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return "—";
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(3)}${ns}  ${Math.abs(lon).toFixed(3)}${ew}`;
}

function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLon / 2);
  const h = s1 * s1 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * s2 * s2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function tzAbbr(date, tz) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(date);
    return (parts.find((p) => p.type === "timeZoneName")?.value || tz).replace("GMT", "UTC");
  } catch {
    return tz;
  }
}

function formatTime(date, tz, withSec = false) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      second: withSec ? "2-digit" : undefined,
      hourCycle: "h23",
    }).format(date);
  } catch {
    return withSec ? "--:--:--" : "--:--";
  }
}

function formatDay(date, tz) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      day: "2-digit",
      month: "short",
      year: "numeric",
    })
      .format(date)
      .toUpperCase();
  } catch {
    return "";
  }
}

function parseIso(s) {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtDuration(sec) {
  if (!Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  if (h <= 0) return `${m} MIN`;
  return `${h}H ${String(m).padStart(2, "0")}M`;
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function flapHtml(text, minLen = 0) {
  const raw = String(text ?? "");
  const padded = raw.length >= minLen ? raw : raw + " ".repeat(minLen - raw.length);
  const chars = [...padded];
  if (!chars.length) return "";
  return `<span class="flap" data-text="${escapeHtml(padded)}">${chars
    .map((ch) => {
      if (ch === " ") return `<i class="space">&nbsp;</i>`;
      return `<i>${escapeHtml(ch)}</i>`;
    })
    .join("")}</span>`;
}

function animateFlaps(root) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const i of root.querySelectorAll(".flap i:not(.space)")) {
    i.classList.remove("flip");
    void i.offsetWidth;
    i.classList.add("flip");
    window.setTimeout(() => i.classList.remove("flip"), 400);
  }
}

function airlineName(code) {
  if (!code) return "";
  return state.airlines[code] || code;
}

function isInternational(from, destIata) {
  const dest = state.byIata.get(destIata);
  if (!from || !dest || !from.cc || !dest.cc) return true;
  return from.cc !== dest.cc;
}

function departAt(f) {
  return parseIso(f.estimated) || parseIso(f.scheduled) || parseIso(f.actual);
}

function leaveByFor(f) {
  const when = departAt(f);
  if (!when || !state.airport) return null;
  const intl = isInternational(state.airport, f.destIata);
  const arrive = (intl ? state.settings.intlMin : state.settings.domMin) * 60 * 1000;
  const buffer = state.settings.bufferMin * 60 * 1000;
  const travel = state.travel?.available ? state.travel.durationSec * 1000 : 0;
  const hasTravel = Boolean(state.travel?.available);
  return {
    at: new Date(when.getTime() - arrive - buffer - (hasTravel ? travel : 0)),
    hasTravel,
    intl,
    tooLate: hasTravel ? Date.now() > when.getTime() - arrive - buffer - travel : null,
  };
}

function statusLabel(code) {
  return (
    {
      on_time: "ON TIME",
      delayed: "DELAYED",
      boarding: "BOARDING",
      departed: "DEPARTED",
      cancelled: "CANCELLED",
    }[code] || (code || "—").toUpperCase()
  );
}

function searchAirports(q, limit = 20) {
  const s = String(q || "").trim().toUpperCase();
  if (!s) return nearbyOrPopular(12);
  const scored = [];
  for (const a of state.airports) {
    const iata = a.iata;
    const icao = a.icao.toUpperCase();
    const name = a.name.toUpperCase();
    const city = a.city.toUpperCase();
    let score = 0;
    if (iata === s) score = 1000;
    else if (iata.startsWith(s)) score = 800;
    else if (icao === s) score = 750;
    else if (icao.startsWith(s)) score = 600;
    else if (city === s) score = 500;
    else if (city.startsWith(s)) score = 400;
    else if (city.includes(s)) score = 250;
    else if (name.startsWith(s)) score = 200;
    else if (name.includes(s)) score = 120;
    else continue;
    if (state.origin) {
      const km = haversineKm(state.origin, a);
      score += Math.max(0, 40 - km / 50);
    }
    scored.push({ a, score });
  }
  scored.sort((x, y) => y.score - x.score || x.a.iata.localeCompare(y.a.iata));
  return scored.slice(0, limit).map((x) => x.a);
}

function nearbyOrPopular(limit) {
  if (state.origin) {
    return [...state.airports]
      .map((a) => ({ a, km: haversineKm(state.origin, a) }))
      .sort((x, y) => x.km - y.km)
      .slice(0, limit)
      .map((x) => x.a);
  }
  const prefer = ["MSP", "ORD", "JFK", "LAX", "SFO", "DFW", "ATL", "LHR", "CDG", "AMS", "NRT", "SIN"];
  const list = [];
  for (const c of prefer) {
    const a = state.byIata.get(c);
    if (a) list.push(a);
  }
  return list.slice(0, limit);
}

function closestAirport(lat, lon) {
  let best = null;
  let bestKm = Infinity;
  const here = { lat, lon };
  for (const a of state.airports) {
    const km = haversineKm(here, a);
    if (km < bestKm) {
      bestKm = km;
      best = a;
    }
  }
  return best ? { airport: best, km: bestKm } : null;
}

async function loadDataFiles() {
  const [airports, airlines] = await Promise.all([
    fetch("/lib/airports.json").then((r) => {
      if (!r.ok) throw new Error("Airport list failed to load");
      return r.json();
    }),
    fetch("/lib/airlines.json").then((r) => (r.ok ? r.json() : {})),
  ]);
  state.airports = airports.map(rec);
  state.byIata = new Map(state.airports.map((a) => [a.iata, a]));
  state.airlines = airlines || {};
  state.loading.airports = false;
}

function setAirport(a, { persist = true, userPicked = false } = {}) {
  if (!a) return;
  state.airport = a;
  state._wantIata = a.iata;
  if (userPicked) state._userPicked = true;
  if (persist) saveStore();
  document.title = `${a.iata} DEPARTURES — FLY`;
  renderHeader();
  loadFlights();
  loadTravel();
}

async function loadFlights() {
  if (!state.airport) return;
  const iata = state.airport.iata;
  state.loading.flights = true;
  renderFooter();
  try {
    const cc = state.airport.cc ? `&cc=${encodeURIComponent(state.airport.cc)}` : "";
    const r = await fetch(`/api/departures?iata=${encodeURIComponent(iata)}${cc}`);
    const body = await r.json().catch(() => ({}));
    if (state.airport?.iata !== iata) return;
    if (!r.ok) {
      state.flights = [];
      state.meta = {
        source: body.source || "AirLabs",
        fetched: null,
        truncated: false,
        error: body.error || `Departures failed (${r.status})`,
        code: body.code || "UPSTREAM",
        setup: body.setup || null,
        horizon: null,
        demo: false,
        notice: null,
        quota: body.quota || null,
        cachedAt: null,
        cacheTtlSec: null,
        cached: false,
      };
    } else {
      state.flights = Array.isArray(body.flights) ? body.flights : [];
      state.meta = {
        source: body.source || "AirLabs",
        fetched: body.fetched || body.cachedAt || new Date().toISOString(),
        truncated: Boolean(body.truncated),
        error: null,
        code: null,
        setup: null,
        horizon: body.horizon || null,
        demo: Boolean(body.demo) || String(body.source || "").toLowerCase() === "demo",
        notice: body.notice || null,
        quota: body.quota || null,
        cachedAt: body.cachedAt || body.fetched || null,
        cacheTtlSec: body.cacheTtlSec || null,
        cached: Boolean(body.cached),
      };
    }
  } catch (e) {
    state.flights = [];
    state.meta = {
      source: "AirLabs",
      fetched: null,
      truncated: false,
      error: `Could not reach the departures service. ${e.message || e}`,
      code: "NETWORK",
      setup: null,
      horizon: null,
      demo: false,
      notice: null,
      quota: null,
      cachedAt: null,
      cacheTtlSec: null,
      cached: false,
    };
  } finally {
    state.loading.flights = false;
    renderHeader();
    renderBoard(true);
    renderFooter();
  }
}

async function loadTravel() {
  if (!state.airport || !state.origin) {
    state.travel = state.origin
      ? state.travel
      : { available: false, error: "No starting position yet, so leave-by times cannot be calculated." };
    renderHeader();
    renderBoard(false);
    renderFooter();
    return;
  }
  state.loading.travel = true;
  renderHeader();
  try {
    const from = `${state.origin.lat},${state.origin.lon}`;
    const to = `${state.airport.lat},${state.airport.lon}`;
    const r = await fetch(`/api/travel?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    const body = await r.json().catch(() => ({}));
    state.travel = {
      available: Boolean(body.available),
      durationSec: body.durationSec,
      distanceM: body.distanceM,
      source: body.source || "OSRM",
      error: body.available ? null : body.error || "Travel time is unavailable; flights are not hidden.",
      note: body.note || null,
    };
  } catch (e) {
    state.travel = {
      available: false,
      error: `Routing failed (${e.message || e}). Travel time is unavailable; flights are not hidden.`,
      source: "OSRM",
    };
  } finally {
    state.loading.travel = false;
    renderHeader();
    renderBoard(false);
    renderFooter();
  }
}

function requestGeo({ alsoSetAirport = false } = {}) {
  if (!navigator.geolocation) {
    state.travel = {
      available: false,
      error: "This browser has no geolocation. Set a city under LOCATION.",
    };
    renderHeader();
    openDialog("dlg-loc");
    return;
  }
  state.loading.geo = true;
  renderHeader();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.loading.geo = false;
      state.origin = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        label: "BROWSER LOCATION",
        source: "geo",
      };
      saveStore();
      if (alsoSetAirport && !state._userPicked) {
        const near = closestAirport(state.origin.lat, state.origin.lon);
        if (near) setAirport(near.airport, { persist: true, userPicked: false });
        else loadTravel();
      } else {
        loadTravel();
      }
      renderHeader();
    },
    (err) => {
      state.loading.geo = false;
      const denied = err?.code === 1;
      if (!state.origin) {
        state.travel = {
          available: false,
          error: denied
            ? "Location permission was declined. Set a city under LOCATION, or travel time stays off."
            : "Could not read your location. Set a city under LOCATION.",
        };
      }
      renderHeader();
      renderBoard(false);
      if (!state.airport) openDialog("dlg-airport");
    },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
}

async function lookupPlace(q) {
  const box = $("#place-results");
  box.innerHTML = `<p class="dlg-hint">LOOKING UP…</p>`;
  try {
    const r = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      box.innerHTML = `<p class="dlg-hint">${escapeHtml(body.error || "Lookup failed.")}</p>`;
      return;
    }
    if (!body.results?.length) {
      box.innerHTML = `<p class="dlg-hint">NO MATCHES FOR THAT PLACE.</p>`;
      return;
    }
    box.innerHTML = body.results
      .map(
        (p, i) =>
          `<button type="button" class="hit" data-place="${i}"><span class="hit-rest">${escapeHtml(
            p.label,
          )}</span></button>`,
      )
      .join("");
    box.querySelectorAll(".hit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = body.results[Number(btn.dataset.place)];
        state.origin = { lat: p.lat, lon: p.lon, label: p.label, source: "geocode" };
        saveStore();
        $("#dlg-loc").close();
        if (!state.airport) {
          const near = closestAirport(p.lat, p.lon);
          if (near) setAirport(near.airport, { persist: true, userPicked: false });
        } else {
          loadTravel();
        }
        renderHeader();
      });
    });
  } catch (e) {
    box.innerHTML = `<p class="dlg-hint">${escapeHtml(e.message || "Lookup failed.")}</p>`;
  }
}

function openDialog(id) {
  const dlg = document.getElementById(id);
  if (!dlg.open) dlg.showModal();
  if (id === "dlg-airport") {
    renderAirportResults($("#q-airport").value);
    window.setTimeout(() => $("#q-airport").focus(), 30);
  }
  if (id === "dlg-loc") window.setTimeout(() => $("#q-place").focus(), 30);
  if (id === "dlg-settings") fillSettings();
}

function fillSettings() {
  $("#set-buffer").value = state.settings.bufferMin;
  $("#set-dom").value = state.settings.domMin;
  $("#set-intl").value = state.settings.intlMin;
  $("#set-late").checked = state.settings.showLate;
  $("#set-utc").checked = state.settings.showUtc;
}

function applySettingsFromForm() {
  state.settings.bufferMin = clampNum($("#set-buffer").value, 0, 180, DEFAULTS.bufferMin);
  state.settings.domMin = clampNum($("#set-dom").value, 0, 360, DEFAULTS.domMin);
  state.settings.intlMin = clampNum($("#set-intl").value, 0, 480, DEFAULTS.intlMin);
  state.settings.showLate = $("#set-late").checked;
  state.settings.showUtc = $("#set-utc").checked;
  saveStore();
  $("#btn-late").setAttribute("aria-pressed", String(state.settings.showLate));
  renderHeader();
  renderBoard(false);
}

function renderAirportResults(q) {
  const list = searchAirports(q, 25);
  const box = $("#airport-results");
  const hint = $("#airport-hint");
  if (!q && state.origin) hint.textContent = "AIRPORTS NEAREST YOUR POSITION. TYPE TO SEARCH WORLDWIDE.";
  else if (!q) hint.textContent = "TYPE AN IATA CODE, CITY, OR NAME. OR USE NEAREST ON THE BOARD.";
  else hint.textContent = `${list.length} MATCH${list.length === 1 ? "" : "ES"}.`;
  if (!list.length) {
    box.innerHTML = `<p class="dlg-hint">NO AIRPORTS MATCHED.</p>`;
    return;
  }
  box.innerHTML = list
    .map((a) => {
      const km = state.origin ? `${Math.round(haversineKm(state.origin, a))} KM` : a.cc;
      return `<button type="button" class="hit" data-iata="${a.iata}" role="option">
        <span class="hit-code">${a.iata}</span>
        <span class="hit-rest"><b>${escapeHtml(shortCity(a.city) || a.name)}</b> · ${escapeHtml(a.name)} · ${a.cc} · ${km}</span>
      </button>`;
    })
    .join("");
  box.querySelectorAll(".hit").forEach((btn) => {
    btn.addEventListener("click", () => {
      const a = state.byIata.get(btn.dataset.iata);
      $("#dlg-airport").close();
      setAirport(a, { persist: true, userPicked: true });
    });
  });
}

function renderClocks() {
  const now = new Date();
  const tz = state.airport?.tz || "UTC";
  $("#clk-apt").textContent = formatTime(now, tz, true);
  $("#clk-apt-lab").textContent = tzAbbr(now, tz);
  const utcWrap = $("#clock-utc");
  const showUtc = Boolean(state.settings.showUtc);
  if (utcWrap) utcWrap.hidden = !showUtc;
  if (showUtc) $("#clk-utc").textContent = formatTime(now, "UTC", true);
}

function renderHeader() {
  const a = state.airport;
  $("#apt-iata").innerHTML = flapHtml(a ? a.iata : "---", 3);
  $("#apt-name").textContent = a ? a.name.toUpperCase() : "SELECT AIRPORT";
  $("#apt-loc").textContent = a ? `${(shortCity(a.city) || "").toUpperCase()}${a.city ? ", " : ""}${a.cc || ""}  ·  ${a.icao || ""}` : "TYPE A CODE OR USE NEAREST";
  $("#apt-coords").textContent = a ? `${fmtCoord(a.lat, a.lon)}\n${formatDay(new Date(), a.tz)}` : "—";

  const bits = [];
  if (state.loading.geo) bits.push("LOCATING");
  else if (state.origin) bits.push(`POS ${fmtCoord(state.origin.lat, state.origin.lon)}`);
  else bits.push("POS UNKNOWN");

  if (state.loading.travel) bits.push("ROUTING…");
  else if (state.travel?.available) bits.push(`DRIVE ${fmtDuration(state.travel.durationSec)}`);
  else bits.push("DRIVE UNAVAILABLE");

  bits.push(`BUF ${state.settings.bufferMin}M`);
  bits.push(`DOM ${fmtDuration(state.settings.domMin * 60)}`);
  bits.push(`INT ${fmtDuration(state.settings.intlMin * 60)}`);
  $("#route-line").textContent = bits.join("  ·  ");
  $("#route-line").title = state.travel?.error || state.travel?.note || "";
  $("#btn-late").setAttribute("aria-pressed", String(state.settings.showLate));
  const banner = $("#demo-banner");
  const on = Boolean(state.meta.demo);
  if (banner) {
    banner.hidden = !on;
    banner.classList.toggle("is-on", on);
    document.body.classList.toggle("is-demo", on);
  }
  const live = $("#live-notice");
  if (live) {
    const text = !on && state.meta.notice ? state.meta.notice : "";
    live.textContent = text;
    live.hidden = !text;
    live.classList.toggle("is-on", Boolean(text));
  }
  renderClocks();
}

function renderBoard(animate = false) {
  const box = $("#rows");
  if (state.loading.airports) {
    box.innerHTML = `<div class="message">LOADING AIRPORT DIRECTORY…</div>`;
    return;
  }
  if (!state.airport) {
    box.innerHTML = `<div class="message">SELECT AN AIRPORT TO LOAD DEPARTURES, OR ALLOW LOCATION TO USE THE CLOSEST ONE.</div>`;
    return;
  }
  if (state.loading.flights && !state.flights.length && !state.meta.error) {
    box.innerHTML = `<div class="message">FETCHING DEPARTURES FROM ${state.airport.iata}…</div>`;
    return;
  }
  if (state.meta.error) {
    const setup = state.meta.setup
      ? `<p class="setup">${escapeHtml(state.meta.setup)} Add the key under the <code>fly</code> project in Vercel, then reload.</p>`
      : "";
    box.innerHTML = `<div class="error"><div>NO LIVE BOARD</div><p class="setup">${escapeHtml(state.meta.error)}</p>${setup}</div>`;
    return;
  }
  if (!state.flights.length) {
    box.innerHTML = `<div class="message">NO DEPARTURES RETURNED FOR ${state.airport.iata}. ${escapeHtml(
      state.meta.horizon || "The data source may be between waves, or this airport has no coverage right now.",
    )}</div>`;
    return;
  }

  const tz = state.airport.tz;
  const rows = [];
  let hidden = 0;
  const anyMakeable = state.flights.some((f) => {
    if (f.status === "cancelled" || f.status === "departed") return false;
    const leave = leaveByFor(f);
    return leave?.tooLate !== true;
  });
  const hideTooLate = state.settings.showLate ? false : anyMakeable;
  for (const f of state.flights) {
    const dest = f.destIata ? state.byIata.get(f.destIata) : null;
    const leave = f.status === "cancelled" ? null : leaveByFor(f);
    const departed = f.status === "departed";
    const tooLate = departed || leave?.tooLate === true;
    if (tooLate && hideTooLate) {
      hidden += 1;
      continue;
    }
    const sched = parseIso(f.scheduled);
    const est = parseIso(f.estimated);
    const destCity = shortCity(dest?.city) || f.destIata || "—";
    const destMeta = [f.destIata, dest?.cc || "", airlineName(f.airlineIata)].filter(Boolean).join("  ·  ");
    const gate = f.gate ? f.gate : f.terminal ? `T${f.terminal}` : "—";
    let leaveHtml = "";
    if (f.status === "cancelled") {
      leaveHtml = `<span class="c-leave">CANCELLED</span>`;
    } else if (leave && leave.hasTravel) {
      const miss = leave.tooLate;
      leaveHtml = `<span class="c-leave${miss ? " miss" : ""}"><strong>${flapHtml(
        formatTime(leave.at, tz),
        5,
      )}</strong>${miss ? "TOO LATE" : ""}</span>`;
    } else if (leave && !leave.hasTravel) {
      leaveHtml = `<span class="c-leave"><strong>${formatTime(leave.at, tz)}</strong>EXCL. DRIVE</span>`;
    } else {
      leaveHtml = `<span class="c-leave">LEAVE BY —</span>`;
    }
    const cls = ["row", f.status, tooLate ? "late" : ""].filter(Boolean).join(" ");
    const label = tooLate && f.status !== "cancelled" && f.status !== "departed" ? "TOO LATE" : statusLabel(f.status);
    rows.push(`
      <div class="${cls}" role="row">
        <span class="c-time" role="cell">${sched ? flapHtml(formatTime(sched, tz), 5) : "—"}</span>
        <span class="c-est" role="cell">${est ? flapHtml(formatTime(est, tz), 5) : sched ? flapHtml(formatTime(sched, tz), 5) : "—"}</span>
        <span class="c-flight" role="cell">${flapHtml(f.flight, 4)}</span>
        <span class="c-dest" role="cell">
          <span class="dest-city">${escapeHtml(destCity)}</span>
          <span class="dest-meta">${escapeHtml(destMeta)}</span>
        </span>
        <span class="c-gate" role="cell">${flapHtml(String(gate).slice(0, 5), 2)}</span>
        ${leaveHtml}
        <span class="c-status" role="cell">${flapHtml(label, 7)}</span>
      </div>`);
  }

  if (!rows.length) {
    box.innerHTML = `<div class="message">EVERY LISTED DEPARTURE IS ALREADY TOO LATE TO MAKE WITH YOUR CURRENT DRIVE TIME AND BUFFERS. TURN ON TOO LATE TO SEE THEM GREYED OUT.${
      hidden ? ` (${hidden} HIDDEN)` : ""
    }</div>`;
    return;
  }
  box.innerHTML = rows.join("");
  if (animate) animateFlaps(box);
  box.dataset.hidden = String(hidden);
}

function cacheAgeLabel() {
  const at = state.meta.cachedAt || state.meta.fetched;
  if (!at) return null;
  const sec = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 1000));
  if (!Number.isFinite(sec)) return null;
  if (sec < 60) return `CACHE ${sec}S`;
  const m = Math.floor(sec / 60);
  return `CACHE ${m}M`;
}

function renderFooter() {
  const bits = [];
  if (state.meta.demo) bits.push("SRC DEMO");
  else bits.push(state.meta.source ? `SRC ${state.meta.source.toUpperCase()}` : "SRC —");
  if (state.meta.demo) bits.push("EXAMPLE DATA");
  if (state.loading.flights) bits.push("REFRESHING BOARD");
  if (state.meta.truncated) bits.push("TRUNCATED 50 / FREE TIER");
  if (state.travel?.available) bits.push("RTE OSRM DRIVING");
  else bits.push("RTE OFF");
  const visible = $("#rows")?.querySelectorAll(".row")?.length || 0;
  const hidden = Number($("#rows")?.dataset.hidden || 0);
  if (visible) bits.push(`${visible} SHOWN`);
  if (hidden) bits.push(`${hidden} TOO LATE HIDDEN`);
  if (state.meta.error) bits.push("ERR");
  const age = cacheAgeLabel();
  if (age) bits.push(age);
  const q = state.meta.quota;
  if (q && Number.isFinite(q.remaining) && Number.isFinite(q.limit)) {
    bits.push(`QRY ${q.remaining}/${q.limit}`);
  }
  $("#footer-msg").textContent = bits.join("  ·  ");
  $("#footer-msg").title = state.meta.notice || "";
}

function bind() {
  $("#btn-airport").addEventListener("click", () => openDialog("dlg-airport"));
  $("#btn-geo").addEventListener("click", () => {
    state._userPicked = false;
    requestGeo({ alsoSetAirport: true });
  });
  $("#btn-geo-2").addEventListener("click", () => {
    requestGeo({ alsoSetAirport: !state.airport || !state._userPicked });
    $("#dlg-loc").close();
  });
  $("#btn-loc").addEventListener("click", () => openDialog("dlg-loc"));
  $("#btn-settings").addEventListener("click", () => openDialog("dlg-settings"));
  $("#btn-late").addEventListener("click", () => {
    state.settings.showLate = !state.settings.showLate;
    saveStore();
    renderHeader();
    renderBoard(false);
  });
  $("#q-airport").addEventListener("input", (e) => renderAirportResults(e.target.value));
  $("#btn-geocode").addEventListener("click", () => {
    const q = $("#q-place").value.trim();
    if (q) lookupPlace(q);
  });
  $("#q-place").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const q = $("#q-place").value.trim();
      if (q) lookupPlace(q);
    }
  });
  $("#form-settings").addEventListener("change", applySettingsFromForm);
  $("#btn-reset").addEventListener("click", () => {
    state.settings = { ...DEFAULTS };
    fillSettings();
    saveStore();
    renderHeader();
    renderBoard(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      openDialog("dlg-airport");
    }
  });
}

async function init() {
  loadStore();
  bind();
  renderHeader();
  renderBoard(false);
  renderFooter();
  window.setInterval(() => {
    renderClocks();
    renderFooter();
    state.tick += 1;
    if (state.tick % 15 === 0) renderBoard(false);
  }, 1000);
  window.setInterval(() => {
    if (state.airport) loadFlights();
  }, 60 * 60 * 1000);

  try {
    await loadDataFiles();
  } catch (e) {
    $("#rows").innerHTML = `<div class="error">FAILED TO LOAD AIRPORT DIRECTORY. ${escapeHtml(e.message || e)}</div>`;
    return;
  }

  if (state._wantIata && state.byIata.has(state._wantIata)) {
    state._userPicked = true;
    setAirport(state.byIata.get(state._wantIata), { persist: false, userPicked: true });
  }

  if (state.origin && state.airport) {
    loadTravel();
  }

  // Closest airport: try geo when nothing is saved yet.
  if (!state.airport) {
    requestGeo({ alsoSetAirport: true });
  }

  renderHeader();
  if (!state.airport) renderBoard(false);
}

init();
