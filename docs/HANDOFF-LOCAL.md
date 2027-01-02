# Relevo del trabajo local: pantallas y pruebas con navegador

Trabajo hecho en Windows con Microsoft Edge, según el encargo `PROMPT-LOCAL.md`. La rama está lista para revisar y **no se unió a `main` ni tiene pull request**.

> **Actualización del 29 de diciembre de 2026.** Esta rama y la primera versión de la nube ya están en `main` (`fd1c6ea`). La sección 7 describe lo que se añadió después en `claude/inspiring-bohr-fsxqpd`, que todavía no está unida.

## 1. Rama

| | |
| --- | --- |
| Rama | `local/pantallas-y-playwright` |
| Parte de | `origin/main` en `46c8c95` (25 dic 2026) |
| Último commit con código | `75a3741`. El siguiente solo añade este documento. |
| Equipo | Windows 11, Microsoft Edge 159, Node.js 24.24 |

El Node instalado en el sistema es el 26, fuera de lo que admite `package.json` (22 a 24). Se usó el 24.24 que ya estaba en el equipo.

## 2. Resultados

| Comando | Antes | Después |
| --- | --- | --- |
| `npm run typecheck` | 0 errores | 0 errores |
| `npm run lint` | 0 errores, 5 avisos | 0 errores, los mismos 5 avisos |
| `npm test` | 207 de 207 | 207 de 207 |
| `npm run test:ui` | 5 de 21 | 80 de 94 (ver abajo) |
| `npm run build` | Correcto | Correcto |

`npm test` y `test:ui` se ejecutaron repartidos en grupos simultáneos, con las mismas pruebas y cada grupo con su servidor y su base.

Las 21 capturas coinciden. **Los 14 fallos que quedan vienen de `registro-app.tsx`**, que es de la nube y no se tocó: el nombre del botón «Reporte a Dirección» (12 pantallas) y la lista del salto rápido (2). Los dos ya están corregidos en `claude/wonderful-bardeen-bjw608` (sección 6.1). El número de pantallas del primero varía un poco entre ejecuciones, según qué parte del menú quede a la vista.

**Unión de ensayo.** Se combinó esta rama con la de la nube (`09253e3`) en una copia temporal, ya borrada: compila y pasan las **94 de 94** pruebas de `test:ui`, sin comparar capturas porque allí hay pantallas nuevas.

## 3. Qué cambió y por qué

### Barras fijas (3.2)
Reproducido en los dos tamaños y los dos temas: al llegar a un control con Tab o al traerlo a la vista, la barra tapaba entre 15 y 23 px del último estudiante.

- `src/app/globals.css`: la página reserva el alto de `.save-bar` con `scroll-padding`.
- `src/app/globals.css` y `src/components/ledger.tsx`: en escritorio, el panel de notas del libro tapaba la propia casilla de la 4.ª parte. Ahora la tabla se corre y la deja fuera del panel.

### Singular y plural (3.3)
- `src/components/plural.ts`: `plural(1, 'estudiante')` → «1 estudiante»; `pluralWord` da solo la palabra.
- Se usa en los once archivos del encargo y en `period-evaluation.tsx`. También se corrigieron otros casos de esos archivos, como «1 activos», «criterio(s)» y «pendiente(s)».

### Foco en ventanas (3.4)
Las tres ventanas de `activity-workspace.tsx` dejaban el foco fuera al abrirse, y su código no retenía Tab ni atendía Escape.

- `src/components/use-dialog-focus.ts`: el foco entra, Tab da la vuelta, Escape cierra (salvo mientras guarda) y el foco vuelve al botón que la abrió. Al llegar con Tab, el control se ve completo.
- Cancelar la valoración ya no recarga toda la pantalla: el botón que la abrió desaparecía y no podía recibir el foco. Solo se recarga si un guardado falló.

### Accesibilidad (3.6)
- Contraste insuficiente en la planificación por período, la ventana de elegir actividades, la de valoración y el emblema del curso.
- `reports.tsx` y `teacher-timetable.tsx`: las tablas y las horas que se desplazan de lado se alcanzan con el teclado.
- El plan de evaluación y el historial caben en el teléfono sin desplazarse (resuelto con CSS, porque sus tablas están en `registro-app.tsx`).

