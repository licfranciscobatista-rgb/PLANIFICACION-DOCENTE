import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { requireSameOrigin as assertImportSameOrigin } from '../src/lib/api-response';
import { createTestDatabase } from '../src/lib/db';
import { readLimitedFormData as readImportBoundedForm } from '../src/lib/limited-form';
import {
  applyGradebookWorkbookImport,
  previewGradebookWorkbookImport,
} from '../src/lib/gradebook-import';
import { buildGradebookWorkbook } from '../src/lib/gradebook-workbook';
import { defaultProfileForLevel } from '../src/lib/minerd';
import type { GradeRow } from '../src/lib/model';
import { RegistroService } from '../src/lib/service';

const root = path.resolve('.local');
const directory = path.join(root, `gradebook-import-${randomUUID()}`);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let service: RegistroService;

before(async () => {
  await mkdir(directory, { recursive: true });
  db = await createTestDatabase(path.join(directory, 'postgres'));
  service = new RegistroService(db, { today: () => '2026-12-18' });
});

after(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(root + path.sep));
  await rm(resolved, { recursive: true, force: true });
});

function elementsByLocal(rootNode: Document | Element, localName: string): Element[] {
  return Array.from(rootNode.getElementsByTagName('*')).filter((el) => el.localName === localName);
}

/**
 * Simula lo que hace Microsoft Excel / LibreOffice Calc al editar y re-guardar un `.xlsx`:
 * 1. Convierte todas las cadenas `t="inlineStr"` a una tabla global `xl/sharedStrings.xml` (`t="s"`).
 * 2. Permite mutar celdas específicas por hoja, fila (1-based) y columna (0-based), soportando
 *    también inyectar fórmulas cacheadas `<f>...</f><v>88.5</v>` o cadenas con coma decimal `"87,5"`.
 */
