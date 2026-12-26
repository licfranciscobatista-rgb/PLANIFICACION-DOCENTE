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

## 2. Mapa Completo del Sistema (22 Vistas + 3 Rutas Externas)

```mermaid
flowchart TD
    AUTH["Rutas de Acceso<br/>/auth/sign-in · forgot · reset"] --> HUB["HUB CENTRAL: Inicio (home)<br/>Horario hoy · Alertas vencidas · Postergar"]
    SUP["Ruta Directiva<br/>/supervision"]
    CMD["Salto rápido (Ctrl+K)<br/>Ir a cualquier módulo, curso o estudiante"] -.-> HUB

    HUB --> G1["FASE 1 · PREPARACIÓN<br/>Cursos · Estudiantes · Docente"]
    HUB --> G2["FASE 2 · PLANIFICACIÓN<br/>Actividades · Planificación por período"]
    HUB --> G3["FASE 3 · REGISTRO DIARIO Y NOTAS<br/>Asistencia · Calificaciones"]
    HUB --> G4["FASE 4 · INFORMES Y CIERRE<br/>Informes · Recuperación · Herramientas"]

    subgraph M1["Módulo 1 · Configuración Base"]
        V_COURSES["Cursos → Administrar cursos (courses)"]
        V_CCONFIG["Cursos → Configurar cursos (course-config)"]
        V_STUDENTS_GEN["Estudiantes → Lista general (students-general)"]
        V_STUDENTS["Lista del curso (students)"]
        V_SPROFILE["Ficha del estudiante (student-profile)"]
        V_TPROFILE["Docente → Perfil docente (teacher-profile)"]
        V_TIMETABLE["Docente → Mi jornada (timetable)"]
    end
    G1 --> V_COURSES & V_CCONFIG & V_STUDENTS_GEN & V_TPROFILE & V_TIMETABLE
    V_STUDENTS_GEN --> V_STUDENTS --> V_SPROFILE

    subgraph M2["Módulo 2 · Planificación (Actividades primero)"]
        V_ACT_ALL["Actividades → Mis actividades (activities:all)"]
        V_ACT_CRIT["Actividades → Plantillas de criterios (activities:criteria)"]
        V_PLAN_SEQ["Planificación por período → Secuencia didáctica (activities:sequence)"]
        V_PLAN_IND["Planificación por período → Indicadores de logro (activities:indicators)"]
        V_SETTINGS["Planificación por período → Configurar períodos P1-P4 (settings)"]
    end
    G2 --> V_ACT_ALL & V_ACT_CRIT & V_PLAN_SEQ & V_PLAN_IND & V_SETTINGS

    subgraph M3["Módulo 3 · Registro Diario y Calificaciones"]
        V_ATT_DAY["Asistencia → Registro diario (attendance)"]
        V_ATT_MON["Asistencia → Registro oficial mensual (attendance-summary)"]
        V_ATT_WK["Asistencia → Resumen semanal (attendance-weekly)"]
        V_GRADES["Calificaciones → Calificar (grades)"]
        V_QGRADES["Calificaciones → Captura rápida (quick-grades)"]
        V_LEDGER["Calificaciones → Libro de calificaciones (general)"]
        V_RECOVERY["Calificaciones → Recuperación y cierre anual (recovery)"]
    end
    G3 --> V_ATT_DAY & V_ATT_MON & V_ATT_WK & V_GRADES & V_LEDGER & V_RECOVERY
    V_GRADES <--> V_QGRADES

    subgraph M4["Módulo 4 · Informes, Auditoría y Cuenta"]
        V_REPORTS["Informe por estudiante (reports)"]
        V_EXEC["Reporte a Dirección (executive-report)"]
        V_HISTORY["Historial y respaldo (history)"]
        V_ACCOUNT["Cuenta y contraseña (account)"]
    end
    G4 --> V_REPORTS & V_EXEC & V_HISTORY & V_ACCOUNT
```

---

## 3. Fronteras y Responsabilidades por Módulo

Cada módulo tiene un dueño único en código y base de datos. **Regla estricta:** al editar un módulo, no alterar el contrato de datos ni la interfaz de otro módulo salvo migración explícita y probada.