### Defectos vistos al revisar las capturas
Solo en el tema oscuro: una línea casi blanca y el botón pegado a la esquina en Indicadores, un texto casi invisible en Configurar períodos y los ejes del gráfico del informe.

### Pruebas
- `playwright.config.ts`: dos proyectos. `pantallas` consulta y compara capturas; `flujos` escribe, con otro puerto y otra base.
- `tests/ui/apoyo.ts` y `lista-pantallas.ts`: piezas comunes. `pantallas.spec.ts` comprueba lo mismo que antes.
- `tests/ui/telefono.spec.ts`: accesibilidad de las 21 pantallas a 375×812.
- `tests/ui/flujos/`: `barras`, `ventanas`, `ventanas-accesibles` (ocho ventanas, dos tamaños, dos temas), `cursos`, `calificar`, `cierre` y `descargas`.

Las pruebas de barras y de ventanas se ejecutaron también contra el código original para confirmar que allí fallan.

## 4. Capturas regeneradas

Se miraron las diez antes de regenerarlas. Todas comparten el menú y el tema oscuro nuevos, las fuentes servidas con `next/font` y los rótulos que dejaron las mayúsculas.

| Captura | Motivo propio |
| --- | --- |
| `inicio` | Más espacio bajo la portada. |
| `cursos-administrar` | Botones «Ajustes avanzados» y «Culminar curso». |
| `cursos-configurar` | Botón «Volver a Administrar cursos» y texto nuevo al pie. |
| `estudiantes-lista` | Colores de enlaces y botones. |
| `actividades-indicadores` | Línea y botón corregidos en esta rama. |
| `asistencia-diaria` | Indicadores con icono y «Asistencia hoy». |
| `calificaciones-libro` | Rango de fechas de participación; conducta y disciplina en una columna. |
| `informe-estudiante` | Más aire en los paneles; ejes del gráfico corregidos en esta rama. |
| `configuracion` | Cuatro colores más y densidad de las tablas. |
| `plan-evaluacion` | Aviso corregido en esta rama; tabla del plan mejor espaciada. |

Las otras once siguen dentro del margen de diferencia permitido (1 %) y no se tocaron.

## 5. Unión con la rama de la nube

Hecha en `ea5e8e5` y `7eb1499`. El único choque, en `onClose` de `<EvaluationDrawer>`, quedó como se indicaba aquí. Siguen pendientes dos decisiones:

- **Recorridos repetidos:** `tests/flujos/` cubre buena parte de `tests/ui/flujos/`. Pueden convivir.
- **Ventanas:** `use-dialog-focus.ts` y `Popup` de `modal.tsx` resuelven lo mismo. Conviene quedarse con uno; las pruebas de `ventanas.spec.ts` sirven para los dos.

## 6. Pendiente

### 6.1 Defectos en archivos de la nube
Los cuatro que figuraban aquí ya están corregidos en `main`.

### 6.2 Singular y plural
Aplicado también en los archivos que aquí quedaron pendientes (sección 7.3).

### 6.3 Errores del servidor
El error 409 al volver a guardar una secuencia con un indicador escrito a mano está corregido en `fd1c6ea`.

### 6.4 Por decidir
- Marcar «R» en asistencia no desactiva al estudiante, así que sigue saliendo en el `.zip` de boletines. La prueba comprueba un PDF por cada estudiante activo según la lista.

### 6.5 Sin comprobar
- Un teléfono físico: el tamaño 375×812 se probó en Edge de escritorio.
- Lectores de pantalla reales: se revisó con axe y con el teclado.

## 7. Ampliación posterior desde la nube

| | |
| --- | --- |
| Rama | `claude/inspiring-bohr-fsxqpd`, en el pull request 7, sin unir |
| Parte de | `main` en `fd1c6ea` |
| Incluye | `claude/wonderful-bardeen-bjw608` hasta `efb0f77`: seis commits de la nube que tampoco están en `main` |
| Último commit con código | `1e3a388`. El siguiente solo cambia este documento. |
| Equipo | Contenedor Linux, Microsoft Edge 155 para Linux, Node.js 22.24 |

