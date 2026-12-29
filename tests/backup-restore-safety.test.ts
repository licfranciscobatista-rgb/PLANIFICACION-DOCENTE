import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import JSZip from 'jszip';
import { buildAccountBackupBundle, verifyBackupBundle } from '../src/lib/account-backup-bundle';
import { SECTIONS } from '../src/lib/backup';
import { restoreAccountBackupBundle, type RestoreBackupOptions } from '../src/lib/backup-restore';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { verifyDocument } from '../src/lib/document-verifier';
import { startSchoolYear } from '../src/lib/school-years';
import { RegistroService } from '../src/lib/service';
import { dataset } from './support/api-matrix';
import { engines } from './support/engines';
import { randomCourse } from './support/random-course';

/**
 * Un respaldo es un archivo que sale del sistema y vuelve: tiene que volver completo, no puede entrar
 * encima de nada y nada de lo que traiga se da por cierto sin comprobarlo.
 */
type Row = Record<string, unknown>;
type Export = Awaited<ReturnType<RegistroService['exportData']>>;
let db: DBAdapter;
let service: RegistroService;
const today = () => '2027-06-20';
before(async () => {
  db = await createTestDatabase();
  service = new RegistroService(db, { today });
});
after(() => db.close());

async function backup(source: RegistroService, owner: string, change?: (data: Export) => void) {
  // Una copia: así la prueba puede alterarla como quien edita el archivo.
  const exportedWorkspace = JSON.parse(JSON.stringify(await source.exportData(owner))) as Export;
  change?.(exportedWorkspace);
  return (await buildAccountBackupBundle({ exportedWorkspace })).bytes;
}
const restore = (
  target: DBAdapter,
  bytes: Uint8Array,
  account: string,
  options: Partial<RestoreBackupOptions> = {},
) =>
  restoreAccountBackupBundle(target, bytes, {
    accountOwnerId: account,
    targetWorkspaceOwnerId: account,
    mode: 'restore-into-empty',
    ...options,
  });
const copyIn = (targetSchoolYear: string) =>
  ({ mode: 'restore-as-new-workspace', targetSchoolYear }) as const;
async function close(source: RegistroService, owner: string, courseId: string, period = 'P1') {
  const input = { courseId, period, freeClose: true };
  const { previewHash } = await source.prepareClosing(owner, input, false);
  return source.generateClosingArchive(owner, { ...input, previewHash });
}
const sorted = (rows: unknown) => (rows as Row[]).map((row) => JSON.stringify(row)).sort();
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
/** Cuántas filas tiene cada tabla del registro de una cuenta. */
async function footprint(target: DBAdapter, account: string) {
  const { rows } = await target.query<Row>(
    `SELECT ${[...Object.values(SECTIONS), 'course_closing_archives']
      .map(
        (table) =>
          `(SELECT count(*)::int FROM ${table} WHERE owner_id IN (SELECT owner_id FROM workspaces WHERE coalesce(teacher_owner,owner_id)=$1)) AS ${table}`,
      )
      .join(
        ',',
      )},(SELECT count(*)::int FROM workspaces WHERE coalesce(teacher_owner,owner_id)=$1) AS años`,
    [account],
  );
  return rows[0]!;
}

test('en un servidor nuevo, el registro vuelve idéntico: cada tabla, cada columna y cada acta', async () => {
  // Todas las acciones de la aplicación, y un curso con todas las formas de captura.
  await dataset(db, service, 'acciones', 'PROPIO');
  const { course } = await randomCourse(db, service, 'capturas', { seed: 71, students: 12 });
  await close(service, 'capturas', course.id, 'ANUAL');
  const fresh = await createTestDatabase();
  try {
    const other = new RegistroService(fresh, { today });
    for (const owner of ['acciones', 'capturas']) {
      const saved = await service.exportData(owner);
      await other.bootstrap(owner);
      const result = await restore(fresh, await backup(service, owner), owner);
      assert.equal(result.remappedUuidCount, 0);
      assert.equal(result.olderFormat, false);
      const back = await other.exportData(owner);
      for (const section of Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]) {
        if (section === 'audit' || section === 'courseHandovers') continue;
        assert.deepEqual(sorted(back[section]), sorted(saved[section]), `${owner}: ${section}`);
      }
      const texts = (data: Export) =>
        data.closingArchives.map((item) => [item.id, item.markdownContent, item.courseId]).sort();
      assert.ok(saved.closingArchives.length > 0);
      assert.deepEqual(texts(back), texts(saved));
      // El historial empieza de nuevo, y lo dice.
      assert.deepEqual(
        back.audit.map((entry) => entry.operation),
        ['workspace.backup.restored'],
      );
    }
  } finally {
    await fresh.close();
  }
});

