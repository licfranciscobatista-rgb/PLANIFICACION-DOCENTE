import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTestDatabase } from '../src/lib/db';
import { RegistroService } from '../src/lib/service';

test('perfil docente queda aislado por cuenta, versionado y se incluye en el inicio y respaldo', async () => {
  const db = await createTestDatabase();
  try {
    const service = new RegistroService(db, { today: () => '2026-11-20' });
    const before = await service.teacherProfile('teacher-profile-a');
    assert.equal(before.fullName, '');
    assert.equal(before.revision, 0);
    assert.equal(before.schoolYear, '2026-2027');
    const saved = await service.saveTeacherProfile('teacher-profile-a', {
      revision: 0,
      profile: {
        fullName: 'Rosibel Marte',
        schoolName: 'Centro Educativo Ramón Valerio',
        subject: 'Matemática',
        educationLevel: '5.º de Secundaria',
      },
    });
    assert.equal(saved.revision, 1);
    assert.equal(saved.fullName, 'Rosibel Marte');
    assert.equal(saved.schoolName, 'Centro Educativo Ramón Valerio');
    assert.deepEqual(
      (await service.teacherProfile('teacher-profile-b')).fullName,
      '',
      'los datos del docente no se comparten con otras cuentas',
    );
    assert.equal(
      (await service.bootstrap('teacher-profile-a')).teacherProfile.subject,
      'Matemática',
    );
    await assert.rejects(
      service.saveTeacherProfile('teacher-profile-a', {
        revision: 0,
        profile: { fullName: 'Otro nombre', schoolName: '', subject: '', educationLevel: '' },
      }),
      /cambiaron/,
    );
    const backup = await service.exportData('teacher-profile-a');
    assert.equal((backup.teacherProfile as { full_name: string }[])[0]?.full_name, 'Rosibel Marte');
  } finally {
    await db.close();
  }
});

test('perfil docente valida el nombre requerido y limita el tamaño de sus datos', async () => {
  const db = await createTestDatabase();
  try {
    const service = new RegistroService(db);
    await assert.rejects(
      service.saveTeacherProfile('teacher-profile-invalid', {
        revision: 0,
        profile: { fullName: '   ', schoolName: '', subject: '', educationLevel: '' },
      }),
      /nombre que aparecerá/,
    );
    await assert.rejects(
      service.saveTeacherProfile('teacher-profile-invalid', {
        revision: 0,
        profile: {
          fullName: 'Docente',
          schoolName: 'x'.repeat(181),
          subject: '',
          educationLevel: '',
        },
      }),
      /Datos inválidos/,
    );
  } finally {
    await db.close();
  }
});