**Por qué incluye la rama de la nube.** Las dos habían cambiado los mismos textos y chocaban en seis archivos. Además, el despliegue de `main` falló el 26 de diciembre y el arreglo está en esa rama (7.5). Se puede unir solo esta, o primero la de la nube y después esta: no hay choques en ningún orden.

### 7.1 Resultados

| Comando | `main` | Esta rama |
| --- | --- | --- |
| `npm run typecheck` | 0 errores | 0 errores |
| `npm run lint` | 0 errores, 4 avisos | 0 errores, los mismos 4 avisos |
| `npm test` | 360 de 360 | 381 de 381 |
| `npm run build` | Correcto | Correcto |
| `npm run test:ui`, con las pruebas nuevas | 127 de 140 | 140 de 140 |
| `npm run test:flujos` | 29 de 29, con una prueba intermitente | 29 de 29 |
| Capturas de Windows | 21 de 21 | 20 de 21 |

`test:ui` se ejecutó con `--ignore-snapshots`, porque en Linux Playwright busca capturas `-linux.png` que no existen. Las capturas se compararon aparte contra las `-win32.png`, con el mismo margen del 1 %. Las pruebas se repartieron en grupos simultáneos, cada uno con su servidor y su base.

### 7.2 Qué corrige

Las 13 pruebas que fallan en `main` señalan los cinco primeros defectos de la tabla.

| Defecto en `main` | Arreglo |
| --- | --- |
| En el teléfono, el botón de tema tapa el de «Ir rápido». | `dark-theme.css`: `.button.theme-toggle` anulaba los ajustes de pantalla pequeña; ahora solo fija la posición. |
| En modo oscuro hay textos ilegibles y recuadros blancos: rúbricas, secuencia importada, uso de indicadores, plantillas de criterios, revisión de la asistencia y registro mensual. | `globals.css` y `dark-theme.css`: colores del tema en lugar de colores fijos. |
| En el teléfono, el aviso de Recuperación queda en una columna de 62 px con las palabras partidas. | `screens-theme.css`: el botón baja a otra línea. |
| «1 puntos», «1 notas esperadas», «seguimiento(s) abierto(s)». | `plural.ts` en quince componentes. |
| El detalle de un cambio del Historial no se alcanza con el teclado. | `history.tsx` |
| Siete tablas que se desplazan de lado, tampoco. | `activity-workspace`, `attendance-workbook-import`, `ledger`, `reteaching-insights` y `students` |
| En Configurar cursos, Lista general e Informe por estudiante, los botones del encabezado se apilan lejos del borde. | `globals.css` |

Pruebas nuevas en `tests/ui/`:

- `sin-captura.spec.ts`: accesibilidad de las once pantallas del menú que `pantallas.spec.ts` no cubre.
- `telefono.spec.ts`: ahora recorre las 32 pantallas y comprueba que ningún texto quede estrujado.
- `flujos/accesibles-con-datos.spec.ts`: diez ventanas y nueve paneles que solo aparecen con datos.
- `flujos/singular.spec.ts`, `flujos/tema.spec.ts` y `flujos/muchos-cursos.spec.ts`.

### 7.3 Los cuatro archivos que no se podían editar

El encargo prohibía tocar `captures.tsx`, `course-lifecycle.tsx`, `executive-report.tsx` y `student-profile.tsx`. El docente lo autorizó el 29 de diciembre.

- **Registro mensual:** su tabla ya se alcanza con el teclado. Era la única prueba en rojo.
- **Singular y plural:** la nube ya había corregido la mayor parte. Se conservó su redacción y se añadió lo que faltaba en `captures.tsx` y `executive-report.tsx`. `course-lifecycle.tsx` y `student-profile.tsx` no necesitaron nada más.

`plural.ts` está ahora en `src/lib/`.

### 7.4 Capturas

No se regeneró ninguna: las de referencia son de Windows. Hay que actualizar una, `informe-estudiante`, porque sus tres botones ahora caben en una fila y la página mide 4 px menos. Hasta entonces `test:ui` marcará también ese fallo en Windows. Para actualizar solo esa:

```powershell
npm run test:ui:actualizar -- --project=pantallas -g informe-estudiante
```

### 7.5 Notas

