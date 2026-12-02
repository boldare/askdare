import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  // SigV4 signs with node:crypto: askdare runs on the Node.js runtime only.
  platform: 'node',
  fixedExtension: false,
  target: 'es2023',
  dts: true,
  sourcemap: false,
  clean: true,
});
