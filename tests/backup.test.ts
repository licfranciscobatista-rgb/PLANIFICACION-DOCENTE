import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { BACKUP_TABLES, NOT_IN_BACKUP } from '../src/lib/backup';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { dataset } from './support/api-matrix';

let db: DBAdapter;
let service: RegistroService;

before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today: () => '2026-11-20' });
});
after(() => db.close());

test('el respaldo cubre todas las tablas con datos del docente', async () => {
  const tables = (
    await db.query<{ name: string }>(
      "SELECT DISTINCT table_name AS name FROM information_schema.columns WHERE table_schema='public' AND column_name='owner_id' ORDER BY 1",
    )
  ).rows.map((row) => row.name);
  assert.deepEqual(
    tables.filter((table) => !BACKUP_TABLES.includes(table) && !(table in NOT_IN_BACKUP)),
    [],
    'tablas sin respaldo: agrégalas en src/lib/backup.ts',
  );
});

test('el respaldo lleva cada columna y ningún dato de otra cuenta', async () => {
  await dataset(db, service, 'respaldo-otra', 'AJENO');
  const mine = await dataset(db, service, 'respaldo', 'PROPIO');
  await service.saveDailyAssessment('respaldo', {
    requestId: 'r-1',
    courseId: mine.main.id,
    date: '2026-11-10',
    block: 2,
    revision: 1,
    assessmentRevision: 0,
    skip: ['behavior'],
    rows: mine.main.students.map((student) => ({
      studentId: student.id,
      participation: 8,
      behavior: null,
      discipline: 9.5,
    })),
  });
  const backup = await service.exportData('respaldo');
  assert.ok(!JSON.stringify(backup).includes('AJENO'));
  const [mark] = backup.attendance;
  assert.equal(mark!.participation, 8);
  assert.equal(mark!.discipline, 9.5);
  assert.deepEqual(backup.sessions.find((row) => row.date === '2026-11-10')!.skipped_dimensions, [
    'behavior',
  ]);
  assert.equal(backup.curriculumSequences.length, 1);
  assert.equal(backup.familyMessages.length, 1);
  assert.equal(backup.teachingResources.length, 1);
  assert.equal(backup.closedRules.length, 1);
  for (const [name, rows] of Object.entries(backup))
    if (Array.isArray(rows))
      for (const row of rows as Record<string, unknown>[])
        assert.ok(!('owner_id' in row), `${name} no debe repetir la cuenta en cada fila`);
});
