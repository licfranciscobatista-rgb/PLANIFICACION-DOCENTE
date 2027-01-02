# Arquitectura y Flujo Oficial — Registro Docente

> **Documento maestro de referencia del sistema.**
> Toda modificación futura (humana o asistida por IA) debe respetar las fronteras, dependencias y reglas descritas aquí para **no interrumpir ni dañar módulos que ya funcionan**.

---

## 1. Patrón Arquitectónico Elegido: Hub-and-Spoke Híbrida + Etiquetas de Fase

Basado en prácticas documentadas de **Nielsen Norman Group (NN/g)**, **Smashing Magazine**, **UXPin (Progressive Disclosure)** y **Pencil & Paper / Humbleteam**, el sistema adopta una arquitectura **Hub-and-Spoke Híbrida**:

1. **Hub central (`Inicio`):** Centro de mando diario con el horario del día, alertas de actividades vencidas (con bitácora de postergación) y accesos directos.
2. **Spokes aislados (Módulos independientes):** Cada área funcional vive en su propia pantalla con responsabilidad única y **sin duplicar rutas en el menú lateral**.
3. **Modos de Foco (Drawers / Modales):** Las tareas de creación o captura intensiva (*Nueva actividad*, *Postergar actividad*, *Salto rápido `Ctrl+K`*) se abren en superposiciones enfocadas sin perder el contexto del Hub.
4. **Salto rápido no lineal (`Ctrl+K`):** Permite saltar a cualquier módulo, curso o estudiante desde cualquier vista en menos de un segundo, evitando navegar múltiples niveles de menú.
5. **Orientación constante:** Migas de pan (`Mi registro › Sección › Vista`) y barra de contexto (selector de curso y período activo `P1–P4`) siempre visibles.

---

## 2. Mapa Completo del Sistema

La lista de vistas, sus nombres y el grupo del menú de cada una viven en `src/components/app-views.ts`.