- **Despliegue:** en GitHub, el de `fd1c6ea` figura como fallido y el último correcto es el de `d563fea`. `npm test` corre en Render con las variables de producción, y `tests/tenant-isolation.test.ts` falla con ellas. Lo corrige `be6372c`, de la nube. Con Node.js 24.22.1 y variables falsas equivalentes, en esta rama pasan los tipos, las 381 pruebas y la compilación. El despliegue real no se ha probado.
- **Prueba intermitente:** la de reciclar un curso, en `tests/flujos/`, fallaba en `main` 5 de cada 24 veces. La nube lo resolvió en `tests/flujos/apoyo.ts`.
- **Asistencia en el teléfono:** las cinco marcas de cada estudiante se apilan en vertical y ocupan 197 px. Con 21 estudiantes la página mide unos 5.700 px. No se tocó: es una decisión de diseño.
- **Sin comprobar:** las pruebas nuevas en Windows, un teléfono físico y lectores de pantalla.

## 8. Revisión completa del 30 de diciembre de 2026

El docente pidió revisar el programa entero con tres estudiantes por curso, hasta el informe para padres. Aparecieron cinco fallos graves, seis medianos y varios menores. **Los cinco graves quedaron corregidos el 31 de diciembre** (8.1). Al corregirlos apareció otro, el 12. **Los medianos y los menores quedaron corregidos el 1 y el 2 de enero de 2027** en la rama `claude/wonderful-bardeen-bjw608`, que sigue encima de esta (8.2 y 8.3). Solo falta lo que hay que decidir (8.4).

**Cómo se hizo.** Ocho cursos ficticios (uno por nivel y modalidad, y uno sin nivel), P1 a P4, 280 actividades y 320 clases; después, recuperaciones, completivos, extraordinarios, decisión del docente y 40 cierres. Las cifras se compararon con un cálculo aparte. Además, un recorrido a mano en el navegador desde una cuenta vacía. Se repitió en la versión publicada, `d563fea`.

**Lo que está bien.** Las notas, la asistencia, la recuperación, el completivo, el extraordinario y el libro de Excel dan las cifras correctas en más de 3.700 comprobaciones. Cerrar no cambia ninguna nota. Las notas privadas y las de Dirección no aparecen en ninguno de los 96 informes para padres. Las pantallas abren sin errores a 1366 y a 375 px.

### 8.1 Graves, corregidos en esta rama

Afectaban a documentos que se entregan, y los cinco siguen en la versión publicada hasta que se una esta rama. Cada uno tiene pruebas que fallan con el código anterior.

| Fallo | Arreglo | Commit | Pruebas |
| --- | --- | --- | --- |
| 1 | Los porcentajes se calculan sobre lo evaluado. Sin ninguna valoración no hay porcentaje, y una actividad sin calificar a nadie ya no se le reclama al estudiante. | `9a5e298` | `family-report` |
| 2 | El período se informa recuperado, con la nota de antes. Con el año terminado, el informe encabeza con la situación final. | `41d75d1`, `9f425bd` | `family-report`, `ui/flujos/familia` |
| 3 | El acta guarda la CF aparte (`cf`) y la muestra en su columna, igual que la sábana. | `cea26aa` | `closing-record-columns` |
| 4 | Los documentos toman la asignatura y el nivel del curso; el perfil solo suple lo que falte. | `2c5358a` | `document-headings` |
| 5 | En Inicial, 1.º y 2.º de Primaria el año termina en «Promovido», y la familia lee Logrado, En proceso o Iniciado en lugar de cifras. | `ff6b4fb`, `41d75d1`, `10b767e` | `no-retention`, `family-report` |

**Comprobación.** El mismo año ficticio, repetido con el código nuevo: 3.816 comparaciones con el cálculo aparte, incluidos los 192 informes para padres antes y después de recuperar, sin ninguna diferencia. Las pruebas: 398 de 398 con `npm test`, también con Node.js 24.22.1 y variables falsas como las de Render; 142 de 142 con `test:ui` sin comparar capturas, y 29 de 29 con `test:flujos`. Las capturas de Windows siguen en 20 de 21, por la misma `informe-estudiante` de 7.4.

**Decisiones que conviene conocer:**

