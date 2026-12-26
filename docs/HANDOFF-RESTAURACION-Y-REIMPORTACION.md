# Handoff Técnico — Restauración Atómica de Respaldos (`.zip`) y Reimportación Bidireccional de Calificaciones (`.xlsx`)

> **Garantía Cero-Colisión:** Este paquete complementa directamente la integración de `docs/HANDOFF-FRENTE-PARALELO-2.md` sin tocar ninguno de los archivos editados en la rama de refactorización (`service.ts`, `registro-app.tsx`, `student-profile.tsx`, `route.ts`, `schema.sql`, ni los módulos previos del Frente 2). El merge cruzado produce **0 conflictos**.

---

## 1. Archivos Nuevos Incorporados

| Módulo | Lógica de Dominio | Endpoint HTTP | Suite de Tortura y Regresión |
| :--- | :--- | :--- | :--- |
| **Restauración Transaccional (`.zip`)** | `src/lib/backup-restore.ts` | `src/app/api/registro/backup-restore/route.ts` | `tests/backup-restore.test.ts` |
| **Reimportación Bidireccional (`.xlsx`)** | `src/lib/gradebook-import.ts` | `src/app/api/registro/gradebook-import/route.ts` | `tests/gradebook-import.test.ts` |

---

## 2. Contratos de Endpoints HTTP (`POST`)

### 2.1 `POST /api/registro/backup-restore`
Restaura de forma atómica un paquete `.zip` generado por `/api/registro/backup-bundle` validando previamente `MANIFEST.sha256`, esquema Zod, integridad referencial y huellas `SHA-256` de las actas `.md`.

- **Seguridad y protección de datos:**
  1. Valida cabecera `Origin` contra `APP_URL` y límite de `50 MB`.
  2. Nunca borra ni sobrescribe cursos existentes (`409 WORKSPACE_NOT_EMPTY` si el espacio destino ya tiene cursos).
  3. Remapea el grafo completo de UUIDs si algún ID ya existe en PostgreSQL (incluyendo `teacher_timetables.entries[].courseId`, `activities.rubric[].id`, `grades.criterion_levels`, cadena `v1 -> v2` de `course_closing_archives.previous_archive_id`, `family_messages`, `teaching_resources` y `course_closed_rules` si la tabla está presente).
  4. Carga tablas hijas con cursos temporalmente abiertos para respetar `course_guard` sin desactivar triggers, sella `archived` / `closed_periods` al final y recalcula la firma de integridad (`sha256:` / `hmac:`) de cada acta bajo el workspace destino.
  5. En modo `sql-dry-run`, ejecuta el **100 % de los `INSERT`/`UPDATE` reales** dentro de `SAVEPOINT backup_restore_dry_run` y hace `ROLLBACK TO SAVEPOINT`, probando todos los `CHECK` y `FOREIGN KEY` de PostgreSQL con `0` filas persistidas.

- **`multipart/form-data`:**
  - `file` *(File `.zip`, obligatorio)*
  - `mode` *(obligatorio)*: `'sql-dry-run'` | `'restore-into-empty'` | `'restore-as-new-workspace'`
  - `targetSchoolYear` *(opcional, `YYYY-YYYY`)*: requerido cuando `mode === 'restore-as-new-workspace'` (rechaza duplicados con `409 SCHOOL_YEAR_EXISTS`).
- **Respuesta (`200 OK`):** `{ data: RestoreBackupResult }` (`committed`, `targetOwnerId`, `schoolYear`, `remappedUuidCount`, `verification`, `inserted`).

### 2.2 `POST /api/registro/gradebook-import`
Compara (`preview`) o aplica (`import`) modificaciones realizadas fuera de línea sobre el Libro de Calificaciones `.xlsx` de un curso.

- **Compatibilidad real con Microsoft Excel / LibreOffice Calc:**
  - Soporta tanto `t="inlineStr"` como tablas globales `xl/sharedStrings.xml` (`t="s"`) generadas al re-guardar en Excel, valores cacheados de fórmulas (`<f>...</f><v>92.5</v>`), decimales con coma (`87,5`), filas de estudiantes reordenadas, apóstrofos de neutralización de fórmulas (`'=`, `'-`) y límite anti-*zip-bomb* (`60 MB` XML descomprimido).
  - Detecta conflictos de identidad (`STUDENT_IDENTITY_CONFLICT`), libro de otro curso (`COURSE_MISMATCH`), puntajes fuera de rango (`SCORE_OUT_OF_RANGE`), niveles cualitativos (`QUALITATIVE_COURSE_UNSUPPORTED`), `Completivo` improcedente en Primaria C2 (`COMPLETIVO_NOT_ALLOWED_FOR_LEVEL`) y candados `PERIOD_CLOSED_READ_ONLY` / `COURSE_ARCHIVED_READ_ONLY`.
  - Preserva intactos los comentarios existentes por estudiante y omite con advertencia segura (`INSTRUMENT_ACTIVITY_SKIPPED`) actividades evaluadas por rúbrica/lista de cotejo.

- **`multipart/form-data`:**
  - `file` *(File `.xlsx`, obligatorio, máx. `25 MB`)*
  - `courseId` *(UUID del curso destino, obligatorio)*
  - `mode`: `'preview'` | `'import'`
  - `allowClear` *(opcional)*: `'true'` para autorizar explícitamente que celdas vacías limpien calificaciones previas (por defecto `false` para evitar borrados accidentales).
- **Respuesta (`200 OK`):**
  - En `preview`: `{ data: GradebookImportPreview }` (`canApply`, `summary`, `gradeChanges`, `recoveryChanges`, `issues`).
  - En `import`: `{ data: GradebookImportApplyResult }` (`appliedActivities`, `appliedGradeCells`, `appliedRecoveryStudents`, `preview`).

---

## 3. Conexión Rápida en la Interfaz (5–10 líneas por punto)

### 3.1 Conectar «Simular / Restaurar Respaldo `.zip`» en `src/components/history.tsx`
```tsx
const form = new FormData();
form.set('file', selectedZipFile);
form.set('mode', asNewYear ? 'restore-as-new-workspace' : 'restore-into-empty'); // o 'sql-dry-run' primero
if (asNewYear) form.set('targetSchoolYear', targetSchoolYear);

const res = await fetch(yearUrl('/api/registro/backup-restore'), { method: 'POST', body: form });
const payload = await res.json();
if (!res.ok) throw new Error(payload.error);
// payload.data.inserted muestra conteos exactos restaurados; recargar bootstrap() del año destino.
```

### 3.2 Conectar «Reimportar Libro Excel (`.xlsx`)» en `src/components/course-downloads.tsx`
```tsx
const form = new FormData();
form.set('file', selectedXlsxFile);
form.set('courseId', course.id);
form.set('mode', confirmedByTeacher ? 'import' : 'preview');

const res = await fetch(yearUrl('/api/registro/gradebook-import'), { method: 'POST', body: form });
const { data, error } = await res.json();
// En 'preview': mostrar data.gradeChanges, data.recoveryChanges y data.issues; habilitar botón Aplicar si data.canApply === true.
```
