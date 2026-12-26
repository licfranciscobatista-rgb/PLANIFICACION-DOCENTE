# Handoff Técnico — Frente Paralelo 2 (Arquitectura Cero-Colisión)

## 1. Garantía de Aislamiento (Cero Conflictos de Merge con el Frente 1)

Ninguno de los 5 archivos reservados para la refactorización del Frente 1 fue modificado:
- `src/lib/service.ts` — **intacto** (consumido únicamente en modo lectura a través de sus métodos públicos).
- `src/components/registro-app.tsx` — **intacto**.
- `src/components/student-profile.tsx` — **intacto**.
- `src/app/api/registro/route.ts` — **intacto** (los nuevos endpoints viven en subrutas propias de App Router).
- `src/lib/schema.sql` — **intacto**.

Tampoco se instalaron dependencias externas nuevas; todo opera sobre `jszip`, `@xmldom/xmldom`, `pdf-lib`, `zod` y `lucide-react`.

---

## 2. Inventario Completo de Módulos, Endpoints y Pruebas Creadas

| Módulo | Librería / Componente | Endpoint HTTP (App Router) | Suite de Pruebas |
| :--- | :--- | :--- | :--- |
| **1. Libro Oficial Excel (`.xlsx`)** | `src/lib/gradebook-workbook.ts` | `src/app/api/registro/gradebook-workbook/route.ts` | `tests/gradebook-workbook.test.ts` |
| **2. PDF Oficial de Actas y Sábana** | `src/lib/closing-archive-pdf.ts` | `src/app/api/registro/closing-pdf/route.ts` | `tests/closing-archive-pdf.test.ts` |
| **3. Validador Normativo MINERD** | `src/lib/minerd-compliance.ts` | *(Motor puro invocable en servidor/cliente)* | `tests/minerd-ordinances-exhaustive.test.ts` (`350+` casos) |
| **4. Analítica de Reenseñanza e Incidencias** | `src/lib/classroom-analytics.ts` + `src/components/reteaching-insights.tsx` | *(Cálculo 100 % en memoria, 0 carga en Neon)* | `tests/classroom-analytics.test.ts` |
| **5. Respaldo Integral `.zip` + Dry-Run** | `src/lib/account-backup-bundle.ts` | `src/app/api/registro/backup-bundle/route.ts` | `tests/account-backup-bundle.test.ts` |

---

## 3. Especificación de Endpoints HTTP (`GET` / `POST`)

### 3.1 `GET /api/registro/gradebook-workbook`
Exporta el Libro Oficial de Calificaciones en OpenXML `.xlsx` nativo con 7 pestañas (`Portada`, `P1`, `P2`, `P3`, `P4`, `Sabana_Anual` y hoja oculta `_meta` con IDs estables y hash `SHA-256`). Adapta automáticamente Inicial/Primaria C1 (`I/P/L`), Primaria C2, Secundaria Académica (`CE`) y Técnico-Profesional (`RA1–RA4`), funcionando tanto en cursos activos como archivados.

- **Parámetros query:**
  - `courseId` *(obligatorio, UUID)*: identificador del curso.
  - `schoolYear` *(opcional, `YYYY-YYYY`)*: año escolar del workspace (resuelto vía `yearOwner`).
