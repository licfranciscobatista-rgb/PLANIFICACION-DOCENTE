import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import {
  attendanceAlertCounts,
  attendanceAlerts,
  attendanceLevel,
  attendanceStanding,
} from '../src/lib/attendance-alerts';

const counts = (over: Partial<Parameters<typeof attendanceStanding>[0]>) => ({
  present: 0,
  absent: 0,
  late: 0,
  excused: 0,
  pending: 0,
  sessions: 0,
  ...over,
});

test('clasifica la asistencia con el mínimo MINERD de 80 %', () => {
  assert.equal(attendanceLevel(79.9), 'critica');
  assert.equal(attendanceLevel(80), 'seguimiento');
  assert.equal(attendanceLevel(84.9), 'seguimiento');
  assert.equal(attendanceLevel(85), 'bien');
  assert.equal(attendanceLevel(null), null);
  assert.equal(attendanceLevel(Number.NaN), null);
});

test('una marca en blanco no borra el porcentaje y tres tardanzas cuentan como una falta', () => {
  const standing = attendanceStanding(
    counts({ present: 7, absent: 2, late: 3, pending: 1, sessions: 13 }),
  );
  assert.equal(standing.marked, 12);
  assert.equal(standing.percent, 75);
  assert.equal(standing.missed, 3);
  assert.equal(standing.level, 'critica');
});

test('no alarma con menos de diez clases marcadas', () => {
  const early = attendanceStanding(counts({ present: 1, absent: 1, sessions: 2 }));
  assert.equal(early.percent, 50);
  assert.equal(early.level, null);
});

test('lista solo estudiantes activos en riesgo, del más bajo al más alto', () => {
  const row = (id: string, number: number, present: number, active = true) => ({
    student: { id, number, name: `Estudiante ${number}`, active },
    ...counts({ present, absent: 20 - present, sessions: 20 }),
  });
  const alerts = attendanceAlerts([
    {
      courseId: 'c1',
      courseCode: '4A',
      rows: [row('a', 1, 16.4), row('b', 2, 19), row('d', 4, 8, false)],
    },
    { courseId: 'c2', courseCode: '4B', rows: [row('e', 7, 12)] },
  ]);
  assert.deepEqual(
    alerts.map((alert) => [alert.courseCode, alert.studentId, alert.level]),
    [
      ['4B', 'e', 'critica'],
      ['4A', 'a', 'seguimiento'],
    ],
  );
  assert.deepEqual(attendanceAlertCounts(alerts), { critica: 1, seguimiento: 1 });
});

const root = path.resolve('.local');
const directory = path.join(root, `attendance-alerts-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;
before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { demo: true, today: () => '2026-12-20' });
});
after(async () => {
  await db?.close();
  assert.ok(directory.startsWith(root + path.sep));
  await rm(directory, { recursive: true, force: true });
});

test('Inicio avisa del estudiante con faltas aunque tenga una clase sin marcar', async () => {
  const owner = 'attendance-alerts-teacher';
  const [course] = (await service.bootstrap(owner)).courses;
  const [first, second] = course!.students;
  const dates = Array.from({ length: 12 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
  for (const [day, date] of dates.entries()) {
    await service.saveAttendance(owner, {
      requestId: randomUUID(),
      courseId: course!.id,
      date,
      block: 1,
      revision: 0,
      lessonType: 'teoria',
      rows: course!.students.map((student) => ({
        studentId: student.id,
        status:
          student.id === first!.id && day < 4
            ? 'A'
            : student.id === second!.id && day === 0
              ? null
              : student.id === second!.id && day < 4
                ? 'A'
                : 'P',
      })),
    });
  }
  const alerts = await service.attendanceAlerts(owner);
  const byStudent = new Map(alerts.map((alert) => [alert.studentId, alert]));
  assert.equal(byStudent.get(first!.id)?.percent, 66.7);
  assert.equal(byStudent.get(first!.id)?.missed, 4);
  // Antes quedaba fuera de la alerta por la marca en blanco del primer día.
  assert.equal(byStudent.get(second!.id)?.percent, 72.7);
  assert.equal(byStudent.get(second!.id)?.pending, 1);
  assert.equal(alerts.length, 2);
});
