# Continuidad para la siguiente fase

Documento para que otra persona u otra IA siga exactamente donde quedó este trabajo. Reglas del negocio y mapa del sistema: [FLUJO-ACTUAL.md](FLUJO-ACTUAL.md). Contratos de los documentos Excel, PDF y respaldo: [HANDOFF-FRENTE-PARALELO-2.md](HANDOFF-FRENTE-PARALELO-2.md).

---

## 1. Estado del repositorio

- **Rama:** `claude/wonderful-bardeen-bjw608`, con `main` (`46c8c95`) ya unida. Pull request: [#6](https://github.com/licfranciscobatista-rgb/PLANIFICACION-DOCENTE/pull/6), abierto y sin unir.
- **Último commit con código:** `5d72c79`. El siguiente solo cambia documentación.
- **Dependencias:** ninguna nueva. Se agregó la entrada `test:flujos` a `package.json`.

### 1.1 Archivos creados

**Servidor**

| Archivo | Propósito |
| --- | --- |
| `src/lib/registro/*.ts` (21) | Los dominios que antes vivían en `service.ts`. |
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
| `src/lib/session-status.ts`, `daily-ratings.ts` | Reglas que comparten servidor y pantalla. |
| `src/components/app-views.ts`, `sidebar.tsx`, `topbar.tsx`, `quick-jump.tsx`, `course-tabs.tsx` | Vistas, menú, barra superior, salto rápido y selector de curso. |
| `src/components/home.tsx`, `overdue-activities.tsx`, `onboarding-checklist.tsx`, `school-clock-pill.tsx`, `student-directory.tsx`, `plan-panel.tsx`, `history.tsx` | Pantallas que estaban dentro de `registro-app.tsx`. |
| `src/components/modal.tsx` | Base de las ventanas: encierra el foco y lo devuelve. |
| `src/components/early-warning.tsx`, `intervention-dialog.tsx` | Aviso de Inicio y ventana de citación o acuerdo. |
| `src/components/near-passing.tsx` | Aviso «A un paso de aprobar», con sus dos opciones. Lo usan Inicio, la sábana anual, la ficha y el cierre. |
| `src/components/course-handover.tsx`, `document-verifier.tsx`, `student-other-courses.tsx`, `sync-status.tsx`, `course-downloads.tsx`, `course-insights.tsx`, `lock-notice.tsx` | Interfaz de cada función nueva. |
| `src/app/features.css` | Estilos de lo nuevo. Las reglas de pantallas existentes siguen en sus archivos. |

**Pruebas:** `tests/{backup,closed-rules,concurrency,course-exports,course-handover,course-lock,document-verifier,early-warning,evidence-booklet,limits,near-passing,outbox,report-batching,schema-migrations,security-hardening,student-identity,tenant-isolation,write-locks}.test.ts`, `tests/support/*`, `tests/fixtures/schema/*.sql` (esquemas de tres versiones anteriores), `tests/flujos/*` y `playwright.flujos.config.ts` (recorridos en navegador).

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

---

## 2. Mapa actualizado

### 2.1 Cómo se dividió `service.ts`

`RegistroService` conserva `ensureOwner`, `requireCourse`, `roster`, `log`, `operation`, `within(tx)` y `forStudents(lista)`. Cada dominio es una función `(service, ownerId, …)`:

`bootstrap` · `student-report` · `ledger` · `attendance` · `attendance-register` · `attendance-import` · `course-reports` · `annual` · `activities` · `grades` · `criteria` · `courses` · `course-closing` · `timetable` · `sequences` · `plans` · `profiles` · `roster` · `followups` · `accounts` · `shared`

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
| POST | `verify-document` | Si un acta es auténtica y qué líneas cambiaron. También en `/api/supervision`. |
| GET | `/api/registro/{gradebook-workbook,closing-pdf,backup-bundle}` | Excel, PDF y respaldo. |

### 2.4 Tipos nuevos en `model.ts`

`DocumentVerification`, `CourseFamilyReports`, `CourseEvidence`, `CourseAttendance`, `HandoverCreated`, `HandoverPreview`, `CourseHandovers`, `StudentAcrossCourses`; y los campos `Course.closedRanges`, `StudentReport.profileApplies` y `archiveType: 'handover'`. En `recovery.ts`: `NearPassing`, `NearPassingStudent` y `FinalDecision`.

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
verifyDocument(db, account, content)     // authentic | altered | unknown | damaged | unverifiable
saveCapture(action, input, { target, label })   // guarda o encola en el navegador
lockedPeriod(course, { date } | { period })     // período cerrado que lo protege, o null
service.decideFinalGrade(ownerId, { courseId, studentId, stage, exact, choice })  // 409 si la nota ya es otra
raisedFrom(row)                          // nota exacta de quien fue elevado al mínimo, o null
```

### 3.2 Códigos de error que usa la interfaz

| Código | Significado |
| --- | --- |
| `REVISION_CONFLICT`, `ASSESSMENT_REVISION_CONFLICT` | Otra pestaña guardó la misma clase o actividad. |
| `STALE_PLAN` | El plan del período cambió desde que se abrió. **Nuevo.** |
| `FINAL_GRADE_CHANGED` | La nota final cambió desde que el docente la vio; debe revisarla antes de decidir. **Nuevo.** |
| `IDEMPOTENCY_CONFLICT` | El mismo `requestId` con otros datos. |
| `COURSE_LOCKED`, `PERIOD_LOCKED` | Curso archivado o período cerrado. |
| `COURSE_IN_HANDOVER`, `HANDOVER_NOT_AVAILABLE`, `COURSE_CODE_TAKEN` | Entrega de un curso. **Nuevos.** |
| `BUSY` | Dos guardados chocaron en la base; el navegador reintenta. **Nuevo.** |
| `OFFLINE`, `SESSION`, `UNAVAILABLE` | Los pone el navegador: sin red, sesión vencida, servidor caído. **Nuevos.** |

### 3.3 Reglas del negocio

- **Al cerrar se congelan las reglas** del período en ese curso. Antes, cambiar pesos o escala movía notas ya certificadas.
- **Entrega de un curso:** se mueve completo en una transacción; nada se duplica. El acta parcial es obligatoria, el código vence en 14 días, sirve una vez y solo para la cuenta con ese correo. Las observaciones privadas se quedan con quien entrega, salvo que decida compartirlas. Quien recibe sigue con las reglas heredadas hasta que elija las suyas.
- **Mismo estudiante en varios cursos:** misma matrícula y nombre compatible. Las matrículas que inventa la aplicación no cuentan como prueba.
- **Asistencia y alerta temprana:** secciones 4.3 y 4.4 de FLUJO-ACTUAL.
- **Nota final a un paso del mínimo:** el docente pidió que el programa solo avise y que la decisión sea suya. La regla completa está en la sección 4.6 de FLUJO-ACTUAL y sus pruebas, en `tests/near-passing.test.ts`. Quien siga no debe agregar un redondeo automático ni una recomendación.

### 3.4 Variables de entorno

Ninguna obligatoria nueva. Opcionales: `COURSE_ARCHIVE_SIGNING_KEY` y `COURSE_RETENTION_DAYS` (ver `.env.example`). Para pruebas: `TEST_DATABASE_URL`, `UI_BROWSER_CHANNEL`, `UI_BROWSER_PATH`, `FLUJOS_PORT`.

---

## 4. Pruebas ejecutadas

Todo se ejecutó sobre el commit indicado en la sección 1, en Linux con Node.js 22 y Chromium.

| Comprobación | Resultado |
| --- | --- |
| `npm run typecheck` | 0 errores |
| `npm run lint` | 0 errores y 4 avisos de dependencias de *hooks* que ya existían |
| `npm test` | 355 de 355, en 4 min 55 s |
| `npm test` con `TEST_DATABASE_URL` (suma concurrencia en PostgreSQL 16) | 380 de 380 |
| La suite completa con PostgreSQL 16 en lugar de la base embebida | 350 de 355. Las cinco restantes reabren una base en disco, algo que solo existe en la embebida: `workflow.test.ts` (reapertura y la exportación que depende de ella) y las tres de `schema-migrations.test.ts` |
| `npm run test:flujos` | 27 de 27 |
| `npm run test:ui` | 21 de 21 en accesibilidad y errores de consola, en los dos temas, **sin comparar capturas** (`--ignore-snapshots`): las de referencia son de Windows con Edge |
| `npm run build` | Correcto |
| `npm audit --omit=dev` | 0 vulnerabilidades |

**Migración y vuelta atrás, en PostgreSQL real**

- Con `main` se creó un registro de 3 cursos, 42 estudiantes, 1 281 marcas, 1 663 notas y un acta. Migrado tres veces a esta versión conserva las mismas filas y la misma huella del acta. Al comparar 179 informes, 143 114 valores son idénticos; los demás difieren en 0.01 por la corrección del redondeo. Esta comparación es de `0d43d63`; el commit actual solo agrega una columna y cambia la nota final del reporte a Dirección (29 523 valores idénticos entre ambos en 16 cursos al azar).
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

Otras medidas: aviso de notas a un paso del mínimo, 1 consulta mientras dura el año y unos 250 ms por curso de 40 cuando termina; alerta temprana, 14 consultas y 62 ms con 12 600 marcas; entregar un curso de 3 150 marcas, 515 ms, y recibirlo, 481 ms, en una base con 1,26 millones; cuadernillo anual de 90 estudiantes, 48 consultas y 1,4 s.

**Sin comprobar:** correo y sesión reales de Neon Auth, el despliegue en Render, Excel y una impresora reales, un teléfono físico, y la interfaz de quien recibe un curso con dos cuentas de verdad (el servidor sí tiene sus pruebas; la ventana se revisó con una respuesta simulada).

---

## 5. Pendientes, riesgos y próximos pasos

### 5.1 Decisiones del centro
1. **¿Elevar también la nota de un período?** Hoy, al cerrar P1 a P4 se avisa quién quedó a un paso, y la nota se sube con la recuperación o en la actividad. Un botón ahí necesita definir a cuál competencia se suma, porque la nota final promedia competencias.
2. **Plantilla de SIGERD.** La hoja `Carga` del libro de Excel trae enteros y nombres claros, pero no pude comprobar las columnas de la plantilla vigente. Hace falta un archivo de muestra; el orden está en `src/lib/gradebook-workbook.ts`.
3. **Clave de firma de las actas.** Sin `COURSE_ARCHIVE_SIGNING_KEY` las actas llevan solo su huella. Conviene decidirlo antes de emitir actas reales y guardar una copia de la clave.

### 5.2 Por hacer, en orden
1. **Capturas de referencia.** Las de `tests/ui/capturas` son de Windows con Edge y anteriores a estas pantallas. Regenerarlas en Windows, mirando cada diferencia (`npm run test:ui:actualizar`).
2. **Ventanas de actividades.** `src/components/activity-workspace.tsx:2019`, `:3697` y `:5360` tienen `role="dialog"` sin encerrar el foco. Usar `Popup` de `modal.tsx`.
3. **Singular y plural** («1 estudiantes») en `courses.tsx`, `courses-advanced.tsx`, `course-configuration.tsx`, `students.tsx`, `ledger.tsx`, `quick-grade-matrix.tsx`, `statistics.tsx`, `reports.tsx`, `attendance-workbook-import.tsx` y `activity-workspace.tsx`.
4. **Abrir la aplicación sin internet.** La cola guarda lo escrito mientras la página siga abierta. Para abrirla sin red hace falta un *service worker*; la cola (`src/lib/capture-queue.ts`) no cambiaría.
5. **Captura directa y cuadro del período sin conexión.** Hoy necesitan red (`src/lib/quick-grades.ts`, `src/lib/period-sheet.ts`): no llevan `requestId`.
6. **Restaurar un respaldo.** El `.zip` se descarga y se comprueba, pero no hay forma de cargarlo. `verifyBackupBundle` ya valida todas las referencias.
7. **Partir `report()`** (`src/lib/registro/student-report.ts:43`, unas 800 líneas) en asistencia, categorías y competencias. `tests/report-batching.test.ts` compara resultados.
8. **Retirar `attendance-alerts`** si no se va a usar: `src/app/api/registro/route.ts` y `service.attendanceAlerts`.

### 5.3 Riesgos conocidos
- `npm test` corre en cada despliegue de Render (`render.yaml`). Si el plan gratuito se queda corto de minutos, conviene moverlo a GitHub Actions.
- Un acta dañada en la base detiene el respaldo completo. Es a propósito: avisa en lugar de guardar un documento alterado.
- La primera migración de esta versión reconstruye llaves foráneas: 1,5 s con 1,26 millones de marcas; las siguientes, 0,3 s.
- Las fechas anteriores al 1 de octubre de 2026 se rechazan (`PERIOD_START` en `src/lib/model.ts`): en 2026–2027 no se puede registrar la asistencia de agosto y septiembre.

---

## 6. Para seguir en tu computadora

Copia todo lo que hay entre las líneas y pégalo en Claude Code, abierto en la carpeta del proyecto en tu computadora.

````markdown
Trabaja en **Registro Docente MINERD** (Next.js 16, React 19, PostgreSQL/Neon, PGlite, Playwright). La parte de servidor, datos y funciones nuevas ya está terminada en la rama `claude/wonderful-bardeen-bjw608`. A ti te toca lo que solo se comprueba bien en esta computadora con Windows. Lee primero `docs/HANDOFF-SIGUIENTE-FASE.md` y `docs/FLUJO-ACTUAL.md` de esa rama.

Trabaja sin detenerte a preguntar, salvo donde dice **DETENTE**.

**1. Prepara una copia aparte.** Necesitas Node.js 22 a 24 y Microsoft Edge.

```powershell
git fetch origin
git worktree add ../registro-pantallas -b local/pantallas-y-playwright origin/claude/wonderful-bardeen-bjw608
cd ../registro-pantallas
npm ci
```

Si la rama `local/pantallas-y-playwright` ya existe con trabajo tuyo, no la borres: entra en ella y une la de la nube con `git merge origin/claude/wonderful-bardeen-bjw608`.

**DETENTE si hay una base real configurada.** Comprueba, sin mostrar nunca el valor:

```powershell
Select-String -Path .env* -Pattern '^\s*DATABASE_URL\s*=\s*\S' -Quiet
[bool]$env:DATABASE_URL
```

Si alguno responde `True`, no ejecutes la aplicación ni las pruebas y avísame.

**2. Punto de partida.** Ejecuta y anota el resultado de `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:flujos` y `npm run test:ui`. Los cuatro primeros pasan en la nube. `test:ui` fallará en casi todas las capturas porque las de referencia son anteriores a estas pantallas.

**3. Capturas.** Mira cada diferencia. Si es un cambio intencional, regenera esa captura; si es un defecto, arréglalo antes. No las regeneres en bloque sin mirarlas.

**4. Ventanas de actividades.** En `src/components/activity-workspace.tsx` hay tres con `role="dialog"` que no encierran el foco. Pásalas a `Popup` de `src/components/modal.tsx`, como las demás, y cúbrelas en `tests/flujos/`.

**5. Singular y plural.** Todavía sale «1 estudiantes» en `courses`, `courses-advanced`, `course-configuration`, `students`, `ledger`, `quick-grade-matrix`, `statistics`, `reports`, `attendance-workbook-import` y `activity-workspace`. Crea una función pequeña y úsala en todos.

**6. Archivos reales.** Con la demo, descarga desde Informes → Reporte a Dirección el libro de Excel y ábrelo en Excel; imprime en carta el acta, la sábana y el cuadernillo. Si tengo una plantilla vigente de SIGERD, compárala con la hoja `Carga` y dime qué columnas cambian. **DETENTE** antes de cambiar su orden.

**7. Teléfono real.** Pasa lista en una clase de prueba, activa el modo avión, sigue marcando y desactívalo. Comprueba que todo llegó una sola vez.

**Reglas:** no omitas ni debilites una prueba para que pase. Usa solo datos ficticios. No cambies cálculos ni `src/lib/schema.sql` sin una prueba que lo justifique. Haz commits pequeños en español.

**Entrega:** repite las cinco verificaciones y `npm run build`, escribe `docs/HANDOFF-LOCAL.md` con lo hecho y lo pendiente, y sube la rama con `git push -u origin local/pantallas-y-playwright`. **DETENTE ahí:** no la unas a `main` ni publiques nada; dime que está lista.
````
