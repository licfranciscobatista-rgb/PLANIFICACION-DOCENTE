# Bitácora de prueba: secciones MINERD e independiente

**Fecha:** 17 de diciembre de 2026  
**Entorno:** una cuenta docente ficticia, dos secciones y dos estudiantes de prueba por sección.  
**Prueba reproducible:** [course-mode-comparison.test.ts](../tests/course-mode-comparison.test.ts)

La prueba corre en una base temporal dentro de `.local`, que se elimina al terminar. No se modificó el curso de demostración abierto en el navegador ni una base real. El perfil libre se eligió para probar separación de reglas; no representa una regla oficial de INFOTEP.

## Datos de la sección MINERD

| Campo | Dato de prueba |
| --- | --- |
| Código del curso | `5A-P` |
| Año escolar | `2026-2027` |
| Nivel / grado / sección | Primaria, 2.º ciclo / 5.º / A |
| Asignatura | Matemática |
| Tanda | Jornada Escolar Extendida |
| Vigencia del curso | 1 oct. 2026 – 30 jun. 2027 |
| Horario del curso | Lunes, bloque 1 |
| Matrícula | MIN-001 y MIN-002; ambos activos |

También llené datos institucionales ficticios del docente para que el acta de la prueba no quedara vacía: Centro Educativo de prueba, Regional DEMO, Distrito DEMO-01 y código DEMO-5A. El acta generada los incluyó.

## Datos de la sección independiente

| Campo | Dato de prueba |
| --- | --- |
| Código del curso | `WEB-S1` |
| Nombre / grupo | Diseño web · Grupo sabatino S1 |
| Año del espacio docente | `2026-2027` |
| Nivel y grado MINERD | Sin nivel; grado vacío |
| Sección propia | `S1` |
| Asignatura | Diseño web |
| Tanda MINERD | Ninguna (`null`) |
| Vigencia del curso | 21 nov. 2026 – 16 ene. 2027 |
| Horario del curso | Sábado, bloque 2 |
| Matrícula | IND-001 e IND-002; ambos activos |

Esta vez la sección independiente **sí tuvo identidad y horario propios**. La diferencia es importante: el servicio aceptó `section: S1`, fechas y sábado/bloque 2, pero esos datos se cargaron por API. El formulario docente aún no permite iniciar una sección independiente.

## Asistencia registrada

| Sección | Clase impartida | Estudiante 1 | Estudiante 2 |
| --- | --- | --- | --- |
| MINERD · 5A-P | Lunes 16 nov. 2026 · bloque 1 · Números naturales | Presente | Tardanza |
| Independiente · WEB-S1 | Sábado 16 ene. 2027 · bloque 2 · Maquetación web | Presente | Tardanza |

Se releyeron las marcas guardadas en ambas listas y los informes siguieron separados por curso.

## Evaluación MINERD

Se usó el perfil de Primaria 2.º ciclo: competencias específicas C1–C4, escala MINERD de desempeño y mínimo 65. Las dos evidencias se asignaron explícitamente a C1 y C2.

| Estudiante | C1 / 100 | C2 / 100 | Promedio de competencias evaluadas | Resultado |
| --- | ---: | ---: | ---: | --- |
| MINERD 1 | 90 | 80 | 85 | Logrado · aprueba |
| MINERD 2 | 60 | 64 | 62 | Insuficiente · no aprueba |

Se revisó y emitió el acta de P2 con cierre libre. El período quedó bloqueado y un nuevo intento de guardar notas se rechazó con `PERIOD_LOCKED`.

## Evaluación independiente

Se eligió un perfil personalizado de puntaje directo, suma de puntos y escala numérica sobre 100, con mínimo configurable de 70. No se asignaron competencias MINERD.

| Estudiante | Práctica 1 / 20 | Práctica 2 / 20 | Suma normalizada | Resultado |
| --- | ---: | ---: | ---: | --- |
| Independiente 1 | 18 | 16 | 34/40 = 85 | 85 · aprueba |
| Independiente 2 | 12 | 10 | 22/40 = 55 | 55 · no aprueba |

Al finalizar, el curso se archivó en modo solo lectura. No se emitió un acta MINERD. Un nuevo intento de guardar notas se rechazó con `COURSE_LOCKED`.

## Bitácora auditada

El test consultó `service.audit()` y relacionó los eventos con los identificadores de cada sección:

- **Ambas:** `course.created`, `attendance.saved`, dos `activity.created` y dos `grades.saved` por curso.
- **MINERD:** `course.closing_archive.created`, asociado al curso, a P2 y al acta.
- **Independiente:** `course.archived`, asociado a `WEB-S1`.

