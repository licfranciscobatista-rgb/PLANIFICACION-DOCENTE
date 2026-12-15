import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseWeeklyCourseSchedule } from '../src/lib/course-schedule';

test('convierte bloques por día en un patrón semanal ordenado', () => {
  assert.deepEqual(parseWeeklyCourseSchedule({ 1: '3, 1', 3: '2; 4' }), [
    { weekday: 1, blocks: [1, 3] },
    { weekday: 3, blocks: [2, 4] },
  ]);
});

test('rechaza bloques fuera de rango, duplicados y separadores inválidos', () => {
  assert.throws(() => parseWeeklyCourseSchedule({ 1: '0, 2' }), /números únicos del 1 al 12/);
  assert.throws(() => parseWeeklyCourseSchedule({ 2: '3, 3' }), /números únicos del 1 al 12/);
  assert.throws(() => parseWeeklyCourseSchedule({ 5: '2 4' }), /separados por coma/);
});