async function simulateExcelResaveWithEdits(
  originalBytes: Uint8Array,
  mutate?: (ctx: {
    setCell: (
      sheetIndex1Based: number,
      row1Based: number,
      col0Based: number,
      val:
        | { kind: 'number'; value: number }
        | { kind: 'string'; value: string }
        | { kind: 'formula'; formula: string; cached: string },
    ) => void;
  }) => void,
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(originalBytes);
  const sharedStrings: string[] = [];
  const sharedIndex = new Map<string, number>();

  const internString = (text: string): number => {
    const existing = sharedIndex.get(text);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(text);
    sharedIndex.set(text, idx);
    return idx;
  };

  const sheetDocs = new Map<number, { path: string; doc: Document }>();
  for (let i = 1; i <= 10; i++) {
    const p = `xl/worksheets/sheet${i}.xml`;
    const f = zip.file(p);
    if (!f) continue;
    const doc = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
    sheetDocs.set(i, { path: p, doc });
  }

  const colLetters = (zeroBased: number): string => {
    let n = zeroBased + 1;
    let out = '';
    while (n > 0) {
      out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  };

  if (mutate) {
    mutate({
      setCell(sheetIndex1Based, row1Based, col0Based, val) {
        const entry = sheetDocs.get(sheetIndex1Based);
        assert.ok(entry, `No existe sheet${sheetIndex1Based}.xml`);
        const { doc } = entry;
        let rowEl = elementsByLocal(doc, 'row').find(
          (r) => Number(r.getAttribute('r')) === row1Based,
        );
        if (!rowEl) {
          const sheetData = elementsByLocal(doc, 'sheetData')[0]!;
          rowEl = doc.createElement('row');
          rowEl.setAttribute('r', String(row1Based));
          sheetData.appendChild(rowEl);
        }
        const ref = `${colLetters(col0Based)}${row1Based}`;
        let cellEl = elementsByLocal(rowEl, 'c').find((c) => c.getAttribute('r') === ref);
        if (!cellEl) {
          cellEl = doc.createElement('c');
          cellEl.setAttribute('r', ref);
          rowEl.appendChild(cellEl);
        }
        while (cellEl.firstChild) cellEl.removeChild(cellEl.firstChild);
        cellEl.removeAttribute('t');

        if (val.kind === 'number') {
          const v = doc.createElement('v');
          v.appendChild(doc.createTextNode(String(val.value)));
          cellEl.appendChild(v);
        } else if (val.kind === 'formula') {
          const f = doc.createElement('f');
          f.appendChild(doc.createTextNode(val.formula));
          const v = doc.createElement('v');
          v.appendChild(doc.createTextNode(val.cached));
          cellEl.appendChild(f);
          cellEl.appendChild(v);
        } else {
          cellEl.setAttribute('t', 'inlineStr');
          const isNode = doc.createElement('is');
          const tNode = doc.createElement('t');
          tNode.appendChild(doc.createTextNode(val.value));
          isNode.appendChild(tNode);
          cellEl.appendChild(isNode);
        }
      },
    });
  }

  // Convertir todos los inlineStr de todas las hojas a sharedStrings (t="s") como hace Excel real
  const serializer = new XMLSerializer();
  for (const [, { path: sheetPath, doc }] of sheetDocs.entries()) {
    for (const c of elementsByLocal(doc, 'c')) {
      if (c.getAttribute('t') === 'inlineStr') {
        const text = elementsByLocal(c, 't')
          .map((t) => t.textContent ?? '')
          .join('');
        const sIdx = internString(text);
        while (c.firstChild) c.removeChild(c.firstChild);
        c.setAttribute('t', 's');
        const vNode = doc.createElement('v');
        vNode.appendChild(doc.createTextNode(String(sIdx)));
        c.appendChild(vNode);
      }
    }
    zip.file(sheetPath, serializer.serializeToString(doc));
  }

  const escapeXml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const ssXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('') +
    `</sst>`;
  zip.file('xl/sharedStrings.xml', ssXml);

  return zip.generateAsync({ type: 'uint8array' });
}

test('Round-trip bidireccional .xlsx: re-guardado estilo Excel (sharedStrings.xml, fórmulas cacheadas, decimales con coma), preservación de comentarios y omisión segura de rúbricas', async () => {
  const owner = 'xlsx-import-teacher';
  const boot = await service.bootstrap(owner);
  const activePeriod = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4'; // P2

  const customProfile = defaultProfileForLevel('secundaria_c2_academica');
  customProfile.preset = 'custom';
  customProfile.grading = {
    methods: ['points', 'rubric', 'checklist', 'scale'],
    defaultMethod: 'points',
  };

  const course = await service.createCourse(owner, {
    code: '5A-MAT',
    name: '5.º A · Matemática',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '5.º',
    section: 'A',
    subject: 'Matemática',
    shift: 'jornada_extendida',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
    evaluationProfile: customProfile,
  });

  const [s1, s2, s3] = await service.importRoster(owner, course.id, [
    { externalId: 'M-101', number: 1, name: 'Ana Belén Soto' },
    { externalId: 'M-102', number: 2, name: 'Bruno Díaz Peña' },
    { externalId: 'M-103', number: 3, name: 'Carla Jiménez' },
  ]);

  const boot2 = await service.bootstrap(owner);
  const comps = boot2.specificCompetencies.filter((c) => c.courseId === course.id);

  // Actividad 1: modo points (editable desde Excel)
  const actPoints = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period: activePeriod,
    category: 'exam',
    title: 'Parcial Trigonometría',
    date: '2026-11-05',
    maxPoints: 100,
    scoringMode: 'points',
    activeForGrading: true,
  });
  await service.assignSpecificCompetency(owner, {
    activityId: actPoints.id,
    specificCompetencyId: comps[0]!.id,
  });

  // Actividad 2: modo rubric (no debe sobrescribirse en importación plana; debe emitir warning si cambia)
  const actRubric = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: course.id,
    period: activePeriod,
    category: 'sequence',
    title: 'Proyecto Modelado',
    date: '2026-11-12',
    maxPoints: 20,
    scoringMode: 'rubric',
    activeForGrading: true,
    rubric: [
      {
        id: 'crit-local-1',
        label: 'Rigor demostrativo',
        levels: [
          { label: 'Inicial', points: 5, description: 'Plantea ecuaciones sin justificar pasos' },
          { label: 'Logrado', points: 20, description: 'Modela y demuestra con rigor completo' },
        ],
      },
    ],
  });
  await service.assignSpecificCompetency(owner, {
    activityId: actRubric.id,
    specificCompetencyId: comps[1]!.id,
  });

  const gv1 = await service.grades(owner, actPoints.id);
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: actPoints.id,
    revision: gv1.activity.revision,
    rows: [
      { studentId: s1!.id, score: 80, comment: 'Buen planteamiento inicial' },
      { studentId: s2!.id, score: 55, comment: 'Revisar identidades' },
      // s3 queda pendiente (null)
    ],
  });

  const gv2 = await service.grades(owner, actRubric.id);
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: actRubric.id,
    revision: gv2.activity.revision,
    rows: [
      { studentId: s1!.id, score: null, criterionLevels: { 'crit-local-1': 1 } },
      { studentId: s2!.id, score: null, criterionLevels: { 'crit-local-1': 0 } },
    ],
  });

  const teacher = await service.teacherProfile(owner);
  const freshBoot = await service.bootstrap(owner);
  const fullCourse = freshBoot.courses.find((c) => c.id === course.id)!;
  const annual = await service.annualRecovery(owner, course.id);
  const courseActs = freshBoot.activities.filter((a) => a.courseId === course.id);
  const gradesByActivity: Record<string, GradeRow[]> = {};
  for (const a of courseActs) {
    gradesByActivity[a.id] = (await service.grades(owner, a.id)).rows;
  }

  const exportedXlsx = await buildGradebookWorkbook({
    course: fullCourse,
    teacherProfile: teacher,
    schoolYear: '2026-2027',
    annualSummary: annual,
    activities: courseActs,
    specificCompetencies: comps,
    gradesByActivity,
  });

  // 0. Reimportar el mismo libro sin ediciones -> 0 cambios, canApply=false, 0 errores
  const zeroPreview = await previewGradebookWorkbookImport({
    bytes: exportedXlsx.bytes,
    course: fullCourse,
    activities: courseActs,
    gradesByActivity,
    annualSummary: annual,
  });
  assert.equal(zeroPreview.summary.blockedIssues, 0);
  assert.equal(zeroPreview.gradeChanges.length, 0);
  assert.equal(zeroPreview.recoveryChanges.length, 0);
  assert.equal(zeroPreview.canApply, false);

  // 1. Simular edición en Excel + re-guardado con sharedStrings.xml:
  // En sheet3 (P2): fila 4 son encabezados; filas 5, 6, 7 son s1, s2, s3.
  // Columna 4 (E) = Act.1 Parcial Trigonometría (points); Columna 5 (F) = Act.2 Proyecto Modelado (rubric).
  // En sheet6 (Sabana_Anual): fila 4 son encabezados; Columna 7 (H) = RP2.
  // Además agregamos encabezado "Ex. Completivo" en una columna extra al final de Sabana_Anual (col 21) para probar completivoExam!
  const editedBytes = await simulateExcelResaveWithEdits(exportedXlsx.bytes, ({ setCell }) => {
    // s1: fórmula cacheada <f>80+12.5</f><v>92.5</v> -> updated (80 -> 92.5)
    setCell(3, 5, 4, { kind: 'formula', formula: '80+12.5', cached: '92.5' });
    // s2: celda vacía "" -> por seguridad NO borra el 55 existente cuando allowClearExistingScores=false
    setCell(3, 6, 4, { kind: 'string', value: '' });
    // s3: decimal español con coma "87,5" -> added (null -> 87.5)
    setCell(3, 7, 4, { kind: 'string', value: '87,5' });
    // Intento de editar columna de rúbrica (col 5) de s1 -> debe generar warning INSTRUMENT_ACTIVITY_SKIPPED sin tocar rúbrica
    setCell(3, 5, 5, { kind: 'number', value: 18 });
    // En Sabana_Anual (sheet6): poner RP2 = 74 a Bruno (fila 6, col 7 = H)
    setCell(6, 6, 7, { kind: 'number', value: 74 });
    // Agregar columna "Ex. Completivo" en Sabana_Anual (fila 4, col 22) y asignar 78 a Bruno (fila 6, col 22)
    setCell(6, 4, 22, { kind: 'string', value: 'Ex. Completivo' });
    setCell(6, 6, 22, { kind: 'number', value: 78 });
  });

  const preview = await previewGradebookWorkbookImport({
    bytes: editedBytes,
    course: fullCourse,
    activities: courseActs,
    gradesByActivity,
    annualSummary: annual,
  });

  assert.equal(preview.summary.blockedIssues, 0);
  assert.equal(preview.summary.warnings, 1);
  assert.equal(preview.issues[0]?.code, 'INSTRUMENT_ACTIVITY_SKIPPED');
  assert.equal(preview.canApply, true);
  assert.equal(preview.summary.updatedGrades, 1); // Ana 80 -> 92.5
  assert.equal(preview.summary.addedGrades, 1); // Carla null -> 87.5
  assert.equal(preview.summary.clearedGrades, 0); // Bruno 55 protegido contra borrado accidental
  assert.equal(preview.summary.recoveryChanges, 2); // Bruno rp2=74 y completivoExam=78

  // Aplicar cambios reales a través de RegistroService
  const applied = await applyGradebookWorkbookImport({
    service,
    ownerId: owner,
    courseId: course.id,
    bytes: editedBytes,
  });
  assert.equal(applied.appliedActivities, 1);
  assert.equal(applied.appliedGradeCells, 2);
  assert.equal(applied.appliedRecoveryStudents, 1);

  // Verificar en base de datos que las notas, comentarios previos, rúbricas y recuperaciones quedaron exactos
  const afterPoints = await service.grades(owner, actPoints.id);
  const rowS1 = afterPoints.rows.find((r) => r.studentId === s1!.id)!;
  const rowS2 = afterPoints.rows.find((r) => r.studentId === s2!.id)!;
  const rowS3 = afterPoints.rows.find((r) => r.studentId === s3!.id)!;
  assert.equal(rowS1.score, 92.5);
  assert.equal(rowS1.comment, 'Buen planteamiento inicial', 'El comentario existente debe preservarse intacto');
  assert.equal(rowS2.score, 55, 'Una celda vacía no debe borrar una nota ya registrada salvo allowClearExistingScores=true');
  assert.equal(rowS3.score, 87.5);

  const afterRubric = await service.grades(owner, actRubric.id);
  assert.equal(afterRubric.rows.find((r) => r.studentId === s1!.id)?.score, 20, 'La rúbrica quedó intacta');

  const afterAnnual = await service.annualRecovery(owner, course.id);
  const recS2 = afterAnnual.rows.find((r) => r.student.id === s2!.id)!.recovery;
  assert.equal(recS2.rp2, 74);
  assert.equal(recS2.completivoExam, 78);

  // Verificar que allowClearExistingScores=true sí permite limpiar explícitamente la nota de Bruno
  const clearedRes = await applyGradebookWorkbookImport({
    service,
    ownerId: owner,
    courseId: course.id,
    bytes: editedBytes,
    allowClearExistingScores: true,
  });
  assert.equal(clearedRes.preview.summary.clearedGrades, 1);
  const afterClear = await service.grades(owner, actPoints.id);
  assert.equal(afterClear.rows.find((r) => r.studentId === s2!.id)?.score, null);
});

