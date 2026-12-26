import { defineConfig } from '@playwright/test';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Recorridos completos en un navegador real: escriben en la base, así que usan su propio servidor y
// una demo nueva, aparte de las pruebas de pantalla. `npm run test:flujos` compila y las ejecuta.
const port = Number(process.env.FLUJOS_PORT || 3220);
const databaseRoot = path.join(os.tmpdir(), 'registro-docente-ui');
const databaseName = 'flujos';
if (!process.env.TEST_WORKER_INDEX)
  rmSync(path.join(databaseRoot, databaseName), { recursive: true, force: true });

export default defineConfig({
  testDir: 'tests/flujos',
  timeout: 60_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: 'test-results/flujos',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // UI_BROWSER_PATH usa un navegador ya instalado en otra ruta, como en un contenedor.
    ...(process.env.UI_BROWSER_PATH
      ? { launchOptions: { executablePath: process.env.UI_BROWSER_PATH } }
      : { channel: process.env.UI_BROWSER_CHANNEL || 'msedge' }),
    viewport: { width: 1280, height: 800 },
    locale: 'es-DO',
    timezoneId: 'America/Santo_Domingo',
    reducedMotion: 'reduce',
    actionTimeout: 10_000,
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
    },
  },
});