```mermaid
flowchart TD
    AUTH["Rutas de Acceso<br/>/auth/sign-in · forgot · reset"] --> HUB["HUB CENTRAL: Inicio (home)<br/>Horario hoy · Alerta temprana · Actividades vencidas"]
    SUP["Ruta Directiva<br/>/supervision"]
    CMD["Salto rápido (Ctrl+K)<br/>Ir a cualquier módulo, curso o estudiante"] -.-> HUB

    HUB --> G1["FASE 1 · PREPARACIÓN<br/>Cursos · Estudiantes · Docente"]
    HUB --> G2["FASE 2 · PLANIFICACIÓN<br/>Actividades · Planificación por período"]
    HUB --> G3["FASE 3 · REGISTRO DIARIO Y NOTAS<br/>Asistencia · Calificaciones"]
    HUB --> G4["FASE 4 · INFORMES Y CIERRE<br/>Informes · Recuperación · Herramientas"]

    subgraph M1["Módulo 1 · Configuración Base"]
        V_COURSES["Cursos → Administrar cursos (courses)"]
        V_CCONFIG["Cursos → Configurar cursos (course-config)"]
        V_CADV["Cursos → Ajustes avanzados (course-advanced)<br/>Años · Cierres · Actas · Entrega de curso"]
        V_STUDENTS_GEN["Estudiantes → Lista general (students-general)"]
        V_STUDENTS["Lista del curso (students)"]
        V_SPROFILE["Ficha del estudiante (student-profile)"]
        V_TPROFILE["Docente → Perfil docente (teacher-profile)"]
        V_TIMETABLE["Docente → Mi jornada (timetable)"]
    end
    G1 --> V_COURSES & V_CCONFIG & V_CADV & V_STUDENTS_GEN & V_TPROFILE & V_TIMETABLE
    V_STUDENTS_GEN --> V_STUDENTS --> V_SPROFILE

    subgraph M2["Módulo 2 · Planificación (Actividades primero)"]
        V_ACT_ALL["Actividades → Mis actividades (activities:all)"]
        V_ACT_BOARD["Actividades → Tablero y entregas (activity-board)"]
        V_ACT_CRIT["Actividades → Plantillas de criterios (activities:criteria)"]
        V_PLAN_SEQ["Planificación por período → Secuencia didáctica (activities:sequence)"]
        V_PLAN_IND["Planificación por período → Indicadores de logro (activities:indicators)"]
        V_SETTINGS["Planificación por período → Configurar períodos P1-P4 (settings)"]
        V_CALENDAR["Planificación por período → Calendario (calendar)"]
        V_RESOURCES["Planificación por período → Biblioteca de recursos (resources)"]
    end
    G2 --> V_ACT_ALL & V_ACT_BOARD & V_ACT_CRIT & V_PLAN_SEQ & V_PLAN_IND & V_SETTINGS & V_CALENDAR & V_RESOURCES

    subgraph M3["Módulo 3 · Registro Diario y Calificaciones"]
        V_ATT_DAY["Asistencia → Registro diario (attendance)"]
        V_ATT_MON["Asistencia → Registro oficial mensual (attendance-summary)"]
        V_ATT_WK["Asistencia → Resumen semanal (attendance-weekly)"]
        V_CARDS["Asistencia → Participación en tarjetas (participation)"]
        V_GRADES["Calificaciones → Calificar (grades)"]
        V_QGRADES["Calificaciones → Captura rápida (quick-grades)"]
        V_LEDGER["Calificaciones → Libro de calificaciones (general)"]
        V_RECOVERY["Calificaciones → Recuperación y cierre anual (recovery)"]
    end
    G3 --> V_ATT_DAY & V_ATT_MON & V_ATT_WK & V_CARDS & V_GRADES & V_LEDGER & V_RECOVERY
    V_GRADES <--> V_QGRADES

    subgraph M4["Módulo 4 · Informes, Auditoría y Cuenta"]
        V_REPORTS["Informe por estudiante (reports)"]
        V_EXEC["Reporte a Dirección (executive-report)<br/>Descargas · Diagnóstico de reenseñanza"]
        V_STATS["Estadísticas (statistics)"]
        V_OBS["Observaciones (observations)"]
        V_FAMILY["Comunicación con familias (family-messages)"]
        V_HISTORY["Historial y respaldo (history)"]
        V_IMPORTS["Importación de datos (imports)"]
        V_PREFS["Configuración (preferences)"]
        V_ACCOUNT["Cuenta y contraseña (account)"]
        V_ACCOUNTS["Cuentas y pagos (accounts, solo administración)"]
    end
    G4 --> V_REPORTS & V_EXEC & V_STATS & V_OBS & V_FAMILY & V_HISTORY & V_IMPORTS & V_PREFS & V_ACCOUNT & V_ACCOUNTS
```

---

## 3. Fronteras y Responsabilidades por Módulo

Cada módulo tiene un dueño único en código y base de datos. **Regla estricta:** al editar un módulo, no alterar el contrato de datos ni la interfaz de otro módulo salvo migración explícita y probada.

