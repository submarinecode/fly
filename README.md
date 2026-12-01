# FLY

A Jason Bourne-era departures board for [fly.matthewlizak.pl](https://fly.matthewlizak.pl). The custom domain is not attached until the preview is approved.

The board uses [Departure Mono](https://departuremono.com/) by Helena Zhang, a pixel monospaced typeface made for tabular data and flight boards. The font is licensed under the SIL Open Font License 1.1 and is self-hosted (see `fonts/OFL.txt`).

## What it does

- Live departing flights for a chosen airport: flight, airline, destination, scheduled and estimated times, gate, and status.
- Times in the airport's local zone, plus UTC and Central Time clocks in the header. Leave-by times use your browser's timezone.
- Defaults to the closest airport from the browser's location, or you can search thousands of airports worldwide by code, city, or name. The last airport and settings are saved in the browser.
- Driving time from your position to the terminal comes from the public [OSRM](https://project-osrm.org/) router, labeled as driving time and not including live traffic. If routing fails, the board says so and does not hide flights.
- A configurable park / inside buffer (default 15 minutes) plus arrive-before times (default 2 hours domestic, 3 hours international). Leave-by is departure minus those minus the drive. Flights you cannot make are hidden by default, with a TOO LATE toggle to show them greyed out.
- If you are already at the airport, lower the arrive-before times in SET so short-notice flights are not hidden.

## Flight data

Departures come from the [AirLabs Schedules API](https://airlabs.co/docs/schedules). The free plan needs no card, allows 1,000 queries a month, returns at most 50 flights, and looks about 10 hours ahead. This app caches responses for 5 minutes.

**To light up the board, add a free key:**

1. Sign up at [airlabs.co/signup](https://airlabs.co/signup).
2. Copy the API key.
3. In the Vercel project `fly` (team dengpilleds-projects), add `FLY_API_KEY` and redeploy or wait for the next refresh.

Without the key, the board shows clearly labeled **EXAMPLE DATA / DEMO** rows generated from the current time for the selected airport. They are not live flights. The banner and status line say so. Leave-by, TOO LATE, and travel time still run against those rows. If `FLY_API_KEY` is added later, the board switches to AirLabs. `AIRLABS_API_KEY` is accepted as an alias.

## Travel time

`GET /api/travel?from=lat,lon&to=lat,lon` proxies OSRM's public driving router and caches for 15 minutes. City fallback uses OpenStreetMap Nominatim via `GET /api/geocode?q=`. There is no invented fallback estimate: if routing is down, leave-by is marked "EXCL. DRIVE" and nothing is hidden as too late.

## Local preview

This is a static site plus Vercel serverless functions (`/api/*`). `npx vercel dev` is the supported way to run the API routes locally.