El test verificó los datos de sección guardados dentro de cada evento de creación. También comprobó que el informe MINERD solo contiene sus dos evidencias y el informe independiente solo contiene sus dos prácticas.

## Lo que falta en la interfaz

- “Crear curso” pide nivel y modalidad MINERD; no hay selector para definir una sección independiente. La ficha de curso también exige nivel antes de guardar.
- Aunque el servicio puede guardar perfil de evaluación propio, sección `S1` y horario independiente, el docente no puede configurar esas opciones desde la pantalla.
- Los planes de evaluación y períodos P1–P4 se guardan por docente, no por sección. En la prueba ambas quedaron dentro de P2; sus reuniones y fechas de curso sí fueron distintas, pero sus límites de período y planes siguieron compartidos.
- El acta disponible es “Documento interno de apoyo al Registro de Grado”, exclusiva de la lógica MINERD. El curso independiente solo pudo archivarse; falta un cierre/certificado propio y una fecha final que no dependa del año escolar MINERD.

## Criterio de diseño acordado para el independiente

- No será otra plataforma ni requerirá duplicar herramientas o pantallas: reutiliza Cursos, Estudiantes, Actividades, Asistencia, Calificaciones e Informes. La diferencia es que el sistema distingue claramente el registro MINERD del registro independiente y mantiene sus datos, opciones y resultados en el contexto correcto.
- No se agregarán reportes de conducta para el flujo independiente. Se conservan las herramientas existentes solo donde aportan al trabajo del docente.
- Usará el mismo flujo docente para crear actividades y los instrumentos que ya existen: puntaje directo, rúbrica, lista de cotejo y escala de valoración.
- El creador actual fuerza los exámenes a puntaje directo. Como el independiente debe configurar sus reglas, no asumiré que esa restricción también se le aplica; queda por definir al implementar el modo.
- Cada curso independiente podrá escoger sus métodos, categorías y forma de calcular el resultado; no se limitará al perfil de puntos que usamos en la prueba.
- Podrá crear y editar sus propios criterios, rúbricas, descriptores y escalas. Las plantillas existentes serán opcionales para empezar más rápido, no requisitos ni reglas que se impongan al curso.
- Su evaluación, categorías, fechas y períodos se configurarán en el ámbito del curso, sin cambiar las reglas del MINERD ni las de otros cursos del docente.
- Mantendrá su propia fórmula, escala, nota mínima y cierre. Compartir las herramientas de evaluación no implica compartir los cálculos ni el acta MINERD.

### Separación obligatoria de registros

La revisión del código encontró que las marcas y notas se guardan con `courseId` y los informes de un curso consultan ese curso, pero esto todavía no garantiza que la interfaz mantenga separados los dos sistemas:

- `Course` no tiene un tipo explícito MINERD/independiente; hoy se infiere mirando si hay nivel educativo. Esa inferencia no basta para controlar todos los flujos.
- El Libro de calificaciones general pide el libro docente sin `courseId`, y el servicio agrega cursos activos del propietario. Por tanto, un curso independiente puede aparecer junto a uno MINERD en ese libro y sus exportaciones.
- La planificación de períodos se guarda por docente (`owner_id` + `period`), de modo que ambos tipos comparten actualmente P1–P4 y su plan.
- El inicio y algunos selectores usan la lista completa de cursos. Los informes abiertos por curso sí pasan un `courseId`, pero el selector de curso puede cambiar entre todos los cursos.

**Regla de implementación:** incorporar una clasificación explícita del registro del curso (MINERD o independiente) y hacer que el docente opere dentro de un contexto visible. Las pantallas y herramientas pueden ser las mismas, pero sus selectores, listas, libros, períodos, resúmenes y exportaciones deben respetar el contexto; un resultado independiente no debe entrar al libro ni a los reportes MINERD. Los informes y cierres oficiales MINERD siguen siendo exclusivos de MINERD. Cada registro de asistencia y cada nota continúan ligados al curso concreto.

La prueba de aceptación debe abrir ambas clases de curso con la misma cuenta y comprobar que cada libro, asistencia, resumen e informe muestra solo su propio tipo. También debe comprobar que cambiar el perfil independiente no modifica plan, notas o reportes MINERD. La prueba comparativa actual validó los informes por curso, pero no validó el Libro general ni la separación de períodos; no debe tomarse como prueba completa de aislamiento.

### Hallazgos adicionales del recorrido de interfaz y servicio