| # | Módulo / Menú | Vista (`View`) | Componente principal | Responsabilidad exclusiva | Frontera (qué NO debe hacer) |
| --- | --- | --- | --- | --- | --- |
| 1 | **Inicio (Hub)** | `home` | `home.tsx`, `early-warning.tsx`, `overdue-activities.tsx` | Mostrar clases de hoy, estudiantes que necesitan atención con su citación o acuerdo, actividades con fecha propuesta vencida, su postergación con bitácora (`schedule_log`) y accesos directos. | No editar notas ni configuración de períodos directamente; redirige al módulo dueño. |
| 2 | **Cursos → Administrar cursos** | `courses` | `courses.tsx` | Crear, editar y archivar cursos con su nivel MINERD, asignatura, tanda y precarga de competencias (`C1–C4` o `RA1–RA4`). | No mezclar aquí la captura de asistencia ni calificaciones. |
| 2b | **Cursos → Ajustes avanzados** | `course-advanced` | `courses-advanced.tsx`, `course-lifecycle.tsx`, `course-handover.tsx`, `document-verifier.tsx` | Años escolares, reciclaje, cierre y reapertura de períodos, archivado, actas `.md` y PDF, verificación de actas y entrega de un curso a otro docente. | No reabrir ni archivar sin dejar constancia. |
| 3 | **Cursos → Configurar cursos** | `course-config` | `course-configuration.tsx` | Ajustar competencias específicas, perfil de evaluación y detalles curriculares avanzados por curso. | No borrar matrícula ni calificaciones al cambiar opciones visuales. |
| 4 | **Estudiantes** | `students-general`, `students`, `student-profile` | `student-directory.tsx`, `students.tsx`, `student-profile.tsx`, `student-other-courses.tsx` | Matrícula general y por curso, importación Excel, copia de listas entre cursos, ficha individual del estudiante y resumen de sus otras materias con el mismo docente. | No calcular ni sobrescribir fórmulas de recuperación anual. |
| 5 | **Docente** | `teacher-profile`, `timetable` | `teacher-profile.tsx`, `teacher-timetable.tsx` | Datos institucionales MINERD (Regional, Distrito, Código, Tanda) y horario semanal por bloques. | No alterar fechas de períodos ni actividades. |
| 6 | **Actividades** *(primero en Planificación)* | `activities` (`all`, `criteria`) | `activity-workspace.tsx` | Crear, editar y administrar actividades y exámenes del período; banco de plantillas de criterios. | No incluir aquí la configuración global de períodos (`P1–P4`) ni la carga de secuencia maestra. |
| 7 | **Planificación por período** | `activities` (`sequence`, `indicators`), `settings` | `activity-workspace.tsx`, `plan-panel.tsx` | Cargar/organizar secuencia didáctica, catálogo maestro de indicadores de logro y configurar períodos (`P1–P4`), pesos y perfil global. | No obligar al docente a pasar por aquí para crear una actividad rápida. |
| 8 | **Asistencia** | `attendance`, `attendance-summary`, `attendance-weekly`, `participation` | `captures.tsx`, `participation-cards.tsx`, `lock-notice.tsx` | Registro diario (presente/ausente/tardanza/excusa + participación/conducta), registro oficial mensual y resumen semanal con alerta de **80 % mínimo MINERD**. | No modificar puntajes de actividades evaluativas. |
| 9 | **Calificaciones → Calificar** | `grades`, `quick-grades` | `captures.tsx`, `quick-grade-matrix.tsx` | Captura rápida de notas: botones 1 clic (`L/P/I`, niveles de rúbrica, lista de cotejo), filtro *Solo pendientes*, *Rellenar pendientes*, navegación con teclado y pegado desde Excel (`Ctrl+V`). | No ocultar ni alterar la configuración de períodos desde esta pantalla. |
| 10 | **Calificaciones → Libro** | `general` | `ledger.tsx` | Consolidado del curso por período (`P1–P4`), columnas de competencias (`C1–C4` / `RA1–RA4`), alertas **En riesgo** (`<65` Primaria / `<70` Secundaria) y **Exportar Excel (CSV)**. | Solo lectura y exportación; la captura ocurre en *Calificar* o *Recuperación*. |
| 11 | **Calificaciones → Recuperación** | `recovery` | `recovery-panel.tsx`, `recovery.ts` | Registro de **RP1–RP4**, cálculo de **CF**, **Completivo (50/50)**, **Extraordinario (30/70)** y verificación de asistencia (`80 %`). | Nunca sobrescribir la nota original del período; siempre conservar `original` y `RP` por separado. |
| 12 | **Informes** | `reports`, `executive-report` | `reports.tsx`, `executive-report.tsx`, `course-downloads.tsx`, `course-insights.tsx` | Informes individuales, reporte ejecutivo para Dirección, descargas del curso (PDF, Excel, `.zip`) y diagnóstico de qué volver a enseñar. | Solo lectura/impresión/exportación. |
| 13 | **Herramientas y Cuenta** | `history`, `account` | `history.tsx`, `account-settings.tsx` | Auditoría de cambios (`audit_entries`), respaldo `.zip` con su comprobación y su restauración, y gestión de cuenta/contraseña (Neon Auth). | No permitir borrado silencioso de auditoría. |

