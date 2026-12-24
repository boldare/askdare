import { configDefaults, defineConfig } from 'vitest/config';
import { askdare, askdareNext, askdareReact, askdareTesting } from './vitest.aliases.ts';

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: [askdareReact, askdareTesting, askdareNext, askdare] },
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.test.{ts,tsx}'],
          // So `askdare.css?raw` is the stylesheet's text in the skin's guard test.
          css: { include: [/askdare\.css/] },
          exclude: [...configDefaults.exclude, '**/*.preact.test.tsx'],
        },
      },
      {
        // The iframe builds the same components with Preact (vite.widget.config.ts).
        resolve: {
          alias: [
            askdareReact,
            { find: /^react-dom\/client$/, replacement: 'preact/compat/client' },
            { find: /^react-dom$/, replacement: 'preact/compat' },
            { find: /^react\/jsx-(dev-)?runtime$/, replacement: 'preact/jsx-runtime' },
            { find: /^react$/, replacement: 'preact/compat' },
          ],
        },
        test: {
          name: 'preact',
          include: ['packages/*/src/**/*.preact.test.tsx'],
          environment: 'happy-dom',
        },
      },
      {
        // The site's own server helpers (the console's sign-in), outside the published packages.
        test: {
          name: 'site',
          include: ['site/**/*.test.ts'],
          exclude: [...configDefaults.exclude, 'site/.next/**'],
        },
      },
      {
        // The release tooling: its list of packages against the workspace.
        test: {
          name: 'scripts',
          include: ['scripts/**/*.test.mjs'],
        },
      },
    ],
  },
});
