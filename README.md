# FLY

A Jason Bourne-era departures board for [fly.matthewlizak.pl](https://fly.matthewlizak.pl). The custom domain is not attached until the preview is approved.

The board uses [Departure Mono](https://departuremono.com/) by Helena Zhang, a pixel monospaced typeface made for tabular data and flight boards. The font is licensed under the SIL Open Font License 1.1 and is self-hosted (see `fonts/OFL.txt`).

## What it does

- Live departing flights for a chosen airport: flight, airline, destination, scheduled and estimated times, gate, and status.
- A single clock in the airport's local zone, labeled with that zone. UTC is optional and off by default (SET). Leave-by times use the airport's local zone.
- Defaults to the closest airport from the browser's location, or you can search thousands of airports worldwide by code, city, or name. The last airport and settings are saved in the browser.
- Driving time from your position to the terminal comes from the public [OSRM](https://project-osrm.org/) router, labeled as driving time and not including live traffic. If routing fails, the board says so and does not hide flights.
- A configurable park / inside buffer (default 15 minutes) plus arrive-before times (default 2 hours domestic, 3 hours international). Leave-by is departure minus those minus the drive. Flights you cannot make are hidden by default, with a TOO LATE toggle to show them greyed out.
- If you are already at the airport, lower the arrive-before times in SET so short-notice flights are not hidden.

## Flight data

Departures come from the [AirLabs Schedules API](https://airlabs.co/docs/schedules). The free plan allows 1,000 queries a month, returns at most 50 flights, and looks about 10 hours ahead.

Live results are cached for 30 minutes per airport (in-memory on a warm serverless instance, plus the CDN). AirLabs is called only when someone views an airport and that cache is stale. The status line shows remaining monthly queries (best-effort count for the current instance) and cache age. The browser refreshes the board every 30 minutes, not on a short poll.

If the remaining budget is down to 20 queries or fewer, the board falls back to labeled example data (or the last cached live board, if one is still in memory) and explains why. The EXAMPLE DATA banner appears only in that demo mode.

Without a key, the board also shows clearly labeled example rows. The key is stored as the Vercel env var `FLY_API_KEY` (or `AIRLABS_API_KEY`) and is never sent to the browser.

## Travel time

`GET /api/travel?from=lat,lon&to=lat,lon` proxies OSRM's public driving router and caches for 15 minutes. City fallback uses OpenStreetMap Nominatim via `GET /api/geocode?q=`. There is no invented fallback estimate: if routing is down, leave-by is marked "EXCL. DRIVE" and nothing is hidden as too late.

## Local preview

This is a static site plus Vercel serverless functions (`/api/*`). `npx vercel dev` is the supported way to run the API routes locally.