---

## 4. Reglas Inviolables del Negocio y Normativa MINERD (Ordenanza 04-2023)

### 4.1 Niveles y umbrales por curso (`src/lib/minerd.ts` y `src/lib/profile-grade.ts`)
Un mismo docente puede tener cursos de distintos niveles en la misma cuenta. Cada curso aplica sus propias reglas:

| Nivel / Modalidad | Escala | Mínimo aprobatorio | Columnas oficiales | Recuperación / Cierre |
| --- | --- | --- | --- | --- |
| **Nivel Inicial** | Cualitativa (`L / P / I`) | Promoción automática | Indicadores y `C1–C4` | Seguimiento pedagógico (sin Completivo) |
| **Primaria 1.er Ciclo (1.º–3.º)** | `L / P / I` | **65** *(sin repitencia en 1.º y 2.º)* | `C1–C4` en `P1–P4` | `RP1–RP4` |
| **Primaria 2.º Ciclo (4.º–6.º)** | Numérica `0–100` (`minerd_desempeno`) | **65** *(89–100 Destacado · 77–88 Logrado · 65–76 En proceso · <65 Insuficiente)* | `C1–C4` en `P1–P4` | `RP1–RP4` |
| **Secundaria Académica y Artes** | Numérica `0–100` | **70** | `C1–C4` en `P1–P4` | `RP1–RP4`, `CF`, Completivo (`50/50`), Extraordinario (`30/70`), `80 %` asistencia |
| **Secundaria Técnico-Profesional (ETP)** | Numérica `0–100` | **70** en cada RA | `RA1–RA4` | Acciones de Recuperación por RA, `80 %` asistencia |

### 4.2 Flujo de creación de actividades y exámenes (`src/components/activity-workspace.tsx`)
1. **Todos los métodos existen, pero el formulario se enfoca en el elegido:** nunca eliminar métodos (`points`, `rubric`, `checklist`, `scale`); al seleccionar uno, ocultar los campos de los demás.
2. **Tipo de actividad siempre visible:** el selector (*Secuencia, Tarea, Examen, Puntos extra*) siempre está visible en *Nueva actividad*, tanto en perfiles por categorías como por competencias.
3. **Exámenes (`category === 'exam'`):**
   - Siempre se califican por **Calificación directa (`points`)**, ocultando rúbricas, listas de cotejo y escalas.
   - Se guardan con instrumento `Prueba escrita (calificación directa)` y quedan listos para calificar al crearlos, igual que las actividades de puntaje directo (`src/lib/evaluation-readiness.ts`).
   - Cuando el curso evalúa por competencias (`specific_competencies` o `by_competency`), el motor (`profile-grade.ts`) convierte automáticamente la calificación directa (`0–100 %`) al avance de la competencia seleccionada del período.
4. **Indicadores de logro en 1 clic:** el catálogo maestro vive en *Planificación por período → Indicadores de logro* y aparece en *Nueva actividad* como botones opcionales de 1 clic.
5. **Secuencia didáctica explícita:** toggle *¿Pertenece a la secuencia didáctica?* (`Sí` exige el número de actividad de la secuencia; `No` la deja libre).
6. **Fechas propuestas y bitácora:** toda actividad tiene una fecha propuesta orientativa; si vence sin calificar, dispara alerta en *Inicio* con opción de postergar y registrar entrada en `activities.schedule_log`.

---

