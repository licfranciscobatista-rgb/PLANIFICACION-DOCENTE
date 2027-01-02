import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { plan } from '../src/lib/engine';
import { overlappingPeriods, proposedDates } from '../src/lib/period-dates';
import { RegistroService } from '../src/lib/service';

const dates = (period: string, startDate: string, endDate: string) => ({
  period,
  startDate,
  endDate,
});
const P2 = dates('P2', '2026-10-01', '2027-01-20');

test('un período nuevo se propone a continuación de los que ya están, sin cruzarse', () => {
  assert.deepEqual(proposedDates('P3', [P2]), { startDate: '2027-01-21', endDate: '2027-03-22' });
  const P4 = dates('P4', '2027-04-01', '2027-06-20');
  assert.deepEqual(proposedDates('P3', [P4, P2]), {
    startDate: '2027-01-21',
    endDate: '2027-03-31',
  });
  const later = dates('P2', '2026-11-16', '2027-01-20');
  assert.deepEqual(proposedDates('P1', [later]), {
    startDate: '2026-10-01',
    endDate: '2026-11-15',
  });
  // P2 empieza el primer día que admite el registro: no queda lugar para P1 y no se inventa.
  assert.deepEqual(proposedDates('P1', [P2]), { startDate: '', endDate: '' });
  for (const period of ['P1', 'P3'])
    assert.deepEqual(
      overlappingPeriods({ period, ...proposedDates(period, [later, P4]) }, [later, P4]),
      [],
      period,
    );
});

test('un período con otro nombre no se compara: puede abarcar todo el año', () => {
  assert.deepEqual(overlappingPeriods(dates('Año', '2026-10-01', '2027-06-20'), [P2]), []);
  assert.deepEqual(overlappingPeriods(dates('P1', '2026-10-01', '2026-10-01'), [P2]), [P2]);
});

let db: DBAdapter;
let service: RegistroService;
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-11-18' });
});
after(() => db.close());

test('la nota del plan inicial no habla del libro de un docente, tampoco en cuentas anteriores', async () => {
  const owner = 'nota-anterior';
  assert.doesNotMatch((await service.bootstrap(owner)).plan.note ?? '', /Matemática|libro/);
  await db.query(
    `UPDATE evaluation_plans SET config=jsonb_set(config,'{note}',to_jsonb($2::text)) WHERE owner_id=$1`,
    [
      owner,
      'P2 · configuración del libro de Matemática: 35 puntos en exámenes (15 + 20). P3 y P4 requieren sus propios planes antes de usarse como reglas reales.',
    ],
  );
  assert.equal((await service.bootstrap(owner)).plan.note, plan().note);
});
