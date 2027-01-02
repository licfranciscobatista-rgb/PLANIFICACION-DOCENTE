# Continuidad para la siguiente fase

Documento para que otra persona u otra IA siga exactamente donde quedó este trabajo. Reglas del negocio y mapa del sistema: [FLUJO-ACTUAL.md](FLUJO-ACTUAL.md). Contratos de los documentos Excel, PDF y respaldo: [HANDOFF-FRENTE-PARALELO-2.md](HANDOFF-FRENTE-PARALELO-2.md). Restaurar un respaldo y volver a subir el Excel: [HANDOFF-RESTAURACION-Y-REIMPORTACION.md](HANDOFF-RESTAURACION-Y-REIMPORTACION.md). Trabajo en Windows: [HANDOFF-LOCAL.md](HANDOFF-LOCAL.md).

---

## 1. Estado del repositorio

- **`main`:** `fd1c6ea`. Ya tiene unidos el pull request [#6](https://github.com/licfranciscobatista-rgb/PLANIFICACION-DOCENTE/pull/6) (este trabajo), el de Windows y la restauración con la reimportación.
- **Pull request [#7](https://github.com/licfranciscobatista-rgb/PLANIFICACION-DOCENTE/pull/7)**, abierto: la rama `claude/inspiring-bohr-fsxqpd` corrige la publicación, los informes para padres y el acta. Incluye lo que esta rama tenía hasta `efb0f77` (sección 1.4).
- **Rama `claude/wonderful-bardeen-bjw608`:** sigue encima de ese pull request, desde `322d077`, con lo de la sección 1.5. Último commit con código: `8688b45`. Como contiene todo el #7, el pull request de esta rama a `main` basta para publicar las dos.
- **En producción sigue `d563fea`**, la versión anterior a #6: el despliegue de `fd1c6ea` falló. No se tocaron ni la base ni el servicio publicado. Causa y arreglo, en la sección 1.4.
- **Dependencias:** ninguna nueva.

### 1.1 Archivos creados

**Servidor**

| Archivo | Propósito |
| --- | --- |
| `src/lib/registro/*.ts` (24) | Los dominios que antes vivían en `service.ts`. |
| `src/lib/values.ts` | Conversión de filas (`str`, `num`, `json`) y validación de solicitudes (`parse`). |
| `src/lib/request-context.ts` | Sesión, año escolar, base y servicio de cada ruta. |
| `src/lib/api-response.ts` | Origen permitido, descargas y errores con código; ningún detalle interno llega al docente. |
| `src/lib/limited-form.ts` | Lee un archivo subido sin pasar de su límite. |
| `src/lib/batch-reader.ts` | Reúne en una consulta lo que un informe pide por estudiante. |
| `src/lib/closed-rules.ts`, `course-lock.ts` | Reglas congeladas al cerrar y regla del candado que muestra la pantalla. |
| `src/lib/course-handover.ts` | Entrega de un curso a otro docente. |
| `src/lib/document-verifier.ts` | Compara un acta recibida con la que emitió el sistema. |
| `src/lib/early-warning.ts`, `interventions.ts` | Alerta temprana y registro de citación o acuerdo. |
| `src/lib/evidence-booklet.ts`, `pdf-kit.ts` | Cuadernillo de evidencias y piezas comunes de todos los PDF. |
| `src/lib/course-attendance.ts`, `csv.ts` | Conteo de asistencia para exportar y celdas CSV sin fórmulas ejecutables. |
| `src/lib/student-identity.ts` | Cuándo dos fichas son la misma persona. |
| `src/lib/backup.ts` | Tablas que entran en el respaldo; la suite falla si falta una. |
| `src/lib/rounding.ts` | Redondeo decimal exacto. |
| `src/lib/workbook-archive.ts`, `workbook-reader.ts` | Abren Excel y `.zip` con límites y sin detener el servidor. |
| `scripts/benchmark-course.ts` | Mide consultas y tiempo de los informes de un curso. |

**Navegador**

| Archivo | Propósito |
| --- | --- |
| `src/lib/outbox.ts`, `capture-queue.ts` | Cola de guardado sin conexión y su unión con las pantallas. |
| `public/sw.js`, `src/lib/offline-copy.ts` | Abren la página sin internet con lo último consultado. |
| `src/lib/score-cells.ts`, `src/components/use-cell-draft.ts` | Notas de una tabla guardadas una por una, y su borrador. |
| `src/components/screen-boundary.tsx`, `src/app/error.tsx` | Una pantalla que falla no tumba la página. |
| `src/components/use-school-day.ts` | La fecha de hoy en una pestaña abierta desde ayer. |
| `src/lib/session-status.ts`, `daily-ratings.ts` | Reglas que comparten servidor y pantalla. |
| `src/components/app-views.ts`, `sidebar.tsx`, `topbar.tsx`, `quick-jump.tsx`, `course-tabs.tsx` | Vistas, menú, barra superior, salto rápido y selector de curso. |
| `src/components/home.tsx`, `overdue-activities.tsx`, `onboarding-checklist.tsx`, `school-clock-pill.tsx`, `student-directory.tsx`, `plan-panel.tsx`, `history.tsx` | Pantallas que estaban dentro de `registro-app.tsx`. |
| `src/components/modal.tsx` | Base de las ventanas: encierra el foco y lo devuelve. |
| `src/components/early-warning.tsx`, `intervention-dialog.tsx` | Aviso de Inicio y ventana de citación o acuerdo. |
| `src/components/near-passing.tsx` | Aviso «A un paso de aprobar», con sus dos opciones. Lo usan Inicio, la sábana anual, la ficha y el cierre. |
| `src/components/course-handover.tsx`, `document-verifier.tsx`, `student-other-courses.tsx`, `sync-status.tsx`, `course-downloads.tsx`, `course-insights.tsx`, `lock-notice.tsx` | Interfaz de cada función nueva. |
| `src/app/features.css` | Estilos de lo nuevo. Las reglas de pantallas existentes siguen en sus archivos. |

**Pruebas:** `tests/{activity-ready,minor-rules,offline-page,period-dates,period-grade-agreement,score-cells,backup,closed-rules,concurrency,course-exports,course-handover,course-lock,document-verifier,early-warning,evidence-booklet,limits,near-passing,outbox,report-batching,schema-migrations,security-hardening,student-identity,tenant-isolation,write-locks}.test.ts`, `tests/support/*`, `tests/fixtures/schema/*.sql` (esquemas de tres versiones anteriores), `tests/flujos/*` y `playwright.flujos.config.ts` (recorridos en navegador).

### 1.2 Archivos modificados con cambio de fondo

| Archivo | Cambio |
| --- | --- |
| `src/lib/service.ts` | De 8 852 a unas 950 líneas. Mismos métodos públicos; delega en `registro/`. |
| `src/components/registro-app.tsx` | De 3 830 a unas 720 líneas. |
| `src/lib/schema.sql` | Sección 2.2. |
| `src/app/api/registro/**`, `src/app/api/supervision/route.ts` | Contexto y errores comunes; acciones nuevas en la sección 2.3. |
| `src/components/captures.tsx`, `participation-cards.tsx`, `quick-grade-matrix.tsx` | Cola sin conexión y candado visible. |
| `src/lib/client.ts` | Actualización silenciosa, lectura sin conexión y reutilización de consultas pesadas mientras no se guarde nada. |
| `src/lib/recovery.ts`, `src/lib/registro/annual.ts` | Decisión del docente sobre una nota final a un paso del mínimo. |
| `src/lib/registro/course-reports.ts` | El reporte a Dirección usa la nota final de la sábana anual. |
| `src/lib/course-documents.ts` | Acta de entrega, verificación y reglas congeladas. |
| `src/lib/{gradebook-workbook,closing-archive-pdf,account-backup-bundle,classroom-analytics}.ts` | Módulos del segundo frente, integrados y corregidos. |

### 1.3 Archivo eliminado

`src/components/attendance-risk.tsx`: lo reemplaza `early-warning.tsx`, que incluye la asistencia. La acción `attendance-alerts` sigue en la API y con sus pruebas, pero ninguna pantalla la usa.

### 1.4 Revisión después de unir

| Qué pasaba | Causa | Arreglo |
| --- | --- | --- |
| **Render no publicaba la versión nueva.** | Render compila con las variables de producción a la vista y `tests/tenant-isolation.test.ts` usa el modo de demostración, prohibido allí. | `npm test` carga antes `tests/support/entorno.ts`, que quita esas variables. `tests/entorno.test.ts` avisa si `render.yaml` gana una nueva. |
| **Volver a subir un Excel podía poner las notas de una actividad en otra**, o deshacer correcciones más recientes. | Las columnas se emparejaban por título y posición, y cada celda se comparaba solo con el registro. | El libro guarda cómo estaba al descargarse y se comparan los tres valores. Columnas solo por identificador; todo en una transacción. |
| **Un acta alterada dentro del `.zip` salía certificada** al restaurarla. | La restauración firmaba de nuevo cualquier acta. | Solo firma las que demuestra que emitió el sistema; las demás quedan «sin certificar». |
| **Un archivo de 88 KB podía tumbar el servidor.** | Un JSON o un Excel comprimido se leía sin límite de memoria. | Límites antes de leer, en `account-backup-bundle.ts` y con `workbook-archive.ts` en el Excel. |
| Restaurar un curso de 40 hacía 9 500 consultas (25 s con 2 ms de red). | Una consulta por fila. | Por bloques: 38 consultas. |
| Restaurar pasaba del límite de la cuenta gratuita y podía ocupar el año siguiente. | Faltaban esas dos comprobaciones. | `PLAN_LIMIT` y `FUTURE_SCHOOL_YEAR`. |
| «1 estudiantes», «1 clases» en pantallas y PDF. | Texto fijo. | `src/lib/plural.ts` (antes en `src/components`) en todos los conteos de personas, clases y días. |

### 1.5 Segunda revisión (1 y 2 de enero de 2027)

Son los fallos de la [sección 8 de HANDOFF-LOCAL](HANDOFF-LOCAL.md) que quedaban pendientes, lo que apareció al corregirlos y los puntos 4 a 6 de la lista anterior de pendientes. Cada arreglo tiene su prueba.

| Qué pasaba | Arreglo | Commit |
| --- | --- | --- |
| **La nota final del año dejaba fuera períodos.** En un curso por competencias, la CF no contaba un período calificado con las cuatro partes o con el cuadro directo. En un curso al azar daba 46.44 y los períodos promediaban 74.32. También está en la versión publicada. | `computeAnnualStudentRow`: si algún período no separa competencias, la CF promedia los períodos. | `54a37be` |
| **La ficha, el libro, la sábana y los reportes podían dar notas distintas** del mismo período cuando se mezclaban formas de captura. | Una sola regla, `gradeSource` y `ledgerGrade` en `profile-grade.ts`. | `5436015` |
| **Lo escrito en la captura directa se perdía** al cambiar de pantalla; y guardar el cuadro del período en un curso descartaba en silencio el borrador de otro. | Borrador por celda y guardado de lo que cambió, `dfaf6ca`. | `dfaf6ca` |
| Sin internet no se podía volver a abrir la página, ni guardar la captura directa o el cuadro del período. | *Service worker*, copia por cuenta y las dos tablas dentro de la cola. | `3322281`, `dfaf6ca` |
| Con el servidor de Render dormido había que esperar cerca de un minuto sin poder hacer nada. | A los cuatro segundos se muestra lo último que se vio y se puede pasar lista. | `c74d465` |
| Al publicar una versión nueva, una pestaña abierta se quedaba en blanco al entrar en Estadísticas o en los informes. | `screen-boundary.tsx`. | `3322281` |
| Un examen recién creado no quedaba listo para calificar; la libreta proponía un valor que el plan no admite; P1 se proponía con las fechas de P2. | Instrumento directo, máximo del plan y fechas que no se cruzan, con aviso. | `c5a99c8` |
| La impresión de la ficha salía sin nota, en gris claro o con el nombre cortado. | Impresión siempre en claro y nombres en dos líneas. | `399ec77` |
| El reporte a Dirección mezclaba períodos sin recuperar con una final recuperada, daba una nota provisional distinta de la sábana y promediaba la asistencia por período: alguien con tres ausencias y cuatro excusas salía con 100 %. | Las tres cifras salen de la sábana y del registro oficial. Los períodos recuperados llevan `†`, también en el cuadernillo; los que faltan dicen «En curso». | `5436015`, `40fe5b7`, `9ca5982` |
| En modo oscuro no se leían los campos del encabezado de la captura directa. | `features.css`. | `dfaf6ca` |
| Las clases posteriores al retiro dejaban libretas pendientes en el resumen por competencias. | `period-competencies.ts`. | `d80e818` |
| **Las actividades creadas desde el menú nacían siempre en P2,** aunque el período activo fuera otro. Desde febrero habrían ido al período equivocado. También está en la versión publicada. | Actividades sigue al período activo hasta que se elija otro. Lo destapó un recorrido que fallaba según el orden; ahora cada uno empieza con P2 activo (`tests/flujos/apoyo.ts`). | `8688b45` |
| Textos, plurales, la sábana «sin cerrar» y las tablas que el teclado no alcanzaba. | Varios. | `cf256d9` |

`report()` pasó de 790 líneas en una función a cuatro módulos. El resultado se comparó con el anterior en 1 600 informes al azar, con todas las formas de calificar: idéntico.

---

## 2. Mapa actualizado

### 2.1 Cómo se dividió `service.ts`

`RegistroService` conserva `ensureOwner`, `requireCourse`, `roster`, `log`, `operation`, `within(tx)` y `forStudents(lista)`. Cada dominio es una función `(service, ownerId, …)`:

`bootstrap` · `student-report` (con `period-evidence`, `period-categories` y `period-competencies`) · `ledger` · `attendance` · `attendance-register` · `attendance-import` · `course-reports` · `annual` · `activities` · `grades` · `criteria` · `courses` · `course-closing` · `timetable` · `sequences` · `plans` · `profiles` · `roster` · `followups` · `accounts` · `shared`

Los métodos marcados `@internal` los usan los módulos, no las rutas.

### 2.2 Base de datos (`src/lib/schema.sql`)

| Objeto | Para qué |
| --- | --- |
| Tabla `course_closed_rules` (+ columna `inherited`) | Plan, cuadro directo y escala con que se cerró cada período; `inherited` marca las que vinieron con un curso recibido. |
| Columna `student_recoveries.final_decision` (`jsonb`) | Lo que decidió el docente sobre una nota final a un paso del mínimo, con la nota exacta, el momento y la fecha. |
| Tabla `course_handovers` | Entregas: a quién, vencimiento, acta y huella del código. |
| Índice `closing_by_fingerprint` | Buscar un acta por su SHA-256. |
| Llaves foráneas con `owner_id`, ahora `DEFERRABLE` | Mover un curso completo de cuenta en una transacción. |
| `guard_academic_record` (disparador `course_guard`) | Cubre 20 tablas; usa las fechas con que se cerró el período y admite el traspaso solo con `registro.handover`. |
| `guard_closed_dates` | No deja mover las fechas de un período cerrado en algún curso. |

Todo es aditivo y repetible: la versión anterior de la aplicación sigue funcionando sobre el esquema nuevo.

### 2.3 Acciones nuevas de la API

| Método | Acción o ruta | Devuelve |
| --- | --- | --- |
| GET | `early-warnings` | Estudiantes que necesitan atención, con motivos. |
| GET | `pending-final-decisions` | Notas finales a un paso del mínimo que esperan decisión, en los cursos cuyo año terminó. |
| GET | `student-across-courses` | Resumen de las otras materias del estudiante. |
| GET | `course-insights` | Diagnóstico de reenseñanza de un período. |
| GET | `course-evidence-pdf` | Cuadernillo de un período o del año. |
| GET | `handovers`, `handover-private-notes` | Entregas y notas privadas que se quedaron. |
| POST | `register-intervention` | Citación o acuerdo; idempotente. |
| POST | `decide-final-grade` | Eleva una nota final al mínimo o la deja como está (`raised`, `kept`). |
| POST | `create-handover`, `preview-handover`, `accept-handover`, `cancel-handover`, `use-own-rules` | Entrega de un curso. |
| POST | `quick-grade-cells`, `period-sheet-cells` | Notas sueltas de la captura directa y del cuadro del período; idempotentes. `quick-grade-save` y `period-sheet-grades` siguen para las pestañas que ya estaban abiertas. |
| POST | `verify-document` | Si un acta es auténtica y qué líneas cambiaron. También en `/api/supervision`. |
| GET | `/api/registro/{gradebook-workbook,closing-pdf,backup-bundle}` | Excel, PDF y respaldo. |
| POST | `/api/registro/{backup-restore,gradebook-import}` | Restaurar un respaldo y volver a subir el Excel. |

### 2.4 Tipos nuevos en `model.ts`

`DocumentVerification`, `CourseFamilyReports`, `CourseEvidence`, `CourseAttendance`, `HandoverCreated`, `HandoverPreview`, `CourseHandovers`, `StudentAcrossCourses`, `QuickGradeSheet`; y los campos `Course.closedRanges`, `StudentReport.profileApplies`, `StudentReport.recovery`, `beforeRecovery` en el reporte a Dirección y `archiveType: 'handover'`. En `recovery.ts`: `NearPassing`, `NearPassingStudent` y `FinalDecision`.

---

## 3. Decisiones y contratos

### 3.1 Firmas que conviene conocer

```ts
service.operation(ownerId, requestId, payload, (tx, operationId) => receipt) // una sola vez por requestId
service.within(tx)                       // el mismo servicio dentro de una transacción abierta
service.forStudents(roster)              // lecturas agrupadas para toda la lista
perStudent(sql, posición)                // declara una consulta que se agrupa por estudiante
createHandover(db, service, owner, me, { courseId, email, reason, sharePrivate })
acceptHandover(db, service, me, { code, courseCode? })
verifyDocument(db, account, content)     // authentic | altered | restored | unknown | damaged | unverifiable
saveCapture(action, input, { target, label })   // guarda o encola en el navegador
service.saveQuickGradeCells(ownerId, { requestId, courseId, period, batchId, cells }) // cells: { studentId, columnId, before, score }
service.savePeriodSheetCells(ownerId, { requestId, courseId, period, cells })
gradeSource(report, useProfileGrade)     // de dónde sale la nota del período: parts | direct | profile | plan
lockedPeriod(course, { date } | { period })     // período cerrado que lo protege, o null
service.decideFinalGrade(ownerId, { courseId, studentId, stage, exact, choice })  // 409 si la nota ya es otra
raisedFrom(row)                          // nota exacta de quien fue elevado al mínimo, o null
```

### 3.2 Códigos de error que usa la interfaz

| Código | Significado |
| --- | --- |
| `REVISION_CONFLICT`, `ASSESSMENT_REVISION_CONFLICT` | Otra pestaña guardó la misma clase, actividad o nota. |
| `STALE_PLAN` | El plan del período cambió desde que se abrió. **Nuevo.** |
| `FINAL_GRADE_CHANGED` | La nota final cambió desde que el docente la vio; debe revisarla antes de decidir. **Nuevo.** |
| `IDEMPOTENCY_CONFLICT` | El mismo `requestId` con otros datos. |
| `COURSE_LOCKED`, `PERIOD_LOCKED` | Curso archivado o período cerrado. |
| `COURSE_IN_HANDOVER`, `HANDOVER_NOT_AVAILABLE`, `COURSE_CODE_TAKEN` | Entrega de un curso. **Nuevos.** |
| `BUSY` | Dos guardados chocaron en la base; el navegador reintenta. **Nuevo.** |
| `IMPORT_PREVIEW_STALE` | El registro cambió después de revisar el Excel; la pantalla vuelve a comparar. **Nuevo.** |
| `WORKSPACE_NOT_EMPTY`, `SCHOOL_YEAR_EXISTS`, `SCHOOL_YEAR_MISMATCH`, `FUTURE_SCHOOL_YEAR` | Destino que no puede recibir un respaldo. **Nuevos.** |
| `OFFLINE`, `SESSION`, `UNAVAILABLE` | Los pone el navegador: sin red, sesión vencida, servidor caído. **Nuevos.** |

### 3.3 Reglas del negocio

- **Al cerrar se congelan las reglas** del período en ese curso. Antes, cambiar pesos o escala movía notas ya certificadas.
- **Entrega de un curso:** se mueve completo en una transacción; nada se duplica. El acta parcial es obligatoria, el código vence en 14 días, sirve una vez y solo para la cuenta con ese correo. Las observaciones privadas se quedan con quien entrega, salvo que decida compartirlas. Quien recibe sigue con las reglas heredadas hasta que elija las suyas.
- **Mismo estudiante en varios cursos:** misma matrícula y nombre compatible. Las matrículas que inventa la aplicación no cuentan como prueba.
- **Asistencia y alerta temprana:** secciones 4.3 y 4.4 de FLUJO-ACTUAL.
- **Nota final a un paso del mínimo:** el docente pidió que el programa solo avise y que la decisión sea suya. La regla completa está en la sección 4.6 de FLUJO-ACTUAL y sus pruebas, en `tests/near-passing.test.ts`. Quien siga no debe agregar un redondeo automático ni una recomendación. En P1 a P4 decidió que basta con el aviso al cerrar, sin botón para elevar.

### 3.4 Variables de entorno

Ninguna obligatoria nueva. Opcionales: `COURSE_ARCHIVE_SIGNING_KEY` y `COURSE_RETENTION_DAYS` (ver `.env.example`). Para pruebas: `TEST_DATABASE_URL`, `UI_BROWSER_CHANNEL`, `UI_BROWSER_PATH`, `FLUJOS_PORT`.

---

## 4. Pruebas ejecutadas

Resultados de la rama de la sección 1, en Linux con Chromium.

| Comprobación | Resultado |
| --- | --- |
| `npm run typecheck` | 0 errores |
| `npm run lint` | 0 errores y 4 avisos de dependencias de *hooks* que ya existían |
| `npm test` con las variables de Render y Node.js 24.22.1 | 381 de 381, en 5 min 43 s |
| `npm test` con `TEST_DATABASE_URL` (suma concurrencia en PostgreSQL 16) | 469 de 469 |
| La suite completa con PostgreSQL 16 en lugar de la base embebida | 435 de 440. Las cinco restantes reabren una base en disco, algo que solo existe en la embebida: `workflow.test.ts` (reapertura y la exportación que depende de ella) y las tres de `schema-migrations.test.ts` |
| `npm run test:flujos` | 43 de 43, en una sola ejecución y en su orden |
| `npm run test:ui` | 142 de 142 en accesibilidad, recorridos y errores de consola, **sin comparar capturas** (`--ignore-snapshots`): las de referencia son de Windows con Edge |
| `npm run build` | Correcto, también con las variables de Render |
| Arranque como en Render (`db:migrate` dos veces y `npm start`) | Responde 200 en `/api/health`; sin sesión no entrega datos |
| `npm audit --omit=dev` | 0 vulnerabilidades |

**Migración y vuelta atrás, en PostgreSQL real**

- Con `main` se creó un registro de 3 cursos, 42 estudiantes, 1 281 marcas, 1 663 notas y un acta. Migrado tres veces a esta versión conserva las mismas filas y la misma huella del acta. Al comparar 179 informes, 143 114 valores son idénticos; los demás difieren en 0.01 por la corrección del redondeo. Esta comparación es de `0d43d63`; lo que llegó a `main` solo agrega una columna y cambia la nota final del reporte a Dirección (29 523 valores idénticos entre ambos en 16 cursos al azar).
- Las 207 pruebas de `main` pasan sobre el esquema nuevo: durante el despliegue, o si hay que volver a la versión anterior, la aplicación sigue funcionando.

**Rendimiento** (`npx tsx scripts/benchmark-course.ts 40 5`: 40 estudiantes, cuatro períodos, 5 ms por consulta). La huella de cada resultado era la misma en las dos versiones hasta `0d43d63`. Después cambiaron las de la sábana, que lleva la decisión del docente, y la del reporte a Dirección, que ahora usa esa nota final.

| Operación | `main` | Esta rama |
| --- | --- | --- |
| Reporte a Dirección, año completo | 2 095 consultas · 13 863 ms | 49 · 553 ms |
| Recuperación y cierre anual | 2 310 · 15 246 ms | 51 · 601 ms |
| Guardar recuperaciones | 2 357 · 15 783 ms | 58 · 762 ms |
| Libro de calificaciones de un período | 575 · 3 737 ms | 21 · 203 ms |
| Informe de un estudiante con su comparación | 521 · 3 358 ms | 26 · 250 ms |
| Guardar notas con rúbrica | 262 · 1 688 ms | 21 · 168 ms |
| Guardar asistencia | 66 · 444 ms | 23 · 158 ms |
| Guardar valoración diaria | 64 · 434 ms | 21 · 142 ms |
| Importar una nómina | 49 · 309 ms | 9 · 66 ms |

Restaurar un respaldo de 10 cursos de 40 estudiantes (95 000 filas): 38 consultas, 4,4 s y unos 140 MB de memoria; descargarlo, 14 s y 160 MB.

Cola de guardado: 69 jornadas al azar con una red que falla de todas las formas, cerrando y abriendo la página, en asistencia, valoración, notas, captura directa y cuadro del período. Nada se perdió ni se guardó dos veces.

Otras medidas: aviso de notas a un paso del mínimo, 1 consulta mientras dura el año y unos 250 ms por curso de 40 cuando termina; alerta temprana, 14 consultas y 62 ms con 12 600 marcas; entregar un curso de 3 150 marcas, 515 ms, y recibirlo, 481 ms, en una base con 1,26 millones; cuadernillo anual de 90 estudiantes, 48 consultas y 1,4 s.

**Sin comprobar:** correo y sesión reales de Neon Auth (que la copia sin internet se borra al vencer la sesión se probó con un intermediario que imita la redirección), el despliegue real en Render (se ensayó su comando, sus variables y su versión de Node), Excel y una impresora reales, un teléfono físico, y la interfaz de quien recibe un curso con dos cuentas de verdad (el servidor sí tiene sus pruebas; la ventana se revisó con una respuesta simulada).

---

## 5. Pendientes, riesgos y próximos pasos

### 5.1 Decisiones del centro
1. **Plantilla de SIGERD.** La hoja `Carga` del libro de Excel trae enteros y nombres claros, pero no pude comprobar las columnas de la plantilla vigente. Hace falta un archivo de muestra; el orden está en `src/lib/gradebook-workbook.ts`.
2. **Clave de firma de las actas.** Sin `COURSE_ARCHIVE_SIGNING_KEY` las actas llevan solo su huella. Conviene decidirlo antes de emitir actas reales y guardar una copia de la clave.
3. **Cuatro reglas que nadie ha confirmado,** en [HANDOFF-LOCAL](HANDOFF-LOCAL.md), sección 8.4. La más urgente: el programa no admite fechas anteriores al 1 de octubre de 2026, así que P1 no cabe delante de P2.

### 5.2 Por hacer, en orden
1. **Publicar las correcciones.** El pull request [#7](https://github.com/licfranciscobatista-rgb/PLANIFICACION-DOCENTE/pull/7) y esta rama, que ya lo contiene. Antes de unir, descargar un respaldo; después, poner `ADMIN_USER_IDS` en Render. Mientras tanto conviene no usar las dos rutas nuevas (restaurar un respaldo y volver a subir el Excel) ni emitir actas del año en cursos que mezclen formas de calificar.
2. **Capturas de referencia.** Hay que regenerarlas en Windows, mirando cada diferencia (`npm run test:ui:actualizar`): cambiaron textos de Inicio, Asistencia e Importación.
3. **Comprobaciones con equipos reales:** sección 6.
4. **Rediseño visual.** Lo lleva la otra sesión, en un pull request posterior al #7. Esta rama no tocó `globals.css`, `dark-theme.css`, `components-theme.css` ni `screens-theme.css`.
5. **Dos piezas para lo mismo:** `use-dialog-focus.ts` y `Popup` de `modal.tsx` encierran el foco, y `tests/ui/flujos/` repite parte de `tests/flujos/`. Conviene quedarse con una de cada cuando termine el rediseño: las tres ventanas que usan la primera (`activity-workspace.tsx`) tienen su propio estilo.
6. **Quitar las formas antiguas de guardar tablas** (`quick-grade-save` y `period-sheet-grades`) cuando nadie tenga abierta una pestaña anterior a esta versión. `attendance-alerts` tampoco se usa en pantalla.

### 5.3 Riesgos conocidos
- `npm test` corre en cada despliegue de Render (`render.yaml`). Si el plan gratuito se queda corto de minutos, conviene moverlo a GitHub Actions.
- Un acta dañada en la base detiene el respaldo completo. Es a propósito: avisa en lugar de guardar un documento alterado.
- La primera migración de esta versión reconstruye llaves foráneas: 1,5 s con 1,26 millones de marcas; las siguientes, 0,3 s.
- Las fechas anteriores al 1 de octubre de 2026 se rechazan (`PERIOD_START` en `src/lib/model.ts`): en 2026–2027 no se puede registrar la asistencia de agosto y septiembre.

---

## 6. Para seguir en tu computadora

Lo que solo se comprueba con Windows, Excel y un teléfono. Copia lo que hay entre las líneas y pégalo en Claude Code, abierto en la carpeta del proyecto.

````markdown
Trabaja en **Registro Docente MINERD** (Next.js 16, React 19, PostgreSQL/Neon, PGlite, Playwright). El programa está terminado y revisado. A ti te toca lo que solo se comprueba en esta computadora con Windows. Lee primero `docs/HANDOFF-SIGUIENTE-FASE.md`, `docs/HANDOFF-LOCAL.md` y `docs/HANDOFF-RESTAURACION-Y-REIMPORTACION.md`.

Trabaja sin detenerte a preguntar, salvo donde dice **DETENTE**.

**1. Prepara una copia aparte.** Necesitas Node.js 22 a 24 y Microsoft Edge.

```powershell
git fetch origin
git worktree add ../registro-comprobacion -b local/comprobacion-final origin/main
cd ../registro-comprobacion
npm ci
```

Comprueba que esa copia ya incluye `tests/support/entorno.ts`. Si no está, la corrección todavía no llegó a `main`: usa `origin/claude/wonderful-bardeen-bjw608` en su lugar.

**DETENTE si hay una base real configurada.** Comprueba, sin mostrar nunca el valor:

```powershell
Select-String -Path .env* -Pattern '^\s*DATABASE_URL\s*=\s*\S' -Quiet
[bool]$env:DATABASE_URL
```

Si alguno responde `True`, no ejecutes la aplicación ni las pruebas y avísame.

**2. Capturas.** Ejecuta `npm run test:ui`. Mira cada diferencia: si es un cambio intencional, regenera esa captura; si es un defecto, arréglalo antes. No las regeneres en bloque sin mirarlas.

**3. Excel de verdad.** Con la demo, descarga el libro de un curso, abre el archivo en Excel, cambia tres notas y una recuperación, guárdalo y súbelo en Importación de datos. Deben aparecer solo esos cuatro cambios. Repite después de corregir una de esas notas en la aplicación: debe avisar y no pisarla.

**4. Impresión.** Imprime en carta el acta, la sábana y el cuadernillo, y comprueba que nada queda cortado.

**5. Teléfono real.** Pasa lista en una clase de prueba, activa el modo avión, sigue marcando y desactívalo. Comprueba que todo llegó una sola vez.

**6. SIGERD.** Si tengo una plantilla vigente, compárala con la hoja `Carga` del libro y dime qué columnas cambian. **DETENTE** antes de cambiar su orden.

**Reglas:** no omitas ni debilites una prueba para que pase. Usa solo datos ficticios. No cambies cálculos ni `src/lib/schema.sql` sin una prueba que lo justifique. Haz commits pequeños en español.

**Entrega:** ejecuta `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:flujos`, `npm run test:ui` y `npm run build`; actualiza `docs/HANDOFF-LOCAL.md` y sube la rama con `git push -u origin local/comprobacion-final`. **DETENTE ahí:** no la unas a `main` ni publiques nada; dime que está lista.
````
