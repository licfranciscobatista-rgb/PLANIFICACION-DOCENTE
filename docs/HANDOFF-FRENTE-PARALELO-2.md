# Handoff Técnico — Frente Paralelo 2 (Arquitectura Cero-Colisión)

> **Estado: integrado.** Los cinco módulos ya están conectados a la interfaz (sección 4). Al
> integrarlos cambiaron algunos contratos; esta versión describe cómo quedaron:
>
> - Las tres rutas usan `requestContext` (`src/lib/request-context.ts`), leen el curso con un número
>   fijo de consultas y responden los errores como el resto de la API. Ya no envían cabeceras `X-…`.
> - El `POST` de respaldo solo acepta `multipart/form-data` con el campo `file` y responde siempre
>   `200` con el informe; `valid` dice si el paquete está completo. Un `.zip` que se infla al abrirlo
>   se rechaza sin agotar la memoria.
> - El libro de Excel trae además las hojas `Asistencia` y `Carga` (enteros para digitar en SIGERD,
>   con la nota exacta al lado) y neutraliza textos que Excel leería como fórmula. Redondear nunca
>   aprueba: 69.5 va como 69, salvo que el docente la haya elevado a 70 (regla 4.6 de FLUJO-ACTUAL).
> - El PDF de un acta dice lo mismo que su documento `.md`, con los datos del día en que se emitió.
> - Los documentos se presentan como apoyo interno al Registro de Grado, no como formato oficial del
>   ministerio: la plantilla vigente de SIGERD no se pudo comprobar.
> - La asistencia sigue una sola regla en toda la aplicación (tres tardanzas valen una ausencia y una
>   excusa no cuenta como asistencia).

## 1. Garantía de Aislamiento (Cero Conflictos de Merge con el Frente 1)

En el momento de crearlos, ninguno de los 5 archivos reservados para la refactorización del Frente 1 fue modificado:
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
Exporta el Libro Oficial de Calificaciones en OpenXML `.xlsx` nativo con 9 pestañas (`Portada`, `P1`, `P2`, `P3`, `P4`, `Sabana_Anual`, `Asistencia`, `Carga` y hoja oculta `_meta` con IDs estables y hash `SHA-256`). Adapta automáticamente Inicial/Primaria C1 (`I/P/L`), Primaria C2, Secundaria Académica (`CE`) y Técnico-Profesional (`RA1–RA4`), funcionando tanto en cursos activos como archivados.

- **Parámetros query:**
  - `courseId` *(obligatorio, UUID)*: identificador del curso.
  - `schoolYear` *(opcional, `YYYY-YYYY`)*: año escolar del workspace (resuelto vía `yearOwner`).
- **Respuesta (`200 OK`):**
  - `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
  - `Content-Disposition: attachment; filename="libro-calificaciones-<codigo>-<schoolYear>.xlsx"`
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
  - `Content-Disposition: attachment; filename="acta-<codigo>-<periodo>-v<N>.pdf"` o `sabana-anual-<codigo>.pdf`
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
- **`POST /api/registro/backup-bundle`** *(Verificador Dry-Run, 0 escrituras en BD)*
  - Acepta `multipart/form-data` con campo `file` (`.zip`, máx. `50 MB`), validando cabecera `Origin`.
  - Valida hashes contra `MANIFEST.sha256`, detecta archivos faltantes o inyectados, valida esquema Zod, verifica integridad referencial cruzada (`courses ↔ students ↔ activities ↔ grades ↔ sessions ↔ attendance ↔ recoveries ↔ followups`) y recalcula el `SHA-256` de cada acta `.md`.
  - Responde `200 OK` (`{ data: BackupVerificationReport }`). Si detecta corrupción o alteración, `valid` es `false` e `issues` trae la lista detallada.

---

## 4. Dónde está conectado cada módulo

| Módulo | Pantalla | Archivo |
| :--- | :--- | :--- |
| Libro de Excel | Informes → Reporte a Dirección → «Libro de calificaciones» | `src/components/course-downloads.tsx` |
| Sábana anual en PDF | Informes → Reporte a Dirección → «Sábana anual para firmar» | `src/components/course-downloads.tsx` |
| Acta en PDF | Cursos → Ajustes avanzados → «Verificar y abrir» → «PDF para firmar» | `src/components/course-lifecycle.tsx` |
| Respaldo `.zip` y su comprobación | Herramientas → Historial y respaldo | `src/components/history.tsx` |
| Diagnóstico de reenseñanza | Informes → Reporte a Dirección → «Ver el diagnóstico» | `src/components/course-insights.tsx`, `GET /api/registro?action=course-insights` |
| Avisos normativos | Al revisar un cierre, como advertencias que no lo impiden | `service.prepareClosing` (`warnings`), `course-lifecycle.tsx` |

`report.restorable` de `BackupVerificationReport` indica que las referencias del paquete están
completas. La aplicación todavía no restaura respaldos: la interfaz solo afirma que el archivo está
completo y sin cambios.