test('la copia en otro año da los mismos resultados y el registro original no cambia', async () => {
  const owner = 'copia-exacta';
  for (const seed of [81, 82, 83]) await randomCourse(db, service, owner, { seed, students: 8 });
  const before = await service.exportData(owner);
  await close(service, owner, String(before.courses[0]!.id), 'ANUAL');
  const original = await service.exportData(owner);
  const { targetOwnerId, remappedUuidCount } = await restore(
    db,
    await backup(service, owner),
    owner,
    copyIn('2020-2021'),
  );
  assert.ok(remappedUuidCount > 100);
  const annual = async (space: string) => {
    const { courses } = await service.exportData(space);
    const sheets: unknown[] = [];
    for (const course of courses.sort((a, b) => String(a.code).localeCompare(String(b.code))))
      sheets.push([
        course.closed_periods,
        // Lo único que cambia son los identificadores.
        JSON.stringify(await service.annualRecovery(space, String(course.id))).replace(
          /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
          'ID',
        ),
      ]);
    return sheets;
  };
  assert.deepEqual(await annual(targetOwnerId), await annual(owner));
  const { exportedAt: _, ...now } = await service.exportData(owner);
  const { exportedAt: __, ...then } = original;
  assert.deepEqual(now, then);
});

test('un acta alterada dentro del .zip nunca se certifica; la verdadera, sí', async () => {
  const owner = 'actas';
  const { course } = await randomCourse(db, service, owner, { seed: 41, students: 6 });
  const genuine = await close(service, owner, course.id);
  const forge = (data: Export) => {
    const [item] = data.closingArchives;
    item!.markdownContent = item!.markdownContent.replace(/P1 \d+(?:\.\d+)?/, 'P1 99');
    assert.notEqual(item!.markdownContent, genuine.markdownContent);
    item!.sha256 = sha(item!.markdownContent);
    forged = item!.markdownContent;
  };
  let forged = '';
  const status = async (account: string, text: string) =>
    (await verifyDocument(db, account, text)).status;
  const good = await restore(db, await backup(service, owner), owner, copyIn('2019-2020'));
  assert.equal(good.uncertifiedArchives, 0);

  const file = await backup(service, owner, forge);
  const bad = await restore(db, file, owner, copyIn('2018-2019'));
  assert.equal(bad.uncertifiedArchives, 1);
  // El original sigue en la cuenta: restaurar la copia no esconde que se cambió.
  assert.equal(await status(owner, forged), 'altered');
  assert.equal(await status(owner, genuine.markdownContent), 'authentic');
  // Tampoco si se la marca como histórica, que se guarda sin firma.
  const legacy = await restore(
    db,
    await backup(service, owner, (data) => {
      forge(data);
      data.closingArchives[0]!.archiveType = 'legacy';
      data.closingArchives[0]!.integritySignature = null;
    }),
    owner,
    copyIn('2017-2018'),
  );
  assert.equal(legacy.uncertifiedArchives, 1);
  assert.equal(await status(owner, forged), 'altered');

  // La copia se puede leer, y exportarla otra vez no la certifica.
  const [copy] = await service.listClosingArchives(bad.targetOwnerId);
  assert.match(copy!.integritySignature!, /^restored:/);
  const again = await restore(
    db,
    await backup(service, bad.targetOwnerId),
    owner,
    copyIn('2016-2017'),
  );
  assert.equal(again.uncertifiedArchives, 1);
  // En otra cuenta no se puede saber de quién es: tampoco se certifica, y a los demás no les dice nada.
  await service.bootstrap('actas-ajena');
  assert.equal((await restore(db, file, 'actas-ajena')).uncertifiedArchives, 1);
  assert.equal(await status('actas-ajena', forged), 'restored');
  assert.equal(await status('actas-tercera', forged), 'unknown');
});

test('si se pierde el servidor, la firma con clave es lo que certifica un acta', async (context) => {
  const owner = 'firma';
  const { course } = await randomCourse(db, service, owner, { seed: 42, students: 6 });
  await close(service, owner, course.id);
  const unsigned = await backup(service, owner);
  process.env.COURSE_ARCHIVE_SIGNING_KEY = 'clave-de-prueba-solo-local-0123456789abcdef';
  context.after(() => delete process.env.COURSE_ARCHIVE_SIGNING_KEY);
  await close(service, owner, course.id, 'P2');
  const signed = await backup(service, owner);
  const [first, second] = [await createTestDatabase(), await createTestDatabase()];
  try {
    // La de P1 se emitió antes de configurar la clave: cualquiera pudo escribir su huella.
    assert.equal((await restore(first, signed, owner)).uncertifiedArchives, 1);
    const statuses = await Promise.all(
      (await service.exportData(owner)).closingArchives.map(async (item) => [
        item.period,
        (await verifyDocument(first, owner, item.markdownContent)).status,
      ]),
    );
    assert.deepEqual(statuses.sort(), [
      ['P1', 'restored'],
      ['P2', 'authentic'],
    ]);
    assert.equal((await restore(second, unsigned, owner)).uncertifiedArchives, 1);
  } finally {
    await first.close();
    await second.close();
  }
});

