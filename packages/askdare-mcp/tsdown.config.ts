import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  // The MCP client runs on the server, on the Node.js runtime only.
  platform: 'node',
  fixedExtension: false,
  target: 'es2023',
  dts: true,
  sourcemap: false,
  clean: true,
});
