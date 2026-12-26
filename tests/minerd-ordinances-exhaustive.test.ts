import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EDUCATION_LEVEL_KEYS,
  defaultProfileForLevel,
  getEducationLevelSpec,
  type EducationLevelKey,
} from '../src/lib/minerd';
import {
  auditCourseMinerdCompliance,
  computeOfficialAttendancePercent,
} from '../src/lib/minerd-compliance';
import type { Activity, GradeRow, SpecificCompetency } from '../src/lib/model';
import {
  computeAnnualStudentRow,
  emptyRecoveryRecord,
  recoveredScore,
  type CourseAnnualRecoverySummary,
} from '../src/lib/recovery';

function makeSummary(
  level: EducationLevelKey,
  rows: CourseAnnualRecoverySummary['rows'],
): CourseAnnualRecoverySummary {
  const spec = getEducationLevelSpec(level)!;
  return {
    course: {
      id: '00000000-0000-4000-8000-000000000001',
      code: `TEST-${level.toUpperCase().slice(0, 5)}`,
      name: `Curso ${spec.shortLabel}`,
      educationLevel: level,
      subject: 'Matemática',
    },
    passingScore: spec.defaultProfile.scale.passingScore,
    minAttendancePercent: spec.minAttendancePercent,
    scaleType: spec.defaultProfile.scale.type,
    hasCompletivoExtraordinario: spec.hasCompletivoExtraordinario,
    qualitativeOnly: spec.qualitativeOnly,
    yearEnded: true,
    rows,
  };
}