test('la cuenta gratuita no pasa de su límite con un respaldo, y la prueba lo dice antes', async () => {
  await randomCourse(db, service, 'escuela', { seed: 43, students: 14 });
  const bytes = await backup(service, 'escuela');
  const limited = new RegistroService(db, { today, enforcePlans: true });
  await limited.bootstrap('gratuita');
  const before = await footprint(db, 'gratuita');
  for (const dryRun of [true, false])
    for (const options of [{}, copyIn('2020-2021')])
      await assert.rejects(
        restore(db, bytes, 'gratuita', { ...options, dryRun, service: limited }),
        { status: 402, code: 'PLAN_LIMIT' },
      );
  assert.deepEqual(await footprint(db, 'gratuita'), before);
  await limited.setAccountPlan({ ownerId: 'gratuita', status: 'paid', paidUntil: null });
  assert.equal((await restore(db, bytes, 'gratuita', { service: limited })).inserted.students, 14);
});

test('solo entra en un año sin cursos, del propio respaldo o anterior a los que hay', async () => {
  const owner = 'destinos';
  await randomCourse(db, service, owner, { seed: 44, students: 4 });
  const bytes = await backup(service, owner);
  await startSchoolYear(db, owner, owner, '2027-2028');
  const next = (
    await db.query<{ owner_id: string }>(
      "SELECT owner_id FROM workspaces WHERE teacher_owner=$1 AND school_year='2027-2028'",
      [owner],
    )
  ).rows[0]!.owner_id;
  const before = await footprint(db, owner);
  const cases: [Partial<RestoreBackupOptions>, string][] = [
    [{}, 'WORKSPACE_NOT_EMPTY'],
    [{ targetWorkspaceOwnerId: next }, 'SCHOOL_YEAR_MISMATCH'],
    [{ targetWorkspaceOwnerId: 'copia-exacta' }, 'FORBIDDEN'],
    [copyIn('2026-2027'), 'SCHOOL_YEAR_EXISTS'],
    [copyIn('2027-2028'), 'SCHOOL_YEAR_EXISTS'],
    [copyIn('2028-2029'), 'FUTURE_SCHOOL_YEAR'],
    [copyIn('2020-2022'), 'VALIDATION'],
    [copyIn("2020-2021'--"), 'VALIDATION'],
  ];
  for (const [options, code] of cases)
    for (const dryRun of [true, false])
      await assert.rejects(restore(db, bytes, owner, { ...options, dryRun }), { code }, code);
  const trial = await restore(db, bytes, owner, { ...copyIn('2024-2025'), dryRun: true });
  assert.deepEqual([trial.committed, trial.inserted.students], [false, 4]);
  assert.deepEqual(await footprint(db, owner), before);
  // Se escriba con guion o con raya, es el mismo año.
  assert.equal((await restore(db, bytes, owner, copyIn('2024–2025'))).schoolYear, '2024-2025');
  // El año siguiente se sigue abriendo vacío.
  assert.equal(await startSchoolYear(db, owner, owner, '2028-2029'), '2028-2029');
});

