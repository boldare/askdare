import { fileURLToPath } from 'node:url';

// Shared by vitest.config.ts and vitest.smoke.config.ts, so both run from source without a build.

const source = (path: string): string =>
  fileURLToPath(new URL(`./packages/askdare/src/${path}`, import.meta.url));

// The skin imports the public entry, as an ejected copy does (ADR-0011).
export const askdareReact = {
  find: /^@boldare\/askdare\/react$/,
  replacement: source('react/headless.ts'),
};

// The contract suites, as add-ons import them, without building the package first.
export const askdareTesting = {
  find: /^@boldare\/askdare\/testing$/,
  replacement: source('testing/index.ts'),
};

// The server entry, for an add-on's tests through `createChatHandler` (a live channel's, say):
// from source, so its classes and the core entry's are one, as they are between the built entries.
export const askdareNext = {
  find: /^@boldare\/askdare\/next$/,
  replacement: source('next/index.ts'),
};

// The core entry for add-ons, from the same source as the suites: a class such as
// VersionConflictError is then one class, as it is between the built entries.
export const askdare = {
  find: /^@boldare\/askdare$/,
  replacement: source('index.ts'),
};
