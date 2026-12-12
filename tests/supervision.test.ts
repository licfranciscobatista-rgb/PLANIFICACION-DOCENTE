import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createTestDatabase, type DBAdapter } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';
import { AppError } from '../src/lib/model';
import {
  inviteSupervisor,
  claimSupervision,
  revokeSupervision,
  listSupervision,
  readSupervision,
} from '../src/lib/supervision';

const teacher = {
  id: 'teacher-supervision-a',
  name: 'Docente de prueba A',
  email: 'teacher-a@example.test',
  emailVerified: true,
};
const supervisor = { id: 'supervisor-a', email: 'supervisor-a@example.test', emailVerified: true };
const stranger = { id: 'other-supervisor', email: 'other@example.test', emailVerified: true };

async function fixture(work: (db: DBAdapter, service: RegistroService) => Promise<void>) {
  const db = await createTestDatabase();
  try {
    const service = new RegistroService(db, { demo: true, today: () => '2026-12-04' });
    await service.bootstrap(teacher.id);
    await work(db, service);
  } finally {
    await db.close();
  }
}
function denied(error: unknown) {
  return error instanceof AppError && [400, 401, 403, 404, 409, 410].includes(error.status);
}
async function incomingId(db: DBAdapter, actor = supervisor) {
  const access = await listSupervision(db, actor.id);
  assert.equal(access.incoming.length, 1);
  return access.incoming[0]!.id;
}

test('no se puede invitar desde una cuenta que no tiene espacio docente', async () => {
  const db = await createTestDatabase();
  try {
    await assert.rejects(
      inviteSupervisor(db, { ...teacher, id: 'not-a-teacher' }, supervisor.email),
      denied,
    );
    const count = await db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM workspaces',
    );
    assert.equal(count.rows[0]!.count, 0, 'invitar no debe crear un espacio de trabajo');
  } finally {
    await db.close();
  }
});

test('la invitación está ligada al correo y se consume una sola vez por la cuenta correcta', async () => {
  await fixture(async (db) => {
    const invitation = await inviteSupervisor(db, teacher, supervisor.email);
    assert.match(invitation.code, /^[A-Za-z0-9_-]{40,}$/);
    await assert.rejects(claimSupervision(db, stranger, invitation.code), denied);
    await claimSupervision(db, supervisor, invitation.code);
    await incomingId(db);
    assert.equal((await listSupervision(db, stranger.id)).incoming.length, 0);
    await assert.rejects(claimSupervision(db, stranger, invitation.code), denied);
    await assert.rejects(claimSupervision(db, supervisor, invitation.code), denied);
  });
});

test('otro propietario no puede revocar un permiso ajeno y revocar corta la lectura inmediatamente', async () => {
  await fixture(async (db, service) => {
    const invitation = await inviteSupervisor(db, teacher, supervisor.email);
    await claimSupervision(db, supervisor, invitation.code);
    const id = await incomingId(db);
    await service.bootstrap('different-teacher');
    await assert.rejects(revokeSupervision(db, 'different-teacher', id), denied);
    await readSupervision(db, supervisor.id, { id });
    await revokeSupervision(db, teacher.id, id);
    await assert.rejects(readSupervision(db, supervisor.id, { id }), denied);
    assert.equal((await listSupervision(db, supervisor.id)).incoming.length, 0);
  });
});

test('conocer el identificador del permiso no permite leer a otra cuenta', async () => {
  await fixture(async (db) => {
    const invitation = await inviteSupervisor(db, teacher, supervisor.email);
    await claimSupervision(db, supervisor, invitation.code);
    const id = await incomingId(db);
    await assert.rejects(readSupervision(db, stranger.id, { id }), denied);
    await assert.rejects(readSupervision(db, teacher.id, { id }), denied);
  });
});

test('una cuenta con el mismo correo necesita el código privado y no hereda el acceso de otra cuenta', async () => {
  await fixture(async (db) => {
    const invitation = await inviteSupervisor(db, teacher, supervisor.email);
    const sameEmail = { ...supervisor, id: 'different-user-same-email' };
    await assert.rejects(claimSupervision(db, sameEmail, 'a'.repeat(43)), denied);
    await assert.rejects(claimSupervision(db, sameEmail, ''), denied);
    assert.equal((await listSupervision(db, sameEmail.id)).incoming.length, 0);
    await claimSupervision(db, supervisor, invitation.code);
    const id = await incomingId(db);
    await assert.rejects(readSupervision(db, sameEmail.id, { id }), denied);
  });
});