**Separación de datos que ya existe:** la asistencia, sesiones, matrícula y actividades tienen `course_id`; las notas se vinculan a la actividad y al curso/estudiante. Las pantallas de asistencia e informe por curso piden un curso concreto. En la prueba comparativa anterior las marcas y los informes de las dos secciones se leyeron de vuelta sin cruzarse. Esto protege el dato a nivel de curso, pero no define si ese curso es MINERD o independiente.

**Puntos que hoy muestran o permiten cruzar ambos tipos:**

- El tablero de inicio suma estudiantes y actividades de todos los cursos y presenta tarjetas de captura de toda la cuenta.
- El Libro de calificaciones, las Estadísticas y el Reporte final a Dirección admiten o calculan una vista de todos los cursos. En Estadísticas y en el Reporte final a Dirección el agregado es intencional; al mezclar tipos deja de ser un reporte coherente del registro MINERD.
- El Tablero de actividades, Calendario, directorio general y varios selectores de curso (mensajes, observaciones, participación, importación y exportación) reciben la lista completa. La barra de pestañas de las pantallas de curso también alterna entre todos los cursos sin mostrar el tipo.
- El creador avanzado permite marcar varios cursos para una actividad común. La API guarda copias separadas con el mismo `shared_id`, pero no valida que los destinos sean todos MINERD o todos independientes. Una sola acción puede, por tanto, crear una actividad en ambos contextos.
- Las pantallas de asistencia son por curso, pero el acceso genérico de navegación conserva el curso seleccionado o cae al primer curso. Conviene que el contexto y tipo estén visibles antes de capturar, para no depender de recordar qué código de curso está activo.

**Configuración compartida:** `evaluation_plans` y `period_score_plans` se identifican por docente y período, y actividades apuntan a ese plan del docente. La configuración de evaluación específica del curso sí existe en `evaluation_profile`, pero no sustituye la configuración general de períodos/categorías. Por esto, un selector visual por sí solo resolvería la confusión de pantallas, pero no la independencia de las reglas de período.

**Salidas oficiales que requieren control por tipo:** el resumen mensual de asistencia imprime el encabezado “Registro de asistencia y puntualidad” y ofrece PDF para cualquier curso; el Reporte ejecutivo a Dirección muestra descarga “PDF oficial” y permite elegir cualquier curso. Sus endpoints requieren `courseId`, pero validan que el curso exista, no que sea MINERD. En el flujo independiente estos documentos oficiales no deben aparecer como tales. Puede reutilizarse el componente para el mismo curso si se presenta como informe interno y se ocultan las salidas MINERD.

**Perfil de evaluación heredado:** un curso sin `evaluation_profile` propio y sin nivel educativo cae al perfil general de la cuenta. Como ese perfil se configura por año escolar y puede ser el MINERD, la creación de un curso independiente debe asignarle un perfil propio o un valor inicial independiente; dejarlo vacío no significa que quede desacoplado.

**Creación y edición actuales:** el formulario de creación siempre solicita nivel/modalidad MINERD y asigna el perfil predeterminado de ese nivel. La ficha de configuración MINERD también exige nivel y grado. Aunque existe el campo de perfil por curso, la pantalla Plan de evaluación edita el perfil general de la cuenta; no hay una pantalla docente para escoger un perfil propio de un curso independiente. Por eso el flujo independiente verificado fue por servicio/API y no se puede repetir todavía desde la web.

**Trazabilidad y biblioteca:** la bitácora de auditoría y el respaldo se consultan/exportan para toda la cuenta. El detalle de cada cambio conserva los datos del curso, pero la lista no tiene tipo ni filtro visible. El catálogo reutilizable de criterios también es de toda la cuenta; cada actividad conserva una copia de sus criterios, así que cambiar el catálogo no equivale a mezclar notas. Se puede mantener ese catálogo compartido si se desea reutilizar plantillas, siempre que las actividades y registros sigan etiquetados y separados.

**Cierres que ya están acotados:** el período cerrado y el archivo de cierre están ligados al curso. La prueba comprobó el cierre MINERD con acta y el archivo independiente genérico por separado. Esta parte es una base reutilizable; no hace falta inventar un cierre único que fuerce ambos modelos.

**Alcance mínimo coherente con no complicar la app:** tipo explícito en el curso; una selección visible de contexto; la misma interfaz y componentes filtrados por ese contexto; ningún agregado ni exportación que combine MINERD con independientes; salidas oficiales disponibles solo para MINERD; y validación en la API para impedir actividades compartidas entre tipos. La bitácora general puede seguir siendo una sola, pero cada fila debe identificar tipo y curso y permitir filtrar. No se propone crear reportes de conducta ni duplicar módulos. El resto del diseño de períodos debe decidirse antes de afirmar que los modelos de evaluación están aislados.