### 4.3 Asistencia, una sola regla en toda la aplicación
- Porcentaje = (presentes + tardanzas − una por cada tres tardanzas) ÷ días o clases trabajadas. Una excusa no cuenta como asistencia y, desde un retiro, las clases dejan de contar.
- El registro oficial cuenta **por día**: si asistió a un bloque y faltó a otro, la marca del día es T. El informe de un período cuenta **por clase**. Las dos vistas usan la misma fórmula.
- Con clases sin marcar el porcentaje queda pendiente; nunca se supone.

### 4.4 Alerta temprana (`src/lib/early-warning.ts`)
| Señal | Aparece cuando | Nivel |
| --- | --- | --- |
| Asistencia | El acumulado baja de 80 % (con diez días marcados o más) | Prioritario |
| Asistencia | El último mes con clases baja de 80 %, o de 85 % y viene bajando | Seguimiento (prioritario si el acumulado también está bajo 85 %) |
| Evaluaciones | Dos seguidas bajo el mínimo del curso, la última en el período activo | Seguimiento; con tres, prioritario |
| Seguimiento | Una citación, un acuerdo o un plan de refuerzo lleva más de 14 días abierto | Seguimiento |

Dos señales a la vez piden prioridad. Con una citación o un acuerdo de menos de 14 días, el estudiante pasa detrás de los que nadie atiende.

### 4.5 Períodos cerrados
- Al cerrar, el curso conserva el plan, la captura directa y la escala de ese día (`course_closed_rules`): cambiar los pesos de la cuenta no mueve notas certificadas.
- La base rechaza cualquier escritura sobre un curso archivado o un período cerrado (disparador `course_guard` en las 20 tablas académicas). La pantalla avisa antes con la misma regla (`src/lib/course-lock.ts`) y deja los controles inactivos.
- Reabrir exige un motivo y conserva el acta anterior.

### 4.6 Nota final a un paso del mínimo: decide el docente (`src/lib/recovery.ts`)
- **El programa nunca aprueba redondeando.** Se compara la nota exacta con el mínimo del nivel, y ningún documento muestra 70 para un 69.96.
- Cuando a la nota final le faltan **dos puntos o menos** (de 68 a 69.99 con mínimo 70; de 63 a 64.99 en Primaria) aparece «A un paso de aprobar», con la nota de cada período y la asistencia. Ofrece dos opciones del mismo peso, **Elevar** al mínimo o **Dejar** la nota como está, y no recomienda ninguna.
- Se pregunta en cada momento en que se cierra la nota del año: promedio (CF), Completivo y Extraordinario. No se pregunta si falta calificar un período, si la asistencia no llega al mínimo, si el estudiante se retiró o si el nivel es cualitativo.
- La decisión vale para la nota exacta con la que se tomó. Si la nota cambia después, deja de aplicarse y se pregunta otra vez.
- Sale en Inicio cuando P4 ya terminó o se cerró; en la sábana anual y en la revisión del cierre anual, siempre; y en la ficha, solo en la vista del docente. La familia no lo ve.
- Una nota elevada se muestra con su exacta en la sábana, el acta, los PDF, el Excel y el reporte a Dirección. Haber dejado una nota como está no se comenta en ningún documento.
- Al cerrar P1, P2, P3 o P4, la revisión avisa quién terminó ese período a un paso del mínimo. Ahí basta con el aviso, por decisión del docente: la nota se corrige en el período, con la recuperación o en la actividad.

### 4.7 Una sola nota por período (`src/lib/profile-grade.ts`)
La ficha, el libro, la sábana, las actas, el Excel y los reportes toman la nota del mismo lugar. Si un curso tiene varias formas de captura en un período, manda la primera de esta lista que exista:

1. Las cuatro partes de 25 puntos de la captura directa.
2. El cuadro directo sobre 100.
3. Las competencias del perfil del curso.
4. Las categorías del plan.