test('el supervisor solo puede seleccionar cursos del propietario y la lectura no escribe registros', async () => {
  await fixture(async (db, service) => {
    const own = await service.bootstrap(teacher.id);
    const other = await service.bootstrap('unrelated-teacher');
    assert.ok(own.courses[0]);
    assert.ok(other.courses[0]);
    const invitation = await inviteSupervisor(db, teacher, supervisor.email);
    await claimSupervision(db, supervisor, invitation.code);
    const id = await incomingId(db);
    const tables = [
      'workspaces',
      'courses',
      'students',
      'class_sessions',
      'scheduled_sessions',
      'attendance',
      'activities',
      'grades',
      'evaluation_plans',
      'audit_entries',
    ];
    async function snapshot() {
      const result: Record<string, string> = {};
      for (const table of tables) {
        const records = (
          await db.query<{ row: unknown }>(`SELECT to_jsonb(t) AS row FROM ${table} t`)
        ).rows;
        result[table] = records
          .map((record) => JSON.stringify(record.row))
          .sort()
          .join('\n');
      }
      return result;
    }
    const before = await snapshot();
    await readSupervision(db, supervisor.id, { id });
    await readSupervision(db, supervisor.id, {
      id,
      courseId: own.courses[0]!.id,
      view: 'grades',
      period: 'P2',
    });
    await readSupervision(db, supervisor.id, {
      id,
      courseId: own.courses[0]!.id,
      view: 'attendance',
      month: '2026-11',
    });
    await assert.rejects(
      readSupervision(db, supervisor.id, {
        id,
        courseId: other.courses[0]!.id,
        view: 'grades',
        period: 'P2',
      }),
      denied,
    );
    assert.deepEqual(
      await snapshot(),
      before,
      'leer no puede insertar ni cambiar ningún dato docente',
    );
    const ownerOfViewer = await db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM workspaces WHERE owner_id=$1',
      [supervisor.id],
    );
    assert.equal(
      ownerOfViewer.rows[0]!.count,
      0,
      'leer como supervisor no debe inicializar una cuenta docente',
    );
  });
});

test('una invitación caducada no se reclama y un acceso caducado deja de leer', async () => {
  await fixture(async (db) => {
    const expiredInvite = await inviteSupervisor(db, teacher, supervisor.email);
    await db.query(
      "UPDATE supervision_access SET invite_expires_at=now()-interval '1 second' WHERE owner_id=$1",
      [teacher.id],
    );
    await assert.rejects(claimSupervision(db, supervisor, expiredInvite.code), denied);
    const validInvite = await inviteSupervisor(db, teacher, supervisor.email);
    await claimSupervision(db, supervisor, validInvite.code);
    const id = await incomingId(db);
    await db.query(
      "UPDATE supervision_access SET access_expires_at=now()-interval '1 second' WHERE id=$1",
      [id],
    );
    await assert.rejects(readSupervision(db, supervisor.id, { id }), denied);
    assert.equal((await listSupervision(db, supervisor.id)).incoming.length, 0);
  });
});

test('la vista limita los datos a celdas y no entrega identificadores de matrícula ni comentarios privados', async () => {
  await fixture(async (db, service) => {
    const bootstrap = await service.bootstrap(teacher.id);
    const course = bootstrap.courses[0]!;
    const date = '2026-11-10';
    const current = await service.attendance(teacher.id, course.id, date, 1);
    await service.saveAttendance(teacher.id, {
      requestId: 'supervision-private-data',
      courseId: course.id,
      date,
      block: 1,
      revision: current.session.revision,
      lessonType: 'teoria',
      topic: 'Tema visible para clase',
      notes: 'PRIVATE_SESSION_NOTE',
      rows: course.students.map((person) => ({
        studentId: person.id,
        status: 'P',
        comment: 'PRIVATE_ATTENDANCE_COMMENT',
      })),
    });
    const activity = await service.createActivity(teacher.id, {
      courseId: course.id,
      category: 'exam',
      title: 'Evaluación de prueba',
      date,
      maxPoints: 15,
      description: 'PRIVATE_ACTIVITY_DESCRIPTION',
    });
    await service.saveGrades(teacher.id, {
      requestId: 'supervision-private-grades',
      activityId: activity.id,
      revision: activity.revision,
      rows: course.students.map((person) => ({
        studentId: person.id,
        score: 10,
        comment: 'PRIVATE_GRADE_COMMENT',
      })),
    });
    const invitation = await inviteSupervisor(db, teacher, supervisor.email);
    await claimSupervision(db, supervisor, invitation.code);
    const id = await incomingId(db);
    for (const view of ['attendance', 'grades'] as const) {
      const result = await readSupervision(db, supervisor.id, {
        id,
        courseId: course.id,
        view,
        period: 'P2',
        month: '2026-11',
      });
      const serialized = JSON.stringify(result);
      for (const secret of [
        'PRIVATE_SESSION_NOTE',
        'PRIVATE_ATTENDANCE_COMMENT',
        'PRIVATE_ACTIVITY_DESCRIPTION',
        'PRIVATE_GRADE_COMMENT',
        'externalId',
        'ownerId',
        'studentId',
        'criterionLevels',
      ])
        assert.ok(!serialized.includes(secret), `${view} no debe filtrar ${secret}`);
      assert.ok(
        serialized.includes(course.students[0]!.name),
        'la matriz autorizada muestra los nombres de estudiantes',
      );
    }
  });
});

test('la base conserva solo el resumen SHA-256 del código secreto de invitación', async () => {
  await fixture(async (db) => {
    const invitation = await inviteSupervisor(db, teacher, supervisor.email);
    const tables = (
      await db.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE '%supervis%'",
      )
    ).rows;
    assert.ok(tables.length, 'debe existir una tabla propia de permisos');
    const snapshots: string[] = [];
    for (const { table_name } of tables) {
      assert.match(table_name, /^[a-z_]+$/);
      const rows = await db.query(`SELECT to_jsonb(t) AS row FROM ${table_name} t`);
      snapshots.push(JSON.stringify(rows.rows));
    }
    const serialized = snapshots.join('\n');
    assert.ok(
      !serialized.includes(invitation.code),
      'nunca guardar el código de invitación en claro',
    );
    assert.ok(
      serialized.includes(createHash('sha256').update(invitation.code).digest('hex')),
      'guardar su hash para comprobarlo',
    );
  });
});