test('un año sin cursos que conserva su catálogo recibe el respaldo sin perder lo que tenía', async () => {
  const owner = 'catalogo';
  const criterion = (label: string, points: number) => ({
    label,
    levels: ['Insuficiente', 'Suficiente', 'Bueno', 'Excelente'].map((name, index) => ({
      label: name,
      points: ((index + 1) * points) / 4,
      description: '',
    })),
  });
  await service.saveEvaluationCriterion(owner, criterion('Orden', 10));
  await randomCourse(db, service, owner, { seed: 45, students: 4 });
  const bytes = await backup(service, owner);
  const fresh = await createTestDatabase();
  try {
    const other = new RegistroService(fresh, { today });
    await other.bootstrap(owner);
    // Un criterio con el mismo nombre y otro propio, creados mientras tanto.
    await other.saveEvaluationCriterion(owner, criterion('Orden', 20));
    await other.saveEvaluationCriterion(owner, criterion('Limpieza', 5));
    await restore(fresh, bytes, owner);
    const labels = async () =>
      (await other.exportData(owner)).criteria.map((row) => row.label).sort();
    const expected = [
      ...new Set([
        ...(await service.exportData(owner)).criteria.map((row) => row.label),
        'Limpieza',
      ]),
    ].sort();
    assert.deepEqual(await labels(), expected);
    const { rows } = await fresh.query<{ points: string }>(
      "SELECT v.points FROM evaluation_criterion_values v JOIN evaluation_criteria c ON c.id=v.criterion_id WHERE c.label='Orden' ORDER BY 1",
    );
    assert.deepEqual(
      rows.map((row) => Number(row.points)),
      [5, 10, 15, 20],
    );

    // Se borran los cursos y se restaura otra vez el mismo archivo: el catálogo ya está.
    await fresh.query('SELECT set_config($1,$2,false)', ['registro.migrating', 'yes']);
    await fresh.query('TRUNCATE courses CASCADE');
    await fresh.query('SELECT set_config($1,$2,false)', ['registro.migrating', '']);
    assert.equal((await restore(fresh, bytes, owner)).inserted.courses, 1);
    assert.deepEqual(await labels(), expected);
  } finally {
    await fresh.close();
  }
});

test('un respaldo de una versión anterior vuelve con lo que trae y se avisa', async () => {
  const owner = 'anterior';
  const { course } = await randomCourse(db, service, owner, { seed: 46, students: 5 });
  await close(service, owner, course.id);
  await service.bootstrap('anterior-nueva');
  const profile = await service.teacherProfile('anterior-nueva');
  await service.saveTeacherProfile('anterior-nueva', {
    revision: profile.revision,
    profile: { ...profile, fullName: 'Docente de Prueba', schoolName: 'Liceo de Prueba' },
  });
  const bytes = await backup(service, owner, (data) => {
    const old = data as unknown as Record<string, unknown>;
    // Los de antes no traían estas secciones y llamaban `date` a la fecha.
    for (const name of ['closedRules', 'dailyAssessmentWindows', 'curriculumSequences'])
      delete old[name];
    data.teacherProfile = [];
    for (const row of [...data.sessions, ...data.scheduledSessions]) delete row.session_date;
    for (const row of data.activities) {
      row.date = row.activity_date;
      delete row.activity_date;
    }
  });
  const result = await restore(db, bytes, 'anterior-nueva');
  assert.equal(result.olderFormat, true);
  const [before, now] = [
    await service.exportData(owner),
    await service.exportData('anterior-nueva'),
  ];
  assert.deepEqual(
    now.activities.map((row) => [row.title, row.activity_date]).sort(),
    before.activities.map((row) => [row.title, row.activity_date]).sort(),
  );
  // El período cerrado conserva las reglas con que se cerró, aunque el archivo no las trajera.
  assert.deepEqual(
    now.closedRules.map((row) => [row.period, row.plan, row.profile]),
    before.closedRules.map((row) => [row.period, row.plan, row.profile]),
  );
  // Lo que el respaldo no trae se queda como estaba.
  assert.equal((await service.teacherProfile('anterior-nueva')).fullName, 'Docente de Prueba');
});

test('un archivo dañado o ajeno al registro no guarda nada y explica por qué', async () => {
  const owner = 'intactos';
  await randomCourse(db, service, 'fuente', { seed: 47, students: 4 });
  await service.bootstrap(owner);
  const before = await footprint(db, owner);
  const cases: [string, (data: Export) => void][] = [
    ['una nota imposible', (data) => (data.grades[0]!.score = 'veinte')],
    ['una asistencia imposible', (data) => (data.attendance[0]!.status = 'Z')],
    [
      'dos estudiantes con la misma matrícula',
      (data) => {
        data.students[1]!.external_id = data.students[0]!.external_id;
      },
    ],
    [
      'una columna que no existe',
      (data) => {
        for (const row of data.students) row['name) SELECT 1; DROP TABLE grades; --'] = 'x';
        data.students[0]!.name = null as unknown as string;
      },
    ],
    ['sin períodos', (data) => (data.plans = [])],
  ];
  for (const [name, change] of cases) {
    const bytes = await backup(service, 'fuente', change).catch(() => null);
    // Algunos ni siquiera se pueden empaquetar: el propio esquema del respaldo los rechaza.
    if (!bytes) continue;
    await assert.rejects(restore(db, bytes, owner), { status: 422 }, name);
  }
  const zip = await JSZip.loadAsync(await backup(service, 'fuente'));
  zip.file('backup/workspace-export.json', '{}');
  await assert.rejects(restore(db, await zip.generateAsync({ type: 'uint8array' }), owner), {
    code: 'INVALID_BACKUP_BUNDLE',
  });
  assert.deepEqual(await footprint(db, owner), before);
});

