import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { PRODUCTION_VARIABLES } from './support/entorno';

const run = promisify(execFile);

test('al publicar en Render, las pruebas no ven la base ni las claves de producción', async () => {
  const { scripts } = JSON.parse(await readFile('package.json', 'utf8'));
  // Render compila con `npm test`: si la suite falla allí, no se publica nada.
  assert.match(await readFile('render.yaml', 'utf8'), /buildCommand: .*npm test/);
  const preload = '--import ./tests/support/entorno.ts';
  assert.ok(scripts.test.includes(preload), 'npm test debe cargar tests/support/entorno.ts');

  const secret = 'valor-de-produccion';
  const { stdout } = await run(
    process.execPath,
    ['--import', 'tsx', ...preload.split(' '), '-e', 'console.log(JSON.stringify(process.env))'],
    {
      env: {
        ...process.env,
        ...Object.fromEntries(PRODUCTION_VARIABLES.map((name) => [name, secret])),
      },
    },
  );
  const visible = Object.entries(JSON.parse(stdout) as Record<string, string>)
    .filter(([, value]) => value === secret)
    .map(([name]) => name);
  assert.deepEqual(visible, []);
});

test('cada variable que declara render.yaml queda fuera de las pruebas o no es sensible', async () => {
  const declared = [...(await readFile('render.yaml', 'utf8')).matchAll(/- key: (\w+)/g)].map(
    ([, name]) => name!,
  );
  const harmless = ['NODE_VERSION', 'NODE_ENV', 'APP_TIMEZONE'];
  assert.ok(declared.length > harmless.length);
  assert.deepEqual(
    declared.filter(
      (name) =>
        !harmless.includes(name) && !(PRODUCTION_VARIABLES as readonly string[]).includes(name),
    ),
    [],
  );
});
