import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  // A transport for the browser that must also import in Node, where the app renders on the server.
  platform: 'neutral',
  fixedExtension: false,
  target: 'es2023',
  dts: true,
  sourcemap: false,
  clean: true,
  // Browser code: shipped at the size it costs a page, without core's comments and source paths.
  minify: true,
  deps: {
    // Core's internal ChatClient, inlined from source: a private package, never a dependency of
    // the published one (ADR-0043, decision 2).
    alwaysBundle: ['@boldare/askdare-client'],
  },
});