### Evaluación de alternativas y despliegue con datos en vivo

| Alternativa | Ventaja | Riesgo / costo | Evaluación |
| --- | --- | --- | --- |
| Inferir independiente cuando `educationLevel` es nulo | No cambia el esquema | Confunde cursos incompletos, cursos antiguos y cursos independientes; no es una identidad fiable | No usar como regla permanente |
| Duplicar cuenta o espacio de trabajo | La columna `owner_id` separaría casi todas las tablas existentes | Toca año escolar, acceso, facturación, perfil docente, respaldos y consultas entre años; duplica infraestructura lógica | Demasiado cambio para resolver selección de cursos |
| Duplicar tablas o módulos por tipo | Aislamiento físico claro | Duplica código, migraciones y correcciones; divergen asistencia y calificaciones | No recomendado |
| Un curso con `course_type` explícito y sus registros por `course_id` | Aprovecha las claves y cierres por curso que ya existen; mantiene una cuenta y pantallas comunes | Hay que auditar cada vista agregada y cada endpoint; el filtro visual solo no alcanza | Mejor equilibrio si el servidor también valida el tipo |

**Copia de matrícula disponible para ambos tipos:** al crear cualquier curso, MINERD o independiente, el docente puede copiar una lista desde cualquier otro curso, incluso de tipo distinto. Se crean inscripciones nuevas con identificadores de estudiante ligados al curso destino; no se copian asistencias, actividades, notas ni seguimientos. El selector actual ya permite copiar la lista desde otro curso, y el servicio crea filas de estudiante nuevas; al añadir el tipo de curso debemos conservar esta opción sin filtrarla por contexto y mostrar el tipo del curso origen para que el docente elija con claridad.

La copia de matrícula no clona el espacio de trabajo ni resultados académicos. El límite de estudiantes actual cuenta filas activas por espacio de trabajo, así que la misma persona en dos cursos puede consumir dos plazas. Esto debe quedar claro al confirmar la copia y al explicar el límite de cuenta. El `course_type` debe ser inmutable desde el formulario de edición; corregir una clasificación con registros requeriría una operación explícita y auditada.

**Compatibilidad antes de activar:** `scripts/migrate.ts` aplica todo `schema.sql` dentro de una transacción al arrancar el servicio. El cambio debe ser aditivo e idempotente, compatible con una versión anterior del código, y sin reconstruir tablas de asistencia/notas. La versión anterior no sabe filtrar por tipo, así que después de crear cursos independientes no se debe hacer rollback a una interfaz antigua que muestre todos los cursos; primero se necesita una versión de reversión que ya entienda `course_type` o desactivar la función sin exponer esos cursos.

**Secuencia recomendada antes de habilitar a docentes:**

1. Hacer un inventario de solo lectura en la base real: cursos por año/estado, cursos sin nivel, cursos con registros, cierres y actividades compartidas. No clasificar automáticamente por campo nulo sin revisar las excepciones.
2. Añadir el tipo explícito con default MINERD para nuevas solicitudes antiguas, pero confirmar primero la clasificación de las filas existentes. Mantener los `courseId` actuales y no mover registros.
3. Hacer que la creación guarde el tipo y que el servicio lo devuelva; filtrar libros, informes, selectores y exportaciones en el servidor y la interfaz; rechazar actividades compartidas entre tipos; limitar PDFs oficiales a cursos MINERD.
4. Probar en base temporal el caso de dos cursos y dos estudiantes por tipo, incluyendo consultas generales y rechazos de solicitudes cruzadas. Comparar conteos antes/después y verificar bitácora y respaldo.
5. Probar primero en entorno de ensayo y luego habilitar la creación independiente de forma controlada. Conservar el campo y los datos durante cualquier rollback; no borrar ni convertir cursos para restaurar la versión anterior.

El código actual permite añadir el identificador sin mover filas, pero todavía no conocemos la distribución de cursos reales. Esa consulta es un requisito previo al backfill productivo, no algo que deba suponerse desde el desarrollo local.

**Protección recomendada para implementar:** versionar la configuración del curso y conservar la fórmula usada para notas ya guardadas; un cambio posterior no debería recalcular resultados históricos silenciosamente.

## Verificación

- Prueba comparativa: 1 aprobada; 2 secciones; 4 estudiantes; 2 asistencias; 4 actividades; 8 calificaciones.
- `typecheck`: aprobado.
- La pantalla docente se revisó sin guardar formularios. Mostró la opción MINERD y confirmó que crear la sección independiente desde la interfaz no es posible aún.
