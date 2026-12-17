import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTeacherCalendar } from '../src/lib/ical';
import type { Activity, Course, EvaluationPlan, TeacherTimetable } from '../src/lib/model';

const course = {
  id: 'c1',
  code: '4A',
  name: 'Cuarto A',
  subject: 'Matemática',
  students: [],
} as Course;
const plans = [
  { period: 'P1', startDate: '2026-08-24', endDate: '2026-10-30' },
  { period: 'P2', startDate: '2026-11-02', endDate: '2027-01-29' },
] as EvaluationPlan[];
const timetable: TeacherTimetable = {
  revision: 1,
  blockTimes: [{ block: 2, startTime: '8:45', endTime: '09:30' }],
  entries: [{ id: 'e1', weekday: 3, block: 2, startTime: '', endTime: '', courseId: 'c1' }],
};
const activity = () =>
  ({
    id: 'a1',
    courseId: 'c1',
    period: 'P2',
    title: 'Prueba, unidad 2',
    date: '2026-12-16',
    block: 2,
    description: '',
  }) as Activity;

const lines = (text: string) => text.replace(/\r\n /g, '').split('\r\n');

test('exporta clases semanales, actividades y períodos en formato iCalendar', () => {
  const { text, events } = buildTeacherCalendar({
    courses: [course],
    activities: [activity(), { ...activity(), id: 'a2', block: 9, date: '2026-12-18' }],
    plans,
    timetable,
    today: '2026-12-17',
    now: new Date('2026-12-17T15:00:00.123Z'),
  });
  assert.equal(events, 7);
  assert.ok(text.endsWith('END:VCALENDAR\r\n'));
  const all = lines(text);
  assert.equal(all[0], 'BEGIN:VCALENDAR');
  // Primer miércoles desde el inicio del año escolar, repetido hasta el último cierre.
  assert.ok(all.includes('DTSTART:20260826T084500'));
  assert.ok(all.includes('RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270129T235959'));
  assert.ok(all.includes('SUMMARY:Clase 4A'));
  // Actividad con hora de su bloque, y la coma escapada.
  assert.ok(all.includes('DTSTART:20261216T084500'));
  assert.ok(all.includes('SUMMARY:4A: Prueba\\, unidad 2'));
  // Bloque sin hora: todo el día.
  assert.ok(all.includes('DTSTART;VALUE=DATE:20261218'));
  assert.ok(all.includes('DTEND;VALUE=DATE:20261219'));
  assert.ok(all.includes('SUMMARY:Cierre del período P2'));
  assert.ok(all.includes('DTSTAMP:20261217T150000Z'));
});

test('omite cursos ajenos, fechas vacías y corta líneas largas sin romper acentos', () => {
  const { text, events } = buildTeacherCalendar({
    courses: [course],
    activities: [
      { ...activity(), id: 'x', courseId: 'otro' },
      { ...activity(), id: 'y', date: '' },
      { ...activity(), id: 'z', title: 'Exposición '.repeat(12) },
    ],
    plans: [],
    timetable: null,
    today: '2026-12-17',
  });
  assert.equal(events, 1);
  for (const line of text.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75);
  assert.ok(lines(text).some((line) => line.startsWith('SUMMARY:4A: Exposición Exposición')));
  assert.ok(!text.includes('�'));
});