- Si la nota final quedó a un paso del mínimo y el docente no ha decidido, el informe para padres no anuncia ninguna situación final. Si la elevó, dice cuál era la exacta, como el acta y la sábana.
- Las actas ya emitidas no cambian. Para corregir la columna CF de una, hay que reabrir el año y volver a cerrarlo.
- En los grados sin repitencia, quien no llegó a lo esperado sigue marcado para acompañarlo. Con asistencia bajo el 80 % se mantiene el aviso «Asistencia < 80%» en lugar de «Promovido»: falta confirmar si ahí también se promueve.
- El reporte a Dirección de un período compara las notas anteriores a la recuperación, como antes. Es parte del punto 6.

**Cómo se reproducían:**

1. **Lo que no se ha evaluado cuenta como cero en el informe para padres.**
   - Pasos: curso de Secundaria con el plan que trae la cuenta, tres clases con asistencia y cuatro actividades con 95, 92, 98 y 90. En una sola clase, marca «Destacado» en participación y en comportamiento.
   - Sale «Desarrollo personal y espiritual 33.33 %», o 0 % sin ninguna valoración, y «lógico-matemática 86.79 %», que es 92. Si además hay actividades creadas y sin calificar, «comunicativa» baja de 95 a 47.5 %, el estado pasa a «En seguimiento» y se le pide a la familia «Completar actividades pendientes».
   - En la prueba, 83 de los 96 informes muestran un 0 % y 69 recomiendan reforzarlo.
2. **El informe para padres no refleja la recuperación ni la situación final.**
   - Pasos: un estudiante con 63 en P2 recupera con 50 y queda en 78. Su informe sigue diciendo 63, «Requiere apoyo conjunto» y «Alcanzar el mínimo aprobatorio de 70 puntos». Pasa igual con el año cerrado y el estudiante promovido con 88.37.
   - Al pedir los boletines con `period=ANUAL` llegan los de P4. Sigue siendo así, pero con el año terminado ya llevan la situación final.
3. **La columna CF del acta trae la nota final vigente, no la CF.**
   - Pasos: Secundaria con completivo y extraordinario; CF 63.68, completivo 61.84 y extraordinario 71.6. El acta dice CF 71.6. La «Sábana anual para firmar» dice 63.68, que es lo correcto.
4. **La asignatura y el nivel salen del perfil del docente, no del curso.**
   - Pasos: perfil «Matemática, Secundaria» y un curso de Inicial. El registro de asistencia en PDF dice «Matemática · Secundaria · CURSO INI-A».
5. **Inicial y 2.º de Primaria salen «En recuperación / Aplazado».**
   - Contradice `FLUJO-ACTUAL.md`, 4.1: promoción automática en Inicial y sin repitencia en 1.º y 2.º. Llegaba al acta. El texto de la Ordenanza 04-2023 no se pudo consultar: se aplicó la regla escrita en el proyecto, con el visto bueno del docente.
   - El informe para padres de esos niveles mostraba notas numéricas y una línea de aprobación, aunque su escala es cualitativa.

### 8.2 Medianos, corregidos en `claude/wonderful-bardeen-bjw608`

El 7, el 9, el 10 y el 11 se reprodujeron también en la versión publicada; el 8 está en su código. Las líneas citadas son las de antes del arreglo.

| Fallo | Arreglo | Commit | Pruebas |
| --- | --- | --- | --- |
| 6 | Los períodos salen recuperados y marcados; la final y la asistencia del año son las de la sábana. | `5436015`, `40fe5b7`, `9ca5982` | `period-grade-agreement`, `family-report` |
| 7 | Las actividades de puntaje directo y los exámenes quedan listos al crearlos. | `c5a99c8` | `activity-ready`, `flujos/preparar-periodo` |
| 8 | La ventana propone el máximo del plan, y el aviso dice cuánto admite. | `c5a99c8` | `activity-ready`, `flujos/preparar-periodo` |
| 9 | Se proponen fechas que no se cruzan. Si se guardan cruzadas hay un aviso, no un bloqueo: decide el docente. | `c5a99c8` | `period-dates`, `flujos/preparar-periodo` |
| 10 | Se imprime en claro, con la nota y la asistencia, sin el botón de tema ni cuadros vacíos. | `399ec77` | `flujos/imprimir` |
| 11 | El nombre pasa a dos líneas antes de cortarse. | `399ec77` | `family-report` |
| 12 | Manda una sola regla: cuatro partes, cuadro directo, competencias, categorías. `FLUJO-ACTUAL.md`, 4.7. | `5436015` | `period-grade-agreement` |

