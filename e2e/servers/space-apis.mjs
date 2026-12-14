// Mission Control's three APIs for the e2e tests, from JSON and XML recorded on 2026-12-04
// (e2e/fixtures/space/): the site reaches them through SPACE_*_URL (site/examples/space/apis.ts),
// so no test ever calls wheretheiss.at, The Space Devs or NASA.
//
// /wheretheiss/…      the ISS over Kraków, observed now
// /launch-library/…   the next launches, moved so the first one is a day and a bit from now
// /apod/…             the feed (2–4 December 2026), 1 December from the JSON route, and 1 January
//                     2000 answering 500, for the tests of an API that fails
// GET /health, and GET /debug/requests for how many requests each path got.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const PORT = Number(process.env.SPACE_APIS_PORT ?? 4150);
const fixture = (name) =>
  readFileSync(new URL(`../fixtures/space/${name}`, import.meta.url), 'utf8');

const satellite = JSON.parse(fixture('wheretheiss-satellite.json'));
const coordinates = fixture('wheretheiss-coordinates.json');
const upcoming = JSON.parse(fixture('launch-library-upcoming.json'));
const feed = fixture('apod-feed.xml');
const day = fixture('apod-261201.json');

/** Requests per path, so tests can see what the cache saved. */
const requests = {};

const send = (response, status, type, body) => {
  response.writeHead(status, { 'content-type': type });
  response.end(body);
};
const json = (response, status, body) =>
  send(
    response,
    status,
    'application/json',
    typeof body === 'string' ? body : JSON.stringify(body),
  );

/** The recorded launches, all moved by the same amount so the first is 26 h 13 min away. */
function launchesNow() {
  const first = Date.parse(upcoming.results[0].net);
  const shift = Date.now() + (26 * 60 + 13) * 60_000 - first;
  const moved = (value) => (value ? new Date(Date.parse(value) + shift).toISOString() : value);
  return {
    ...upcoming,
    results: upcoming.results.map((launch) => ({
      ...launch,
      net: moved(launch.net),
      window_start: moved(launch.window_start),
      window_end: moved(launch.window_end),
    })),
  };
}

createServer((request, response) => {
  const { pathname } = new URL(request.url ?? '/', `http://localhost:${PORT}`);
  if (pathname === '/health') return json(response, 200, { ok: true });
  if (pathname === '/debug/requests') return json(response, 200, requests);
  requests[pathname] = (requests[pathname] ?? 0) + 1;
  if (pathname === '/wheretheiss/v1/satellites/25544') {
    return json(response, 200, { ...satellite, timestamp: Math.floor(Date.now() / 1000) });
  }
  if (pathname.startsWith('/wheretheiss/v1/coordinates/')) return json(response, 200, coordinates);
  if (pathname === '/launch-library/2.3.0/launches/upcoming/') {
    return json(response, 200, launchesNow());
  }
  if (pathname === '/apod/feed/apod-basic/') {
    return send(response, 200, 'application/rss+xml; charset=UTF-8', feed);
  }
  if (pathname === '/apod/wp-json/wp/v2/apod-basic/261201') return json(response, 200, day);
  if (pathname === '/apod/wp-json/wp/v2/apod-basic/000101') {
    return json(response, 500, { code: 'internal_server_error' });
  }
  json(response, 404, { code: 'rest_no_route' });
}).listen(PORT, '127.0.0.1', () => console.log(`space APIs on http://127.0.0.1:${PORT}`));