- Mientras esa fuente no esté completa, el período aparece «En curso», sin número. Nunca se rellena con otra.
- `gradeSource` decide y `ledgerGrade` la lee; `tests/period-grade-agreement.test.ts` compara todas las salidas.
- **Nota final del año (CF):** cada competencia promedia sus períodos y la CF promedia las competencias. Si algún período se calificó con las cuatro partes o con el cuadro directo, que no las separan, la CF promedia los períodos: ninguno queda fuera.
- La recuperación no borra la nota: los documentos muestran la recuperada y dicen cuál era la de antes. En los niveles sin nota numérica, la recuperación solo admite `L`, `P` o `I`.
- Dos períodos con fechas cruzadas se pueden guardar, con un aviso: las clases de esos días contarían en los dos (`src/lib/period-dates.ts`).

### 4.8 Lo que vuelve de un archivo
Reglas completas en [HANDOFF-RESTAURACION-Y-REIMPORTACION.md](HANDOFF-RESTAURACION-Y-REIMPORTACION.md).

- **Respaldo `.zip`:** entra completo o no entra, y solo en un año escolar sin cursos. Un acta que no se pueda demostrar que emitió el sistema vuelve como «sin certificar».
- **Libro de Excel:** solo entra lo que el docente editó. Si esa nota también cambió en el registro, se avisa y se queda la del registro.

---

## 5. Organización del código

| Capa | Dónde | Qué contiene |
| --- | --- | --- |
| Rutas | `src/app/api/registro/route.ts` y subrutas, `src/app/api/supervision` | Solo traducen la solicitud. El dueño sale de la sesión y del año escolar (`src/lib/request-context.ts`), nunca de un dato del navegador. Errores y descargas: `src/lib/api-response.ts`. |
| Servicio | `src/lib/service.ts` | Lo que comparten los dominios: dueño, matrícula, bitácora, guardado idempotente (`operation`) y transacciones (`within`). Cada método público delega en su dominio. |
| Dominios | `src/lib/registro/*.ts` | Una función por operación, con el servicio como primer argumento. Un archivo por dominio: asistencia, su importación, registro oficial, actividades, notas, criterios, cursos, cierre, horario, secuencias, planes, perfiles, matrícula, seguimiento, informes, cierre anual y cuentas. |
| Informe de un estudiante | `registro/student-report.ts` y `registro/period-*.ts` | `period-evidence` lee lo registrado; `period-categories` y `period-competencies` calculan sin tocar la base; `student-report` arma el resultado. |
| Módulos propios | `src/lib/*.ts` | Piezas con reglas propias: `course-handover`, `early-warning`, `interventions`, `course-documents`, `document-verifier`, `quick-grades`, `period-sheet`, `recovery`, `backup`. |
| Lecturas masivas | `src/lib/batch-reader.ts` | Reúne en una consulta lo que un informe pide por cada estudiante. Las consultas que se agrupan se declaran con `perStudent`. |
| Documentos | `src/lib/pdf-kit.ts`, `*-pdf.ts`, `evidence-booklet.ts`, `gradebook-workbook.ts`, `workbook-*.ts` | Todos los PDF comparten texto y dibujo; todo Excel o `.zip` que llega se abre con límites de tamaño. |
| Navegador | `src/lib/client.ts`, `outbox.ts`, `capture-queue.ts`, `offline-copy.ts`, `public/sw.js` | Consultas con cancelación y actualización silenciosa, cola de guardado sin conexión y copia para abrir la página sin internet. |
| Pantallas | `src/components/*.tsx` | `registro-app.tsx` decide qué pantalla se ve; menú, barra superior y salto rápido son módulos aparte. Las ventanas usan `modal.tsx`, que encierra y devuelve el foco. Si una pantalla falla o no llega a cargar, `screen-boundary.tsx` la contiene y el resto sigue funcionando. |
| Esquema | `src/lib/schema.sql` | Tablas, disparadores y migraciones. Se aplica completo en cada despliegue y debe poder repetirse. |

