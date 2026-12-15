import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activeSchoolBlock,
  DEFAULT_SCHOOL_TIMEZONE,
  formatReportTimestamp,
  formatSchoolTime,
} from '../src/lib/school-clock';
import type { TeacherTimetable } from '../src/lib/model';

test('formatea la hora y el sello de reporte en la zona horaria oficial de República Dominicana', () => {
  // 2026-12-14T13:15:30Z = 09:15:30 a. m. en America/Santo_Domingo (UTC-4)
  const sample = new Date('2026-12-14T13:15:30Z');
  const timeText = formatSchoolTime(sample, DEFAULT_SCHOOL_TIMEZONE);
  assert.match(timeText, /09:15:30/);

  const stamp = formatReportTimestamp(sample, DEFAULT_SCHOOL_TIMEZONE);
  assert.match(stamp, /14\/12\/2026/);
  assert.match(stamp, /09:15/);
  assert.match(stamp, /America\/Santo_Domingo/);
});

test('detecta el bloque de clase activo y los minutos restantes según Mi jornada', () => {
  const timetable: TeacherTimetable = {
    revision: 1,
    blockTimes: [
      { block: 1, startTime: '08:00', endTime: '08:45' },
      { block: 2, startTime: '08:45', endTime: '09:30' },
    ],
    entries: [{ id: 'e-1', weekday: 1, block: 2, courseId: 'c-5a', startTime: '08:45', endTime: '09:30' }],
  };
  // Lunes 14 dic 2026, 09:10 a. m. RD (13:10 UTC) → Bloque 2 (08:45–09:30), quedan 20 min, curso 5A
  const inBlock2 = new Date('2026-12-14T13:10:00Z');
  const active = activeSchoolBlock(
    inBlock2,
    timetable,
    [{ id: 'c-5a', code: '5A' }],
    DEFAULT_SCHOOL_TIMEZONE,
  );
  assert.ok(active);
  assert.equal(active.block, 2);
  assert.equal(active.courseCode, '5A');
  assert.equal(active.minutesLeft, 20);

  // Fuera de horario (16:00 RD = 20:00 UTC) → null
  const afterSchool = new Date('2026-12-14T20:00:00Z');
  assert.equal(
    activeSchoolBlock(
      afterSchool,
      timetable,
      [{ id: 'c-5a', code: '5A' }],
      DEFAULT_SCHOOL_TIMEZONE,
    ),
    null,
  );
});