test('un archivo hecho para agotar la memoria se rechaza sin leerlo', async () => {
  const pack = async (courses: Buffer) => {
    const json = Buffer.concat([
      Buffer.from(
        '{"format":"registro-docente/v1","schoolYear":"2026-2027","exportedAt":"2026-12-26T00:00:00Z","courses":[',
      ),
      courses,
      Buffer.from('{}]}'),
    ]);
    const zip = new JSZip();
    zip.file('backup/workspace-export.json', json);
    zip.file('MANIFEST.sha256', `${sha(json)}  backup/workspace-export.json\n`);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  };
  // Cada `{}` son 3 bytes de texto y unos 60 de memoria: 30 millones agotaban el servidor.
  const file = await pack(Buffer.alloc(6_000_000, '{},'));
  assert.ok(file.byteLength < 10_000);
  const [issue] = (await verifyBackupBundle(file)).issues;
  assert.match(issue!.message, /demasiado grande para ser un respaldo/);

  // Tampoco devuelve un mensaje por cada una de miles de filas dañadas.
  const bytes = await backup(service, 'fuente', (data) => {
    const [mark] = data.attendance;
    data.attendance = Array.from({ length: 5_000 }, () => ({ ...mark, student_id: randomUUID() }));
  });
  const { valid, issues } = await verifyBackupBundle(bytes);
  assert.deepEqual([valid, issues.length], [false, 100]);
});

test('las consultas no crecen con el tamaño del respaldo', async () => {
  const queries = async (students: number, extraMarks: number) => {
    const owner = `tamaño-${students}`;
    const { course } = await randomCourse(db, service, owner, { seed: 48, students });
    if (extraMarks) {
      await db.query(
        `INSERT INTO class_sessions(id,owner_id,course_id,session_date,block,lesson_type)
         SELECT gen_random_uuid(),$1,$2::uuid,d::date,12,'teoria' FROM generate_series('2026-10-05'::date,'2026-10-05'::date+$3::int,'1 day') d`,
        [owner, course.id, extraMarks],
      );
      await db.query(
        `INSERT INTO attendance(owner_id,course_id,session_id,student_id,status)
         SELECT $1,$2::uuid,s.id,p.id,'P' FROM class_sessions s JOIN students p ON p.course_id=s.course_id
         WHERE s.course_id=$2::uuid AND s.block=12`,
        [owner, course.id],
      );
    }
    const bytes = await backup(service, owner);
    let count = 0;
    const counting = (inner: DBAdapter): DBAdapter => ({
      ...inner,
      query: (sql, params) => (count++, inner.query(sql, params)),
      transaction: (work) => inner.transaction((tx) => work(counting(tx))),
    });
    const { inserted } = await restore(counting(db), bytes, owner, copyIn('2020-2021'));
    return { count, marks: inserted.attendance };
  };
  const small = await queries(3, 0);
  const large = await queries(30, 60);
  assert.ok(large.marks > small.marks + 1_500, `${small.marks} → ${large.marks} marcas`);
  assert.ok(large.count <= small.count + 5, `${small.count} → ${large.count} consultas`);
  assert.ok(small.count < 50, `${small.count} consultas`);
});

for (const [engine, open] of Object.entries(engines))
  test(`dos restauraciones a la vez: entra una y la otra lo explica (${engine})`, async () => {
    const { db: shared, close: end } = await open();
    try {
      const own = new RegistroService(shared, { today });
      await randomCourse(shared, own, 'origen', { seed: 49, students: 5 });
      const bytes = await backup(own, 'origen');
      for (const [options, code] of [
        [{}, 'WORKSPACE_NOT_EMPTY'],
        [copyIn('2020-2021'), 'SCHOOL_YEAR_EXISTS'],
      ] as const) {
        const account = `doble-${code}`;
        await own.bootstrap(account);
        const results = await Promise.allSettled(
          [1, 2, 3].map(() => restore(shared, bytes, account, options)),
        );
        assert.deepEqual(
          results.map((item) => (item.status === 'rejected' ? item.reason.code : 'ok')).sort(),
          ['ok', code, code].sort(),
        );
        const { rows } = await shared.query(
          'SELECT 1 FROM courses WHERE owner_id IN (SELECT owner_id FROM workspaces WHERE coalesce(teacher_owner,owner_id)=$1)',
          [account],
        );
        assert.equal(rows.length, 1);
      }
    } finally {
      await end();
    }
  });