Al comprobar el 12 con documentos impresos apareció uno más grave, **el 13: la nota final del año dejaba fuera los períodos calificados sin competencias.** Corregido en `54a37be`; está también en la versión publicada. Las actas ya emitidas no cambian: si un curso mezcló formas de calificar, hay que reabrir el año y volver a cerrarlo.

6. **Reporte final a Dirección:** P1 a P4 salen sin la recuperación y la nota final sí la incluye: 60.45, 60.78, 66.35 y 67.88 con final 77.02, sin explicación. En la versión publicada, la final tampoco la incluye. `course-reports.ts:125`.
7. **Un examen creado en Mis actividades no queda listo para calificar,** aunque el botón dice «Crear actividad lista para calificar». Hay que entrar en «Configurar valoración» y elegir «Puntaje directo». `activity-workspace.tsx:1041` guarda otro instrumento y `evaluation-readiness.ts` solo acepta «Puntaje directo».
8. **«Revisión diaria de libreta» no se puede crear con el valor que propone la ventana.** Propone 10, el plan que trae la cuenta admite 2, y el aviso no dice cuánto. `activities.ts:344`.
9. **Se aceptan dos períodos con las mismas fechas, sin aviso.** P1 se propone con las de P2; si se guarda tal cual, las clases cuentan en los dos. `plans.ts:138`.
10. **«Imprimir», en la vista para padres, no saca la nota ni la asistencia.** El botón de tema tapa el nombre, aparece un cuadro vacío de «Comparar períodos» y en modo oscuro los títulos salen en gris muy claro. El PDF no tiene este problema. `student-profile.tsx:526` y falta ocultar `.theme-toggle` al imprimir.
11. **Los nombres largos se cortan en el informe para padres,** y es el único sitio donde aparece el nombre.
12. **Si en un mismo período se mezclan actividades con el cuadro directo o con las cuatro partes, en un curso con nivel, no todos usan la misma nota.** Encontrado al corregir los graves y anterior a ellos.
   - Con un cuadro directo sin categoría, el libro y la sábana usan el cuadro (55) y la ficha usa las actividades (90). La pantalla actual ya no crea columnas sin categoría: solo puede pasar con datos antiguos.
   - Con las cuatro partes de la captura directa, el libro y la ficha usan las partes, y la sábana y el acta usan las actividades.
   - Dónde: `annual.ts` (`row.profileGrade?.score ?? row.weightedTotal`) y `numericPeriodScore`, en `student-profile.ts`. Hay que decidir primero cuál manda.

### 8.3 Menores, corregidos en la misma rama

Commits `cf256d9` y `c5a99c8`; pruebas en `minor-rules`, `family-report` y `flujos/preparar-periodo`.

- Textos del libro original en cuentas nuevas: «Config_evaluacion distribuye…» en P1 y «configuración del libro de Matemática» en cursos de otras asignaturas. `plan-panel.tsx:115` y `engine.ts:109`.
- La sábana anual dice «sin cerrar» aunque el año esté cerrado.
- En el Excel, las columnas C1 a C4 de cada período salen con la recuperación y la «Nota» del período sin ella.
- La recuperación acepta notas en Inicial y en el 1.er ciclo de Primaria, y el cierre dice después que no las admiten.
- «0 excusa(s)», «1 competencias», «lógico-matemática» en minúscula y, en el gráfico, la línea del mínimo cruza los números cercanos a 70.
- Con los períodos cerrados, las tablas de Configurar períodos y, a 375 px, la de Registro diario no se alcanzan con el teclado.

### 8.4 Por decidir

- Un estudiante marcado «R» sigue como activo: recibe informe para padres, figura como «Pasa a Completivo» y aparece entre las decisiones pendientes.
- El gráfico «Dominio por competencia» muestra las competencias fundamentales, no las C1 a C4 que forman la nota.
- No se puede registrar nada antes del 1 de octubre de 2026 (`PERIOD_START`), así que agosto y septiembre quedan fuera.

### 8.5 Sin comprobar

La base real, el envío de correos, un teléfono físico, una impresora y el texto de la ordenanza.
