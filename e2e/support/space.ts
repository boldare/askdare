/**
 * Mission Control's APIs for the e2e tests (e2e/servers/space-apis.mjs): wheretheiss.at, Launch
 * Library 2 and NASA's APOD, answered from recorded JSON, so no test calls the real ones.
 */
export const SPACE_APIS_PORT = 4150;
export const SPACE_APIS = `http://127.0.0.1:${SPACE_APIS_PORT}`;