| # | Módulo / Menú | Vista (`View`) | Componente principal | Responsabilidad exclusiva | Frontera (qué NO debe hacer) |
| --- | --- | --- | --- | --- | --- |
| 1 | **Inicio (Hub)** | `home` | `registro-app.tsx` | Mostrar clases de hoy, alertas de actividades con fecha propuesta vencida, flujo de postergación con bitácora (`schedule_log`) y accesos directos. | No editar notas ni configuración de períodos directamente; redirige al módulo dueño. |
| 2 | **Cursos → Administrar cursos** | `courses` | `courses.tsx` | Crear, editar y archivar cursos con su nivel MINERD, asignatura, tanda y precarga de competencias (`C1–C4` o `RA1–RA4`). | No mezclar aquí la captura de asistencia ni calificaciones. |
| 3 | **Cursos → Configurar cursos** | `course-config` | `course-configuration.tsx` | Ajustar competencias específicas, perfil de evaluación y detalles curriculares avanzados por curso. | No borrar matrícula ni calificaciones al cambiar opciones visuales. |
| 4 | **Estudiantes** | `students-general`, `students`, `student-profile` | `students.tsx`, `student-profile.tsx` | Matrícula general y por curso, importación Excel, copia de listas entre cursos y ficha individual del estudiante. | No calcular ni sobrescribir fórmulas de recuperación anual. |
| 5 | **Docente** | `teacher-profile`, `timetable` | `teacher-profile.tsx`, `teacher-timetable.tsx` | Datos institucionales MINERD (Regional, Distrito, Código, Tanda) y horario semanal por bloques. | No alterar fechas de períodos ni actividades. |
| 6 | **Actividades** *(primero en Planificación)* | `activities` (`all`, `criteria`) | `activity-workspace.tsx` | Crear, editar y administrar actividades y exámenes del período; banco de plantillas de criterios. | No incluir aquí la configuración global de períodos (`P1–P4`) ni la carga de secuencia maestra. |
| 7 | **Planificación por período** | `activities` (`sequence`, `indicators`), `settings` | `activity-workspace.tsx`, `registro-app.tsx` | Cargar/organizar secuencia didáctica, catálogo maestro de indicadores de logro y configurar períodos (`P1–P4`), pesos y perfil global. | No obligar al docente a pasar por aquí para crear una actividad rápida. |
| 8 | **Asistencia** | `attendance`, `attendance-summary`, `attendance-weekly` | `captures.tsx` | Registro diario (presente/ausente/tardanza/excusa + participación/conducta), registro oficial mensual y resumen semanal con alerta de **80 % mínimo MINERD**. | No modificar puntajes de actividades evaluativas. |
| 9 | **Calificaciones → Calificar** | `grades`, `quick-grades` | `captures.tsx`, `quick-grade-matrix.tsx` | Captura rápida de notas: botones 1 clic (`L/P/I`, niveles de rúbrica, lista de cotejo), filtro *Solo pendientes*, *Rellenar pendientes*, navegación con teclado y pegado desde Excel (`Ctrl+V`). | No ocultar ni alterar la configuración de períodos desde esta pantalla. |
| 10 | **Calificaciones → Libro** | `general` | `ledger.tsx` | Consolidado del curso por período (`P1–P4`), columnas de competencias (`C1–C4` / `RA1–RA4`), alertas **En riesgo** (`<65` Primaria / `<70` Secundaria) y **Exportar Excel (CSV)**. | Solo lectura y exportación; la captura ocurre en *Calificar* o *Recuperación*. |
| 11 | **Calificaciones → Recuperación** | `recovery` | `recovery-panel.tsx`, `recovery.ts` | Registro de **RP1–RP4**, cálculo de **CF**, **Completivo (50/50)**, **Extraordinario (30/70)** y verificación de asistencia (`80 %`). | Nunca sobrescribir la nota original del período; siempre conservar `original` y `RP` por separado. |
| 12 | **Informes** | `reports`, `executive-report` | `reports.tsx`, `executive-report.tsx` | Informes individuales por estudiante y reporte ejecutivo para Dirección. | Solo lectura/impresión/exportación. |
| 13 | **Herramientas y Cuenta** | `history`, `account` | `registro-app.tsx`, `account-settings.tsx` | Auditoría de cambios (`audit_log`), respaldos y gestión de cuenta/contraseña (Neon Auth). | No permitir borrado silencioso de auditoría. |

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
1. **Elegir antes de configurar:** al crear una actividad, primero se pregunta la categoría y cómo se evaluará. Se muestran los métodos habilitados por las reglas de los cursos seleccionados; luego aparecen los campos del método elegido. La categoría y el método quedan resumidos y se pueden cambiar antes de guardar.
2. **Métodos y categoría:** conservar `points`, `rubric`, `checklist` y `scale` cuando el perfil del curso los habilite. El tipo de actividad se elige antes del formulario de detalle; cambiar la categoría no crea ni elimina el vínculo opcional con la secuencia didáctica.
3. **Exámenes (`category === 'exam'`):**
   - Siempre se califican por **Calificación directa (`points`)**, ocultando rúbricas, listas de cotejo y escalas.
   - Se guardan con instrumento `Prueba escrita (calificación directa)`.
   - La regla se valida tanto al crear como al compartir o reconfigurar la actividad desde el servidor.
   - Cuando el curso evalúa por competencias (`specific_competencies` o `by_competency`), el motor (`profile-grade.ts`) convierte automáticamente la calificación directa (`0–100 %`) al avance de la competencia seleccionada del período.
4. **Rúbricas completas antes de guardar:** cada nivel requiere un descriptor; el formulario bloquea el guardado y explica qué completar, igual que la validación del servidor.
5. **Indicadores de logro en 1 clic:** el catálogo maestro vive en *Planificación por período → Indicadores de logro* y aparece en *Nueva actividad* como botones opcionales de 1 clic.
6. **Secuencia didáctica explícita:** toggle *¿Pertenece a la secuencia didáctica?* (`Sí` exige el número de actividad de la secuencia; `No` la deja libre).
7. **Fechas propuestas y bitácora:** toda actividad tiene una fecha propuesta orientativa; si vence sin calificar, dispara alerta en *Inicio* con opción de postergar y registrar entrada en `activities.schedule_log`.

---

## 5. Infraestructura y Persistencia (`render.yaml`)

- **Hosting web:** Render (`registro-docente-ie76.onrender.com`), con `buildCommand` (`typecheck` + `test` + `build`) y `startCommand` (`db:migrate && start`).
- **Base de datos persistente:** Neon PostgreSQL (`DATABASE_URL` y `MIGRATION_DATABASE_URL`), completamente separada del ciclo de deploys de Render. Las migraciones en `src/lib/schema.sql` deben ser **siempre idempotentes** (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`) para preservar datos reales entre deploys.
