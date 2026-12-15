import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildLedgerCsv,
  lpiCodeFromScore,
  lpiScoreFor,
  parseScoreColumnPaste,
} from '../src/lib/grade-capture-helpers';
import { csvCell } from '../src/lib/csv';
import type { TeacherLedgerSummary } from '../src/lib/model';

test('CSV neutraliza fórmulas en texto y conserva los valores numéricos', () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell(' \t@SUM(A1:A2)'), "' \t@SUM(A1:A2)");
  assert.equal(csvCell('-12'), "'-12");
  assert.equal(csvCell(-12), '-12');
  assert.equal(csvCell('Ana, "López"'), '"Ana, ""López"""');
});

test('convierte entre códigos L/P/I y puntos de una actividad', () => {
  assert.equal(lpiScoreFor('L', 20), 20);
  assert.equal(lpiScoreFor('P', 20), 13);
  assert.equal(lpiScoreFor('I', 20), 7);
  assert.equal(lpiCodeFromScore(18, 20), 'L');
  assert.equal(lpiCodeFromScore(13, 20), 'P');
  assert.equal(lpiCodeFromScore(6, 20), 'I');
  assert.equal(lpiCodeFromScore(null, 20), null);
});

test('pegar una columna desde Excel acepta decimales con coma, vacíos y códigos L/P/I', () => {
  const rows = [{ studentId: 's1' }, { studentId: 's2' }, { studentId: 's3' }, { studentId: 's4' }];
  const numeric = parseScoreColumnPaste('18,5\r\n20\r\n\r\n0\r\n', 0, rows, 20, false);
  assert.equal(numeric.error, undefined);
  assert.deepEqual(numeric.updates, [
    { studentId: 's1', score: 18.5 },
    { studentId: 's2', score: 20 },
    { studentId: 's3', score: null },
    { studentId: 's4', score: 0 },
  ]);

  const lpi = parseScoreColumnPaste('L\nP\nI', 1, rows, 10, true);
  assert.equal(lpi.error, undefined);
  assert.deepEqual(lpi.updates, [
    { studentId: 's2', score: 10 },
    { studentId: 's3', score: 6.5 },
    { studentId: 's4', score: 3.5 },
  ]);

  const invalid = parseScoreColumnPaste('10\n25', 0, rows, 20, false);
  assert.match(invalid.error ?? '', /no es válido/);
  assert.deepEqual(invalid.updates, []);
});

test('genera CSV con BOM UTF-8 y marca situación aprobatoria o en riesgo', () => {
  const summary: TeacherLedgerSummary = {
    period: 'P2',
    availablePeriods: ['P1', 'P2'],
    categories: [{ key: 'exam', label: 'Exámenes', weight: 100, expectedRaw: 100 }],
    groups: [],
    rows: [
      {
        course: { id: 'c1', code: '5A', name: 'Quinto A' },
        student: {
          id: 's1',
          courseId: 'c1',
          externalId: '1',
          number: 1,
          name: 'Ana, López',
          active: true,
        },
        categories: [
          {
            key: 'exam',
            label: 'Exámenes',
            weight: 100,
            rawEarned: 85,
            rawPossible: 100,
            expectedRaw: 100,
            graded: 1,
            pending: 0,
            denominator: 100,
            points: 85,
            observedDenominator: 100,
            observedPercent: 85,
            planIncomplete: false,
            provisional: false,
          },
        ],
        scores: [],
        rawTotal: 85,
        rawPossible: 100,
        bonusPoints: 0,
        bonusPossible: 0,
        weightedTotal: 85,
        finalized: true,
        observations: [],
      },
      {
        course: { id: 'c1', code: '5A', name: 'Quinto A' },
        student: {
          id: 's2',
          courseId: 'c1',
          externalId: '2',
          number: 2,
          name: 'Luis Pérez',
          active: true,
        },
        categories: [],
        scores: [],
        rawTotal: 62,
        rawPossible: 100,
        bonusPoints: 0,
        bonusPossible: 0,
        weightedTotal: 62,
        finalized: false,
        observations: [],
      },
    ],
    note: '',
  };
  const csv = buildLedgerCsv(summary, summary.rows, 70);
  assert.ok(csv.startsWith('\uFEFF'), 'incluye BOM UTF-8 para Excel');
  assert.match(csv, /"Ana, López",85,0,85,,Aprueba,Completo/);
  // 62 mientras el período sigue en curso es una suma parcial, no una nota baja.
  assert.match(csv, /Luis Pérez,,0,62,,En proceso,En proceso/);
  const closed = buildLedgerCsv(summary, [{ ...summary.rows[1]!, finalized: true }], 70);
  assert.match(closed, /Luis Pérez,,0,62,,En riesgo \(< 70\),Completo/);
});
