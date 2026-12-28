import { react } from '@digitalcanopy/eslint-config/react';
import { staged } from '@digitalcanopy/eslint-config/staged';
import globals from 'globals';

// Ecosystem lint rollout migration (2026-12): monorepo root composition.
// Flat config does not cascade — the previous nested-only setup in
// apps/maps-web left packages/spatial and workers/gis-discovery-agent
// entirely unlinted, and the workspace-delegated lint script masked it.
// Single root config covers all workspaces with per-subtree environment
// scoping. Ratchet lives in the lint script (--max-warnings N).
export default [
  ...react,
  {
    // Browser app code.
    files: ['apps/maps-web/**/*.{ts,tsx,js,jsx}'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Node/worker-side code: spatial package, discovery worker, scripts.
    files: ['packages/spatial/**/*.{ts,js}', 'workers/**/*.{ts,js}', '**/scripts/**/*.{js,mjs,cjs,ts}', '**/*.config.{js,mjs,cjs,ts}'],
    languageOptions: { globals: { ...globals.node } },
  },
  staged,
  {
    settings: { react: { version: '19.2.8' } },
  },
  {
    ignores: [
      '**/dist/**', '**/coverage/**', '**/.next/**', '**/node_modules/**',
      'apps/maps-web/next-env.d.ts', 'apps/maps-web/public/maplibre/**',
    ],
  },
];
