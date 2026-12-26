import { defineConfig } from '@playwright/test';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Pruebas de pantalla y accesibilidad sobre la demo con una base nueva y una fecha fija.
// Antes de ejecutarlas hay que compilar: `npm run test:ui` lo hace.
//
// «pantallas» solo consulta y compara capturas. «flujos» crea cursos, notas y cierres, así que usa
// otro servidor y otra base: lo que escribe no puede alterar las capturas.
const port = Number(process.env.UI_PORT || 3210);
const flowPort = port + 1;
const databaseRoot = path.join(os.tmpdir(), 'registro-docente-ui');
const servidor = (serverPort: number, databaseName: string) => {
  if (!process.env.TEST_WORKER_INDEX)
    rmSync(path.join(databaseRoot, databaseName), { recursive: true, force: true });
  return {
    command: `node node_modules/next/dist/bin/next start -p ${serverPort} -H 127.0.0.1`,
    url: `http://127.0.0.1:${serverPort}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      // El servidor solo acepta guardados que vienen de su propia dirección.
      APP_URL: `http://127.0.0.1:${serverPort}`,
      DEMO_MODE: 'true',
      DEMO_TODAY: '2026-11-18',
      DEMO_DATABASE_ROOT: databaseRoot,
      DEMO_DATABASE_PATH: databaseName,
    },
  };
};

// Con `--project flujos` solo hace falta su servidor.
const pedidos = process.argv.flatMap((arg, index, all) =>
  arg.startsWith('--project=') ? [arg.slice(10)] : arg === '--project' ? [all[index + 1]] : [],
);
const incluye = (proyecto: string) => !pedidos.length || pedidos.includes(proyecto);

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
    channel: process.env.UI_BROWSER_CHANNEL || 'msedge',
    viewport: { width: 1280, height: 900 },
    locale: 'es-DO',
    timezoneId: 'America/Santo_Domingo',
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'pantallas',
      testIgnore: 'flujos/**',
      use: { baseURL: `http://127.0.0.1:${port}` },
    },
    {
      name: 'flujos',
      testMatch: 'flujos/**/*.spec.ts',
      use: { baseURL: `http://127.0.0.1:${flowPort}`, actionTimeout: 10_000 },
    },
  ],
  webServer: [
    ...(incluye('pantallas') ? [servidor(port, 'pantallas')] : []),
    ...(incluye('flujos') ? [servidor(flowPort, 'recorridos')] : []),
  ],
});