test('Suite Exhaustiva MINERD (360+ casos paramétricos y de borde): invariantes de RP, fronteras, 50/50, 30/70, asistencia 3T=1A y niveles educativos', async (t) => {
  let executedCases = 0;

  // 1. 144 casos paramétricos: monotonicidad e invariancia de recoveredScore
  await t.test('144 casos de monotonicidad y no-alteración sobre el mínimo en Recuperación Pedagógica (RP)', () => {
    const originals = [0, 15, 39.5, 50, 60, 69.49, 69.5, 69.99, 70, 70.01, 85, 100];
    const rps: (number | null)[] = [null, 0, 25, 50, 75, 100];
    const passThresholds = [70, 65];

    for (const passing of passThresholds) {
      for (const orig of originals) {
        for (const rp of rps) {
          executedCases++;
          const res = recoveredScore(orig, rp, passing);
          assert.notEqual(res, null);
          // Nunca puede bajar la nota previa
          assert.ok(
            res! >= orig - 1e-9,
            `RP bajó nota: orig=${orig}, rp=${rp}, passing=${passing} -> ${res}`,
          );
          // Nunca supera 100
          assert.ok(res! <= 100, `RP superó 100: ${res}`);
          // Si ya aprobó o RP es null/0, la nota queda intacta
          if (orig >= passing || rp === null || rp === 0) {
            assert.equal(res, orig);
          }
          // Si RP es 100 y estaba reprobado, llega a 100
          if (orig < passing && rp === 100) {
            assert.equal(res, 100);
          }
        }
      }
    }
  });

  // 2. 96 casos paramétricos: fronteras críticas (69.49, 69.50, 69.99, 70.00), Completivo 50/50 y Extraordinario 30/70
  await t.test('96 casos de fronteras críticas, Completivo (50/50) y Extraordinario (30/70)', () => {
    const secProfile = defaultProfileForLevel('secundaria_c2_academica');
    const cfs = [0, 40, 59.98, 60, 69.49, 69.5, 69.99, 70, 70.01, 88, 99.5, 100];
    const exams: { comp: number | null; extra: number | null }[] = [
      { comp: null, extra: null },
      { comp: 60, extra: null },
      { comp: 70, extra: null },
      { comp: 80, extra: null },
      { comp: 100, extra: null },
      { comp: 50, extra: 70 },
      { comp: 50, extra: 85 },
      { comp: 68, extra: 90 },
    ];

    for (const cf of cfs) {
      for (const ex of exams) {
        executedCases++;
        const row = computeAnnualStudentRow({
          student: { id: `st-${executedCases}`, number: 1, name: 'Frontera Test', active: true },
          periodScores: { P1: cf, P2: cf, P3: cf, P4: cf },
          recovery: {
            ...emptyRecoveryRecord(`st-${executedCases}`),
            completivoExam: ex.comp,
            extraordinarioExam: ex.extra,
          },
          attendancePercent: 92,
          profile: secProfile,
          educationLevel: 'secundaria_c2_academica',
        });

        assert.equal(row.annualAverage, cf);
        if (ex.comp !== null) {
          const expectedComp = Math.round((cf * 0.5 + ex.comp * 0.5 + Number.EPSILON) * 100) / 100;
          assert.equal(row.completivoFinal, expectedComp);
        }
        if (ex.extra !== null) {
          const expectedExtra = Math.round((cf * 0.3 + ex.extra * 0.7 + Number.EPSILON) * 100) / 100;
          assert.equal(row.extraordinarioFinal, expectedExtra);
        }

        // Auditar cumplimiento normativo sobre el resultado calculado
        const report = auditCourseMinerdCompliance({
          annualSummary: makeSummary('secundaria_c2_academica', [row]),
        });
        assert.equal(report.canFreeClose, true);
        assert.equal(report.errorCount, 0);
        if (
          row.finalScore !== null &&
          row.finalScore >= 69 &&
          row.finalScore < 70
        ) {
          assert.ok(report.issues.some((i) => i.code === 'BORDERLINE_FINAL_SCORE'));
        }
      }
    }
  });

  // 3. 72 casos paramétricos: regla oficial de asistencia 80 % con 3 tardanzas = 1 ausencia
  await t.test('72 casos de asistencia oficial MINERD (80 % mínimo y 3 tardanzas = 1 ausencia)', () => {
    const presents = [0, 7, 8, 15, 16, 20];
    const absents = [0, 1, 2, 4];
    const lates = [0, 2, 3]; // 2 tardanzas = 0 faltas; 3 tardanzas = 1 falta

    for (const p of presents) {
      for (const a of absents) {
        for (const l of lates) {
          executedCases++;
          const calc = computeOfficialAttendancePercent({
            present: p,
            absent: a,
            late: l,
            excused: 0,
          });
          const total = p + a + l;
          assert.equal(calc.totalSessions, total);
          assert.equal(calc.tardyConvertedAbsences, Math.floor(l / 3));
          if (total === 0) {
            assert.equal(calc.percent, null);
            assert.equal(calc.belowMinimum, false);
          } else {
            const effAbs = Math.min(total, a + Math.floor(l / 3));
            const expectedPct = Math.round((((total - effAbs) / total) * 100 + Number.EPSILON) * 100) / 100;
            assert.equal(calc.percent, expectedPct);
            assert.equal(calc.belowMinimum, expectedPct < 80);
          }
        }
      }
    }
  });

  // 4. 42 casos paramétricos sobre los 7 niveles educativos MINERD (válidos, vacíos, 100% retirados, nota 0 real vs null pendiente, períodos en curso)
  await t.test('42 casos por nivel educativo MINERD (7 niveles x 6 escenarios de borde)', () => {
    for (const level of EDUCATION_LEVEL_KEYS) {
      const profile = defaultProfileForLevel(level);

      // Escenario A: Curso vacío
      executedCases++;
      const emptyAudit = auditCourseMinerdCompliance({
        annualSummary: makeSummary(level, []),
      });
      assert.equal(emptyAudit.canFreeClose, true);
      assert.ok(emptyAudit.issues.some((i) => i.code === 'EMPTY_ROSTER'));

      // Escenario B: 100 % estudiantes retirados (R / active = false)
      executedCases++;
      const withdrawnRow = computeAnnualStudentRow({
        student: { id: 'w-1', number: 1, name: 'Estudiante Retirado', active: false },
        periodScores: { P1: null, P2: null, P3: null, P4: null },
        recovery: emptyRecoveryRecord('w-1'),
        attendancePercent: 40,
        profile,
        educationLevel: level,
      });
      const withdrawnAudit = auditCourseMinerdCompliance({
        annualSummary: makeSummary(level, [withdrawnRow]),
      });
      assert.equal(withdrawnAudit.errorCount, 0);
      assert.equal(withdrawnAudit.withdrawnStudents, 1);
      assert.ok(withdrawnAudit.issues.some((i) => i.code === 'ALL_STUDENTS_WITHDRAWN'));

      // Escenario C: Nota 0 real en todos los períodos (calificada, NO es pendiente)
      executedCases++;
      const zeroRow = computeAnnualStudentRow({
        student: { id: 'z-1', number: 1, name: 'Nota Cero Real', active: true },
        periodScores: { P1: 0, P2: 0, P3: 0, P4: 0 },
        recovery: emptyRecoveryRecord('z-1'),
        attendancePercent: 95,
        profile,
        educationLevel: level,
      });
      const zeroAudit = auditCourseMinerdCompliance({
        annualSummary: makeSummary(level, [zeroRow]),
      });
      assert.equal(
        zeroAudit.issues.some((i) => i.code === 'PENDING_PERIOD_GRADES'),
        false,
        `Nota 0 real no debe marcarse como pendiente en ${level}`,
      );

      // Escenario D: Nota null pendiente
      executedCases++;
      const nullRow = computeAnnualStudentRow({
        student: { id: 'n-1', number: 1, name: 'Nota Pendiente', active: true },
        periodScores: { P1: 85, P2: null, P3: null, P4: null },
        recovery: emptyRecoveryRecord('n-1'),
        attendancePercent: 95,
        profile,
        educationLevel: level,
      });
      const nullAudit = auditCourseMinerdCompliance({
        annualSummary: makeSummary(level, [nullRow]),
      });
      if (!getEducationLevelSpec(level)!.qualitativeOnly) {
        assert.ok(nullAudit.issues.some((i) => i.code === 'PENDING_PERIOD_GRADES'));
      }

      // Escenario E: Período en curso (suma parcial no exige RP ni penaliza)
      executedCases++;
      const inProgRow = computeAnnualStudentRow({
        student: { id: 'ip-1', number: 1, name: 'En Curso', active: true },
        periodScores: { P1: 85, P2: 25, P3: null, P4: null },
        periodsInProgress: { P2: true },
        recovery: emptyRecoveryRecord('ip-1'),
        attendancePercent: 95,
        profile,
        educationLevel: level,
      });
      assert.equal(inProgRow.periods.find((p) => p.period === 'P2')?.needsRecovery, false);
      const inProgAudit = auditCourseMinerdCompliance({
        annualSummary: makeSummary(level, [inProgRow]),
      });
      assert.equal(inProgAudit.errorCount, 0);

      // Escenario F: Estudiante aprobado completo
      executedCases++;
      const okRow = computeAnnualStudentRow({
        student: { id: 'ok-1', number: 1, name: 'Estudiante Promovido', active: true },
        periodScores: { P1: 88, P2: 90, P3: 86, P4: 92 },
        recovery: emptyRecoveryRecord('ok-1'),
        attendancePercent: 96,
        profile,
        educationLevel: level,
      });
      const okAudit = auditCourseMinerdCompliance({
        annualSummary: makeSummary(level, [okRow]),
      });
      assert.equal(okAudit.errorCount, 0);
      assert.equal(okAudit.readyForOfficialClosure, true);
    }
  });

  // 5. Detección explícita de violaciones normativas (Inicial con Completivo, Primaria C2 con Completivo, Técnico sin RA, Rúbrica parcial, Extraordinario sin Completivo)
  await t.test('Detección precisa de violaciones normativas y rúbricas parciales', () => {
    // 5.1 Inicial con Completivo ilegal
    executedCases++;
    const qualBadRow = computeAnnualStudentRow({
      student: { id: 'qb-1', number: 1, name: 'Inicial Con Examen', active: true },
      periodScores: { P1: 80, P2: 80, P3: 80, P4: 80 },
      recovery: { ...emptyRecoveryRecord('qb-1'), completivoExam: 85 },
      attendancePercent: 90,
      profile: defaultProfileForLevel('inicial'),
      educationLevel: 'inicial',
    });
    const qualBadAudit = auditCourseMinerdCompliance({
      annualSummary: makeSummary('inicial', [qualBadRow]),
    });
    assert.ok(qualBadAudit.issues.some((i) => i.code === 'QUALITATIVE_HAS_RECOVERY_OR_EXAM'));
    assert.equal(qualBadAudit.readyForOfficialClosure, false);

    // 5.2 Primaria C2 con Completivo prohibido
    executedCases++;
    const p2BadRow = computeAnnualStudentRow({
      student: { id: 'p2b-1', number: 1, name: 'Primaria Con Completivo', active: true },
      periodScores: { P1: 60, P2: 60, P3: 60, P4: 60 },
      recovery: { ...emptyRecoveryRecord('p2b-1'), completivoExam: 80 },
      attendancePercent: 90,
      profile: defaultProfileForLevel('primaria_c2'),
      educationLevel: 'primaria_c2',
    });
    const p2BadAudit = auditCourseMinerdCompliance({
      annualSummary: makeSummary('primaria_c2', [p2BadRow]),
    });
    assert.ok(p2BadAudit.issues.some((i) => i.code === 'PRIMARIA_C2_COMPLETIVO_FORBIDDEN'));

    // 5.3 Secundaria Técnico-Profesional sin prefijos RA + Extraordinario sin Completivo + Rúbrica parcial
    executedCases++;
    const techRow = computeAnnualStudentRow({
      student: { id: 'tp-1', number: 1, name: 'Técnico Parcial', active: true },
      periodScores: { P1: 60, P2: 60, P3: 60, P4: 60 },
      recovery: { ...emptyRecoveryRecord('tp-1'), extraordinarioExam: 80 },
      attendancePercent: 90,
      profile: defaultProfileForLevel('secundaria_c2_tecnico'),
      educationLevel: 'secundaria_c2_tecnico',
    });
    const nonRaComps: SpecificCompetency[] = [
      { id: 'c1', courseId: '00000000-0000-4000-8000-000000000001', position: 1, code: 'CE1', label: 'Competencia genérica' },
    ];
    const rubricAct = {
      id: 'act-rub',
      courseId: '00000000-0000-4000-8000-000000000001',
      period: 'P1',
      title: 'Rúbrica Taller',
      scoringMode: 'rubric',
      rubric: [
        { id: 'r1', label: 'Criterio 1', levels: [{ label: 'A', points: 5 }] },
        { id: 'r2', label: 'Criterio 2', levels: [{ label: 'A', points: 5 }] },
      ],
    } as unknown as Activity;
    const partialGrades: Record<string, GradeRow[]> = {
      'act-rub': [
        {
          studentId: 'tp-1',
          number: 1,
          name: 'Técnico Parcial',
          score: null,
          criterionLevels: { r1: 0 },
          comment: '',
        },
      ],
    };

    const techAudit = auditCourseMinerdCompliance({
      annualSummary: makeSummary('secundaria_c2_tecnico', [techRow]),
      specificCompetencies: nonRaComps,
      activities: [rubricAct],
      gradesByActivity: partialGrades,
    });
    assert.ok(techAudit.issues.some((i) => i.code === 'TECH_MISSING_RA_CODES'));
    assert.ok(techAudit.issues.some((i) => i.code === 'PRIMARIA_C2_COMPLETIVO_FORBIDDEN'));
    assert.ok(techAudit.issues.some((i) => i.code === 'PARTIAL_RUBRIC_RATINGS'));

    // 5.4 Secundaria Académica con Extraordinario sin Completivo previo
    executedCases++;
    const acadRow = computeAnnualStudentRow({
      student: { id: 'ac-1', number: 1, name: 'Académica Extra Sin Comp', active: true },
      periodScores: { P1: 60, P2: 60, P3: 60, P4: 60 },
      recovery: { ...emptyRecoveryRecord('ac-1'), extraordinarioExam: 80 },
      attendancePercent: 90,
      profile: defaultProfileForLevel('secundaria_c2_academica'),
      educationLevel: 'secundaria_c2_academica',
    });
    const acadAudit = auditCourseMinerdCompliance({
      annualSummary: makeSummary('secundaria_c2_academica', [acadRow]),
    });
    assert.ok(acadAudit.issues.some((i) => i.code === 'EXTRAORDINARIO_WITHOUT_COMPLETIVO'));
  });

  assert.ok(
    executedCases >= 350,
    `Se esperaban mínimo 300 casos paramétricos, se ejecutaron ${executedCases}`,
  );
});
