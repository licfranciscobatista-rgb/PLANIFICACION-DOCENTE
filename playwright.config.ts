import { defineConfig } from '@playwright/test';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Pruebas de pantalla y accesibilidad sobre la demo con una base nueva y una fecha fija.
// Antes de ejecutarlas hay que compilar: `npm run test:ui` lo hace.
const port = Number(process.env.UI_PORT || 3210);
const databaseRoot = path.join(os.tmpdir(), 'registro-docente-ui');
const databaseName = 'pantallas';
if (!process.env.TEST_WORKER_INDEX)
  rmSync(path.join(databaseRoot, databaseName), { recursive: true, force: true });

export default defineConfig({
  testDir: 'tests/ui',
  timeout: 90_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: 'test-results/ui-playwright',
  snapshotPathTemplate: '{testDir}/capturas/{arg}-{platform}{ext}',
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' } },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: process.env.UI_BROWSER_CHANNEL || 'msedge',
    viewport: { width: 1280, height: 900 },
    locale: 'es-DO',
    timezoneId: 'America/Santo_Domingo',
    reducedMotion: 'reduce',
  },
  webServer: {
    command: `node node_modules/next/dist/bin/next start -p ${port} -H 127.0.0.1`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DEMO_MODE: 'true',
      DEMO_TODAY: '2026-11-18',
      DEMO_DATABASE_ROOT: databaseRoot,
      DEMO_DATABASE_PATH: databaseName,
      APP_URL: `http://127.0.0.1:${port}`,
    },
  },
});