test('Tortura adversarial de gradebook-import: fuera de rango, texto basura, conflicto de identidad, curso ajeno, Primaria C2 sin Completivo, Primaria C1 cualitativo y bloqueos PERIOD_LOCKED / COURSE_LOCKED', async () => {
  const owner = 'xlsx-adversarial-teacher';
  const boot = await service.bootstrap(owner);
  const activePeriod = boot.plan.period as 'P1' | 'P2' | 'P3' | 'P4';

  const secCourse = await service.createCourse(owner, {
    code: '4B-FIS',
    name: '4.º B · Física',
    educationLevel: 'secundaria_c2_academica',
    gradeLevel: '4.º',
    section: 'B',
    subject: 'Física',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [st1, st2] = await service.importRoster(owner, secCourse.id, [
    { externalId: 'F-01', number: 1, name: 'Elena Morales' },
    { externalId: 'F-02', number: 2, name: 'Felipe Santos' },
  ]);

  const act = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: secCourse.id,
    period: activePeriod,
    category: 'exam',
    title: 'Laboratorio Cinemática',
    date: '2026-11-08',
    maxPoints: 50,
    scoringMode: 'points',
    activeForGrading: true,
  });
  const gv = await service.grades(owner, act.id);
  await service.saveGrades(owner, {
    requestId: randomUUID(),
    activityId: act.id,
    revision: gv.activity.revision,
    rows: [
      { studentId: st1!.id, score: 45 },
      { studentId: st2!.id, score: 30 },
    ],
  });

  const buildBaseFor = async (courseId: string) => {
    const b = await service.bootstrap(owner);
    const c = [...b.courses, ...(b.archivedCourses ?? [])].find((x) => x.id === courseId)!;
    const ann = await service.annualRecovery(owner, courseId);
    const acts = b.activities.filter((a) => a.courseId === courseId);
    const gradesMap: Record<string, GradeRow[]> = {};
    for (const a of acts) gradesMap[a.id] = (await service.grades(owner, a.id)).rows;
    const tp = await service.teacherProfile(owner);
    const wb = await buildGradebookWorkbook({
      course: c,
      teacherProfile: tp,
      schoolYear: '2026-2027',
      annualSummary: ann,
      activities: acts,
      gradesByActivity: gradesMap,
    });
    return { c, ann, acts, gradesMap, wb };
  };

  const base = await buildBaseFor(secCourse.id);

  // 1. Nota fuera de rango (> maxPoints 50), texto no numérico ("Ausente") y conflicto de identidad (matrícula F-01 con nombre de Felipe Santos)
  const badCellsXlsx = await simulateExcelResaveWithEdits(base.wb.bytes, ({ setCell }) => {
    // Fila 5 (Elena): nota 55 > 50 -> SCORE_OUT_OF_RANGE
    setCell(3, 5, 4, { kind: 'number', value: 55 });
    // Fila 6 (Felipe): texto "Ausente" -> INVALID_NUMBER
    setCell(3, 6, 4, { kind: 'string', value: 'Ausente' });
    // En Sabana_Anual fila 5: poner matrícula F-01 pero nombre "Felipe Santos" -> STUDENT_IDENTITY_CONFLICT
    setCell(6, 5, 2, { kind: 'string', value: 'Felipe Santos' });
  });

  const badPreview = await previewGradebookWorkbookImport({
    bytes: badCellsXlsx,
    course: base.c,
    activities: base.acts,
    gradesByActivity: base.gradesMap,
    annualSummary: base.ann,
  });
  assert.equal(badPreview.canApply, false);
  const codes = new Set(badPreview.issues.map((i) => i.code));
  assert.ok(codes.has('SCORE_OUT_OF_RANGE'));
  assert.ok(codes.has('INVALID_NUMBER'));
  assert.ok(codes.has('STUDENT_IDENTITY_CONFLICT'));

  await assert.rejects(
    () =>
      applyGradebookWorkbookImport({
        service,
        ownerId: owner,
        courseId: secCourse.id,
        bytes: badCellsXlsx,
      }),
    (err: unknown) => (err as { status?: number }).status === 422,
  );

  // 2. Primaria 2.º Ciclo rechaza Ex. Completivo (COMPLETIVO_NOT_ALLOWED_FOR_LEVEL) y libro de otro curso (COURSE_MISMATCH)
  const primC2 = await service.createCourse(owner, {
    code: '6A-PRI',
    name: '6.º A · Primaria',
    educationLevel: 'primaria_c2',
    gradeLevel: '6.º',
    section: 'A',
    subject: 'Ciencias de la Naturaleza',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  await service.importRoster(owner, primC2.id, [
    { externalId: 'P6-01', number: 1, name: 'Gael Ramírez' },
  ]);
  const basePrimC2 = await buildBaseFor(primC2.id);

  // Intentar pasar el libro de 4B-FIS al curso 6A-PRI -> COURSE_MISMATCH
  const mismatchPrev = await previewGradebookWorkbookImport({
    bytes: base.wb.bytes,
    course: basePrimC2.c,
    activities: basePrimC2.acts,
    gradesByActivity: basePrimC2.gradesMap,
    annualSummary: basePrimC2.ann,
  });
  assert.ok(mismatchPrev.issues.some((i) => i.code === 'COURSE_MISMATCH'));

  // En el libro propio de Primaria C2, intentar meter Ex. Completivo = 80 -> COMPLETIVO_NOT_ALLOWED_FOR_LEVEL
  const primCompletivoXlsx = await simulateExcelResaveWithEdits(basePrimC2.wb.bytes, ({ setCell }) => {
    setCell(6, 4, 22, { kind: 'string', value: 'Ex. Completivo' });
    setCell(6, 5, 22, { kind: 'number', value: 80 });
  });
  const primCompPrev = await previewGradebookWorkbookImport({
    bytes: primCompletivoXlsx,
    course: basePrimC2.c,
    activities: basePrimC2.acts,
    gradesByActivity: basePrimC2.gradesMap,
    annualSummary: basePrimC2.ann,
  });
  assert.ok(primCompPrev.issues.some((i) => i.code === 'COMPLETIVO_NOT_ALLOWED_FOR_LEVEL'));

  // 3. Primaria 1.er Ciclo (cualitativo) bloquea importación numérica masiva (QUALITATIVE_COURSE_UNSUPPORTED)
  const primC1 = await service.createCourse(owner, {
    code: '1A-PRI',
    name: '1.º A · Primaria',
    educationLevel: 'primaria_c1',
    gradeLevel: '1.º',
    section: 'A',
    subject: 'Lengua Española',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  await service.importRoster(owner, primC1.id, [{ externalId: 'P1-01', number: 1, name: 'Lucía Paz' }]);
  const basePrimC1 = await buildBaseFor(primC1.id);
  const qualPrev = await previewGradebookWorkbookImport({
    bytes: basePrimC1.wb.bytes,
    course: basePrimC1.c,
    activities: basePrimC1.acts,
    gradesByActivity: basePrimC1.gradesMap,
    annualSummary: basePrimC1.ann,
  });
  assert.ok(qualPrev.issues.some((i) => i.code === 'QUALITATIVE_COURSE_UNSUPPORTED'));

  // 4. Candados PERIOD_CLOSED_READ_ONLY y COURSE_ARCHIVED_READ_ONLY
  const validEditXlsx = await simulateExcelResaveWithEdits(base.wb.bytes, ({ setCell }) => {
    setCell(3, 5, 4, { kind: 'number', value: 49 });
  });

  // Cerrar período activo P2 libremente
  const prep = await service.prepareClosing(
    owner,
    { courseId: secCourse.id, period: activePeriod, freeClose: true, archiveAfterClose: false },
    false,
  );
  await service.generateClosingArchive(owner, {
    courseId: secCourse.id,
    period: activePeriod,
    previewHash: prep.previewHash,
    freeClose: true,
    archiveAfterClose: false,
  });

  const lockedPeriodBase = await buildBaseFor(secCourse.id);
  const lockedPeriodPrev = await previewGradebookWorkbookImport({
    bytes: validEditXlsx,
    course: lockedPeriodBase.c,
    activities: lockedPeriodBase.acts,
    gradesByActivity: lockedPeriodBase.gradesMap,
    annualSummary: lockedPeriodBase.ann,
  });
  assert.equal(lockedPeriodPrev.canApply, false);
  assert.ok(lockedPeriodPrev.issues.some((i) => i.code === 'PERIOD_CLOSED_READ_ONLY'));

  // Archivar el curso completo -> COURSE_ARCHIVED_READ_ONLY
  await service.archiveCourse(owner, { courseId: secCourse.id, archived: true });
  const archivedBase = await buildBaseFor(secCourse.id);
  const archivedPrev = await previewGradebookWorkbookImport({
    bytes: validEditXlsx,
    course: archivedBase.c,
    activities: archivedBase.acts,
    gradesByActivity: archivedBase.gradesMap,
    annualSummary: archivedBase.ann,
  });
  assert.equal(archivedPrev.canApply, false);
  assert.ok(archivedPrev.issues.some((i) => i.code === 'COURSE_ARCHIVED_READ_ONLY'));

  // 5. Reordenamiento de filas + apóstrofos de neutralización de fórmulas de Excel + rechazo de binarios corruptos
  const reorderedCourse = await service.createCourse(owner, {
    code: '3C-SOC',
    name: '3.º C · Ciencias Sociales',
    educationLevel: 'secundaria_c1',
    gradeLevel: '3.º',
    section: 'C',
    subject: 'Ciencias Sociales',
    startDate: boot.plan.startDate,
    endDate: boot.plan.endDate,
  });
  const [rs1, rs2] = await service.importRoster(owner, reorderedCourse.id, [
    { externalId: '-SOC-01', number: 1, name: 'Álvaro Núñez' },
    { externalId: '=SOC-02', number: 2, name: 'Beatriz Lora' },
  ]);
  const rAct = await service.createActivity(owner, {
    requestId: randomUUID(),
    courseId: reorderedCourse.id,
    period: activePeriod,
    category: 'homework',
    title: 'Mapa Histórico',
    date: '2026-11-14',
    maxPoints: 30,
    scoringMode: 'points',
    activeForGrading: true,
  });
  const rBase = await buildBaseFor(reorderedCourse.id);

  // Invertir el orden de las filas 5 y 6 en Excel y anteponer apóstrofo `'` a matrículas que empiezan con `-` o `=`
  const swappedXlsx = await simulateExcelResaveWithEdits(rBase.wb.bytes, ({ setCell }) => {
    // Fila 5 pasa a ser Beatriz (N.º 2, matrícula "'=SOC-02") con puntaje 28
    setCell(3, 5, 0, { kind: 'number', value: 2 });
    setCell(3, 5, 1, { kind: 'string', value: "'=SOC-02" });
    setCell(3, 5, 2, { kind: 'string', value: 'Beatriz Lora' });
    setCell(3, 5, 4, { kind: 'number', value: 28 });

    // Fila 6 pasa a ser Álvaro (N.º 1, matrícula "'-SOC-01") con puntaje 24
    setCell(3, 6, 0, { kind: 'number', value: 1 });
    setCell(3, 6, 1, { kind: 'string', value: "'-SOC-01" });
    setCell(3, 6, 2, { kind: 'string', value: 'Álvaro Núñez' });
    setCell(3, 6, 4, { kind: 'number', value: 24 });
  });

  const swappedRes = await applyGradebookWorkbookImport({
    service,
    ownerId: owner,
    courseId: reorderedCourse.id,
    bytes: swappedXlsx,
  });
  assert.equal(swappedRes.appliedGradeCells, 2);
  const afterSwap = await service.grades(owner, rAct.id);
  assert.equal(afterSwap.rows.find((r) => r.studentId === rs1!.id)?.score, 24);
  assert.equal(afterSwap.rows.find((r) => r.studentId === rs2!.id)?.score, 28);

  // Binario truncado / no-zip lanza AppError 400 limpio sin colgarse
  await assert.rejects(
    () =>
      previewGradebookWorkbookImport({
        bytes: new TextEncoder().encode('no-es-un-xlsx'),
        course: rBase.c,
        activities: rBase.acts,
        gradesByActivity: rBase.gradesMap,
        annualSummary: rBase.ann,
      }),
    (err: unknown) => (err as { status?: number }).status === 400,
  );

  // 6. Seguridad HTTP de gradebook-import: proxy inverso TLS + rechazo CSRF + formulario multipart acotado
  const okProxyReq = new Request('http://127.0.0.1:10000/api/registro/gradebook-import', {
    method: 'POST',
    headers: {
      origin: 'https://registro-docente-ie76.onrender.com',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'registro-docente-ie76.onrender.com',
    },
  });
  assert.doesNotThrow(() => assertImportSameOrigin(okProxyReq));

  const badOriginReq = new Request('http://127.0.0.1:10000/api/registro/gradebook-import', {
    method: 'POST',
    headers: { host: 'registro-docente-ie76.onrender.com' },
  });
  assert.throws(
    () => assertImportSameOrigin(badOriginReq),
    (err: unknown) => (err as { status?: number }).status === 403,
  );

  const validForm = new FormData();
  validForm.set('courseId', reorderedCourse.id);
  validForm.set('mode', 'preview');
  const formReq = new Request('https://registro-docente-ie76.onrender.com/api/registro/gradebook-import', {
    method: 'POST',
    body: validForm,
  });
  const parsedForm = await readImportBoundedForm(formReq, 1024 * 1024, 'Excede límite');
  assert.equal(parsedForm.get('courseId'), reorderedCourse.id);
});