- **Respuesta (`200 OK`):**
  - `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
  - `Content-Disposition: attachment; filename="libro-calificaciones-<codigo>-<schoolYear>.xlsx"`
  - `X-Workbook-SHA256: <hex-64>`
- **Ejemplo:**
  ```text
  GET /api/registro/gradebook-workbook?courseId=7237cad2-5c17-4dba-85c8-92febc76208e&schoolYear=2026-2027
  ```

---

### 3.2 `GET /api/registro/closing-pdf`
Genera en formato Carta Horizontal (`792 × 612 pt`) el PDF oficial foliado para firma de **Docente**, **Coordinación Pedagógica** y **Dirección**, con paginación automática (`21` alumnos por hoja, soportando `45–60+` alumnos sin cortar filas), sanitización `WinAnsi` segura y verificación criptográfica `SHA-256` / `HMAC-SHA256` impresa al pie de cada página.

- **Parámetros query (al menos uno requerido):**
  - `archiveId` *(opcional, UUID)*: imprime un `CourseClosingArchive` inmutable emitido (funciona incluso si el curso activo fue eliminado posteriormente, leyendo el snapshot `summary`).
  - `courseId` *(opcional, UUID)*: imprime la Sábana Anual y de Recuperación en vivo del curso.
  - `schoolYear` *(opcional, `YYYY-YYYY`)*.
- **Respuesta (`200 OK`):**
  - `Content-Type: application/pdf`
  - `Content-Disposition: attachment; filename="acta-cierre-<codigo>-<periodo-vN|sabana-anual>.pdf"`
  - `X-Document-SHA256: <hex-64>`
  - `X-Document-Pages: <N>`
- **Ejemplos:**
  ```text
  GET /api/registro/closing-pdf?archiveId=d290f1ee-6c54-4b01-90e6-d701748f0851&schoolYear=2026-2027
  GET /api/registro/closing-pdf?courseId=7237cad2-5c17-4dba-85c8-92febc76208e
  ```

---

### 3.3 `GET` y `POST /api/registro/backup-bundle`
Empaqueta y audita en seco (*dry-run*) la portabilidad completa de un año escolar.

- **`GET /api/registro/backup-bundle?schoolYear=2026-2027`**
  - Descarga `respaldo-integral-<schoolYear>.zip` con:
    - `backup/workspace-export.json` (`service.exportData(owner)`)
    - `actas/*.md` + `actas/INDEX.json`
    - `sabanas/*-sabana-anual.csv`
    - `bundle-metadata.json` (sello `America/Santo_Domingo`)
    - `MANIFEST.sha256`
  - Cabecera: `X-Backup-Manifest-SHA256: <hex-64>`.
- **`POST /api/registro/backup-bundle`** *(Verificador Dry-Run, 0 escrituras en BD)*
  - Acepta `multipart/form-data` con campo `file` (`.zip`, máx. `50 MB`) o cuerpo binario `application/zip`, validando cabecera `Origin`.
  - Valida hashes contra `MANIFEST.sha256`, detecta archivos faltantes o inyectados, valida esquema Zod, verifica integridad referencial cruzada (`courses ↔ students ↔ activities ↔ grades ↔ sessions ↔ attendance ↔ recoveries ↔ followups`) y recalcula el `SHA-256` de cada acta `.md`.
  - Responde `200 OK` (`{ data: BackupVerificationReport }`) si `valid === true`, o `422 Unprocessable Entity` con la lista detallada de `issues` si detecta corrupción o alteración.

---

## 4. Guía Rápida de Conexión en UI (< 10 minutos tras finalizar Frente 1)

### 4.1 Botón «Libro Excel Oficial (.xlsx)» (ej. en `executive-report.tsx` o `ledger.tsx`)
```tsx
const workbookUrl = yearUrl(
  `/api/registro/gradebook-workbook?${new URLSearchParams({
    courseId: course.id,
  }).toString()}`,
);
// En la barra de herramientas (.toolbar):
<a className="button secondary" href={workbookUrl} download>
  <Download size={16} /> Libro Excel (.xlsx)
</a>
```

### 4.2 Botón «Imprimir Acta Oficial PDF» (en `course-lifecycle.tsx` dentro de `DocumentList` / `Verified` y Sábana Anual)
```tsx
// Para un acta emitida (ClosingMetadata / CourseClosingArchive):
const closingPdfUrl = yearUrl(
  `/api/registro/closing-pdf?${new URLSearchParams({ archiveId: entry.id }).toString()}`,
);
<a className="button secondary compact" href={closingPdfUrl} download>
  <Download size={14} /> PDF firmable
</a>
```

### 4.3 Botón «Respaldo Integral Verificable (.zip)» y Verificación Dry-Run (en `preferences.tsx` o `courses-advanced.tsx`)
```tsx
const bundleUrl = yearUrl('/api/registro/backup-bundle');
<a className="button secondary" href={bundleUrl} download>
  <Download size={16} /> Respaldo integral (.zip + SHA-256)
</a>
```
Para verificar un `.zip` antes de restaurar:
```tsx
const form = new FormData();
form.set('file', selectedZipFile);
const res = await fetch(yearUrl('/api/registro/backup-bundle'), { method: 'POST', body: form });
const { data: report } = await res.json(); // report.valid, report.restorable, report.issues
```

### 4.4 Panel «Analítica de Reenseñanza e Incidencias» (en `executive-report.tsx` o `statistics.tsx`)
```tsx
import ReteachingInsightsPanel from '@/components/reteaching-insights';

<ReteachingInsightsPanel
  input={{
    course,
    period,
    activities: data.activities.filter((a) => a.courseId === course.id),
    gradesByActivity,
    specificCompetencies: data.specificCompetencies.filter((c) => c.courseId === course.id),
    blockTimes: timetable?.blockTimes ?? [],
  }}
/>
```

### 4.5 Pre-auditoría Normativa MINERD opcional antes de cierres oficiales
```tsx
import { auditCourseMinerdCompliance } from '@/lib/minerd-compliance';

const compliance = auditCourseMinerdCompliance({
  course,
  annualSummary,
  specificCompetencies,
});
// compliance.canFreeClose === true siempre; compliance.issues lista errores/advertencias Ordenanza 04-2023.
```
