import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRegistroServiceOptions } from '../src/lib/service-options';

test('las rutas comparten la misma configuración demo y respetan DEMO_SEED_ROSTER', () => {
  const options = createRegistroServiceOptions(true, {
    DEMO_TODAY: '2026-12-15',
    DEMO_NOTE: 'Entorno de demostración',
    DEMO_SEED_ROSTER: 'false',
  });

  assert.equal(options.demo, true);
  assert.equal(options.seedDemoRoster, false);
  assert.equal(options.today?.(), '2026-12-15');
  assert.equal(options.demoNote, 'Entorno de demostración');
});

test('la configuración de producción no habilita opciones exclusivas de demo', () => {
  const options = createRegistroServiceOptions(false, {
    DEMO_TODAY: '2026-12-15',
    DEMO_NOTE: 'No debe aplicarse',
    DEMO_SEED_ROSTER: 'true',
  });

  assert.equal(options.demo, false);
  assert.equal(options.seedDemoRoster, undefined);
  assert.equal(options.today, undefined);
  assert.equal(options.demoNote, undefined);
});