### 5.1 Al agregar algo
- **Una acción `POST`**: su entrada en `tests/support/api-matrix.ts`; sin ella la suite falla. Las acciones `GET` se prueban solas.
- **Una tabla con `owner_id`**: su sección en `src/lib/backup.ts`; con eso también se restaura. Si además cuelga de un curso, su lugar en `MOVED_TABLES`, `MOVED_BY_PARENT` o `KEPT_TABLES` de `src/lib/course-handover.ts`, y en la lista de `course_guard`.
- **Una consulta por estudiante**: declararla con `perStudent` para que los informes de curso la agrupen.
- **Una variable en `render.yaml`**: su lugar en `tests/support/entorno.ts`. Render ejecuta las pruebas con las variables de producción a la vista; ese archivo las quita antes de empezar, y `tests/entorno.test.ts` avisa si falta una.
- **Una vista**: en `src/components/app-views.ts` y en el menú (`sidebar.tsx`).

### 5.2 Guardado
- Cada guardado lleva un `requestId`. Repetirlo devuelve el mismo comprobante; usarlo con otros datos da `IDEMPOTENCY_CONFLICT`.
- Asistencia, valoración, notas de una actividad, horario y plan comparan la versión que el docente tenía a la vista. Si cambió, responden 409 en lugar de borrar el otro cambio.
- La captura directa y el cuadro del período envían solo las notas que cambiaron, cada una con el valor que el docente vio (`src/lib/score-cells.ts`). Dos sesiones chocan solo si cambian la misma nota.

### 5.3 Sin internet
- **Guardar:** asistencia, valoración, notas de actividades, captura directa y cuadro del período quedan en el navegador con su `requestId` y se envían solos al volver la conexión. Si otro equipo cambió lo mismo, el docente compara y elige.
- **Abrir:** `public/sw.js` guarda la página de la cuenta y los archivos que usa. Siempre pide primero la del servidor; entrega la copia si no hay red, si el servidor falla o si tarda más de cinco segundos.
- **Ver:** lo último consultado de Inicio, asistencia, notas, captura directa, cuadro y horario se conserva en este equipo (`offline-copy.ts`), con lo que se acaba de guardar ya incluido. Si el servidor no responde en cuatro segundos (el plan gratuito de Render tarda cerca de un minuto en despertar), se muestra y se puede trabajar; al llegar la respuesta, la pantalla se pone al día sola. Siempre dice de cuándo es. Informes, estadísticas y descargas necesitan conexión.
- **Privacidad:** la copia es de una sola cuenta, dura siete días y se borra al cerrar sesión o cuando la sesión vence. Configuración dice si el equipo está listo.
- **Una consulta nueva que haga falta en el aula** se añade a `TO_TEACH`, en `client.ts`.

---

## 6. Infraestructura y Persistencia (`render.yaml`)

- **Hosting web:** Render (`registro-docente-ie76.onrender.com`), con `buildCommand` (`typecheck` + `test` + `build`) y `startCommand` (`db:migrate && start`).
- **Base de datos persistente:** Neon PostgreSQL (`DATABASE_URL` y `MIGRATION_DATABASE_URL`), completamente separada del ciclo de deploys de Render. Las migraciones en `src/lib/schema.sql` deben ser **siempre idempotentes** (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`) para preservar datos reales entre deploys. Se prueban aplicándolas varias veces sobre bases de versiones anteriores (`tests/schema-migrations.test.ts`).
- **Variables opcionales:** `COURSE_ARCHIVE_SIGNING_KEY` firma las actas con HMAC. Una vez puesta no se cambia ni se borra: sin esa misma clave, las actas que firmó no se pueden verificar, abrir ni incluir en el respaldo. También es lo único que certifica un acta restaurada si se pierde la base. `COURSE_RETENTION_DAYS` permite eliminar cursos con datos pasado ese plazo; sin ella no se pueden eliminar.
