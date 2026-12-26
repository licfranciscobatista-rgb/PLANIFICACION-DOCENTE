import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeReteachingAnalytics } from '../src/lib/classroom-analytics';
import type { Activity, Course, GradeRow, SpecificCompetency } from '../src/lib/model';

test('identifica competencias e indicadores críticos para reenseñanza, cruza ausentismo por día/bloque con bajas notas y sella incidencias en hora RD', () => {
  const course: Pick<Course, 'id' | 'code' | 'name' | 'educationLevel' | 'subject' | 'students'> = {
    id: 'c-analytics-1',
    code: '5A-MAT',
    name: '5.º A · Matemática',
    educationLevel: 'secundaria_c2_academica',
    subject: 'Matemática',
    students: [
      { id: 's1', courseId: 'c-analytics-1', externalId: 'M-1', number: 1, name: 'Ana Alta', active: true },
      { id: 's2', courseId: 'c-analytics-1', externalId: 'M-2', number: 2, name: 'Bruno Riesgo', active: true },
      { id: 's3', courseId: 'c-analytics-1', externalId: 'M-3', number: 3, name: 'Carla Riesgo', active: true },
      { id: 's4', courseId: 'c-analytics-1', externalId: 'M-4', number: 4, name: 'David Medio', active: true },
      { id: 's5', courseId: 'c-analytics-1', externalId: 'M-5', number: 5, name: 'Elena Retirada', active: false },
    ],
  };

  const competencies: SpecificCompetency[] = [
    { id: 'ce-1', courseId: course.id, position: 1, code: 'CE1', label: 'Comunicativa Matemática' },
    { id: 'ce-2', courseId: course.id, position: 2, code: 'CE2', label: 'Resolución de Problemas Algebraicos' },
  ];

  const activities: Activity[] = [
    {
      id: 'act-1',
      courseId: course.id,
      sharedId: null,
      period: 'P2',
      category: 'exam',
      title: 'Prueba de Ecuaciones',
      date: '2026-11-10',
      createdAt: null,
      block: 1,
      maxPoints: 100,
      scoringMode: 'points',
      rubric: [],
      indicatorPoints: [
        {
          indicatorId: 'ind-ecu',
          code: 'IL-2.1',
          label: 'Resuelve sistemas de ecuaciones lineales',
          competency: 'resolucion',
          points: 100,
        },
      ],
      description: '',
      sequenceCode: 'S2',
      evidence: '',
      instrument: '',
      purpose: '',
      competency: 'resolucion',
      indicator: 'Resuelve sistemas de ecuaciones lineales',
      activeForGrading: true,
      specificCompetencyId: 'ce-2',
      revision: 1,
    },
    {
      id: 'act-2',
      courseId: course.id,
      sharedId: null,
      period: 'P2',
      category: 'sequence',
      title: 'Exposición de Conceptos',
      date: '2026-11-12',
      createdAt: null,
      block: 2,
      maxPoints: 100,
      scoringMode: 'points',
      rubric: [],
      indicatorPoints: [
        {
          indicatorId: 'ind-com',
          code: 'IL-1.1',
          label: 'Explica propiedades con lenguaje matemático',
          competency: 'comunicativa',
          points: 100,
        },
      ],
      description: '',
      sequenceCode: 'S1',
      evidence: '',
      instrument: '',
      purpose: '',
      competency: 'comunicativa',
      indicator: 'Explica propiedades con lenguaje matemático',
      activeForGrading: true,
      specificCompetencyId: 'ce-1',
      revision: 1,
    },
  ];

  // En CE2 (act-1): 3 de 4 activos reprueban (<70) => 75% urgente!
  // En CE1 (act-2): 0 de 4 activos reprueban => 0% estable!
  const gradesByActivity: Record<string, GradeRow[]> = {
    'act-1': [
      { studentId: 's1', number: 1, name: 'Ana Alta', score: 92, criterionLevels: null, comment: '' },
      { studentId: 's2', number: 2, name: 'Bruno Riesgo', score: 48, criterionLevels: null, comment: '' },
      { studentId: 's3', number: 3, name: 'Carla Riesgo', score: 55, criterionLevels: null, comment: '' },
      { studentId: 's4', number: 4, name: 'David Medio', score: 64, criterionLevels: null, comment: '' },
    ],
    'act-2': [
      { studentId: 's1', number: 1, name: 'Ana Alta', score: 95, criterionLevels: null, comment: '' },
      { studentId: 's2', number: 2, name: 'Bruno Riesgo', score: 74, criterionLevels: null, comment: '' },
      { studentId: 's3', number: 3, name: 'Carla Riesgo', score: 72, criterionLevels: null, comment: '' },
      { studentId: 's4', number: 4, name: 'David Medio', score: 85, criterionLevels: null, comment: '' },
    ],
  };

  // Lunes (2026-11-02 y 2026-11-09 son lunes) Bloque 1 concentra ausencias de s2 y s3 (<80%)
  const attendanceRecords = [
    // Lunes Bloque 1 (alta inasistencia)
    { studentId: 's1', date: '2026-11-02', block: 1, status: 'P' as const },
    { studentId: 's2', date: '2026-11-02', block: 1, status: 'A' as const, comment: 'Llegó sin uniforme / inasistencia' },
    { studentId: 's3', date: '2026-11-02', block: 1, status: 'A' as const },
    { studentId: 's4', date: '2026-11-02', block: 1, status: 'P' as const },

    { studentId: 's1', date: '2026-11-09', block: 1, status: 'P' as const },
    { studentId: 's2', date: '2026-11-09', block: 1, status: 'A' as const },
    { studentId: 's3', date: '2026-11-09', block: 1, status: 'A' as const },
    { studentId: 's4', date: '2026-11-09', block: 1, status: 'P' as const },

    // Miércoles Bloque 2 (todos presentes)
    { studentId: 's1', date: '2026-11-04', block: 2, status: 'P' as const },
    { studentId: 's2', date: '2026-11-04', block: 2, status: 'P' as const, discipline: 3 },
    { studentId: 's3', date: '2026-11-04', block: 2, status: 'P' as const },
    { studentId: 's4', date: '2026-11-04', block: 2, status: 'P' as const },
  ];

  const report = computeReteachingAnalytics({
    course,
    period: 'P2',
    activities,
    gradesByActivity,
    specificCompetencies: competencies,
    attendanceRecords,
    followups: [
      {
        id: 'fol-1',
        studentId: 's2',
        entryDate: '2026-11-11',
        kind: 'plan_refuerzo',
        title: 'Acuerdo de nivelación',
        notes: 'Entregar cuaderno de ecuaciones',
        resolved: false,
      },
    ],
    blockTimes: [
      { block: 1, startTime: '08:00', endTime: '08:45' },
      { block: 2, startTime: '08:45', endTime: '09:30' },
    ],
    now: new Date('2026-12-18T13:15:00Z'), // 09:15 a. m. en America/Santo_Domingo
  });

  // 1. CE2 debe ser la prioridad #1 urgente (75% bajo 70), CE1 estable (0%)
  assert.equal(report.activeStudentsCount, 4);
  assert.equal(report.competencyGaps[0]?.code, 'CE2');
  assert.equal(report.competencyGaps[0]?.belowPassingPercent, 75);
  assert.equal(report.competencyGaps[0]?.priority, 'urgente');
  assert.equal(report.competencyGaps[1]?.code, 'CE1');
  assert.equal(report.competencyGaps[1]?.priority, 'estable');

  // 2. Indicador IL-2.1 primero con 75% bajo mínimo
  assert.equal(report.indicatorGaps[0]?.code, 'IL-2.1');
  assert.equal(report.indicatorGaps[0]?.belowPassingCount, 3);

  // 3. Hotspot horario: Lunes Bloque 1 (08:00–08:45) con 50% de inasistencia (4 de 8 marcas)
  assert.equal(report.attendanceCorrelation.hotspot?.weekdayLabel, 'Lunes');
  assert.equal(report.attendanceCorrelation.hotspot?.block, 1);
  assert.equal(report.attendanceCorrelation.hotspot?.absenceRatePercent, 50);
  assert.match(report.attendanceCorrelation.hotspot?.timeRange ?? '', /08:00/);

  // 4. Estudiantes en doble riesgo (s2 tiene 33.3% asist y 61 promedio; s3 tiene 33.3% asist y 63.5 promedio)
  assert.deepEqual(
    report.attendanceCorrelation.dualRiskStudents.map((s) => s.studentId),
    ['s2', 's3'],
  );
  assert.ok((report.attendanceCorrelation.scoreGapPoints ?? 0) > 15);

  // 5. Incidencias selladas con zona horaria America/Santo_Domingo y bloque horario
  assert.equal(report.incidents.length, 3);
  assert.match(report.emittedTimestamp, /America\/Santo_Domingo/);
  assert.match(report.incidentMarkdown, /Bloque 1 \(08:00–08:45\)/);
});
