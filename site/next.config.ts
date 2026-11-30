import path from 'node:path';
import type { NextConfig } from 'next';

/** `/admin`, the console's sign-in: never indexed, cached, framed or named in a `Referer`. */
const ADMIN_HEADERS = [
  { key: 'Cache-Control', value: 'no-store' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
];

const config: NextConfig = {
  // The site lives in the pnpm monorepo and imports the workspace packages; point Turbopack at its root.
  turbopack: { root: path.join(__dirname, '..') },
  async headers() {
    return [
      { source: '/admin', headers: ADMIN_HEADERS },
      { source: '/admin/:path*', headers: ADMIN_HEADERS },
    ];
  },
};

export default config;
