import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attendanceAlertCounts,
  attendanceAlerts,
  attendanceLevel,
} from '../src/lib/attendance-alerts';

test('clasifica la asistencia con el mínimo MINERD de 80 %', () => {
  assert.equal(attendanceLevel(79.9), 'critica');
  assert.equal(attendanceLevel(80), 'seguimiento');
  assert.equal(attendanceLevel(84.9), 'seguimiento');
  assert.equal(attendanceLevel(85), 'bien');
  assert.equal(attendanceLevel(null), null);
  assert.equal(attendanceLevel(Number.NaN), null);
});

test('lista solo estudiantes activos en riesgo, del más bajo al más alto', () => {
  const student = (id: string, number: number, active = true) => ({
    id,
    number,
    name: `Estudiante ${number}`,
    active,
  });
  const alerts = attendanceAlerts([
    {
      courseId: 'c1',
      courseCode: '4A',
      rows: [
        { student: student('a', 1), attendancePercent: 82 },
        { student: student('b', 2), attendancePercent: 95 },
        { student: student('c', 3), attendancePercent: null },
        { student: student('d', 4, false), attendancePercent: 40 },
      ],
    },
    {
      courseId: 'c2',
      courseCode: '4B',
      rows: [{ student: student('e', 7), attendancePercent: 61.5 }],
    },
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
