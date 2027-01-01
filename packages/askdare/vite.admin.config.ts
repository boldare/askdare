import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { markedLexerOnly } from './scripts/marked-lexer-only.ts';

// The admin console (ADR-0032, decision 7): a Preact app of its own, inlined into its own generated
// module by scripts/inline-assets.mjs and loaded only when `admin.console` is on.
export default defineConfig({
  // Answers render with the chat's own sanitized Markdown (src/react/markdown.tsx), which uses
  // marked's Lexer alone, as the widget does (scripts/marked-lexer-only.ts).
  plugins: [markedLexerOnly],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  // The sources say `@jsxImportSource preact`; this makes sure the build agrees. The Markdown
  // renderer is written with React's API; React resolves to the little of Preact it uses.
  resolve: {
    alias: [
      { find: /^react\/jsx-(dev-)?runtime$/, replacement: 'preact/jsx-runtime' },
      {
        find: /^react$/,
        replacement: fileURLToPath(new URL('./src/admin-console/react-shim.ts', import.meta.url)),
      },
    ],
  },
  build: {
    outDir: '.assets/admin',
    emptyOutDir: true,
    target: 'es2022',
    minify: true,
    // Chunks loaded on first use: the Markdown renderer, the Live view (at sign-in, for a user who
    // may answer live chats), its Settings (`livesettings`, loaded by the Live chunk the first time
    // they open), the Tests view and the draft of a test case. What they share with
    // the page is split out: Preact (`shared`) and the console's own API client and small parts
    // (`common`). scripts/inline-assets.mjs names each file by its content, points each at the
    // others, and refuses any other set of files.
    rolldownOptions: {
      output: {
        minify: true,
        chunkFileNames: (chunk) =>
          chunk.isDynamicEntry
            ? `${chunk.name.replace(/[^a-z]/g, '')}.js`
            : chunk.moduleIds.some((id) => /[\\/]node_modules[\\/]preact[\\/]/.test(id))
              ? 'shared.js'
              : 'common.js',
      },
    },
    sourcemap: false,
    cssCodeSplit: false,
    lib: {
      entry: 'src/admin-console/main.tsx',
      formats: ['es'],
      fileName: () => 'console.js',
      cssFileName: 'console',
    },
  },
});
