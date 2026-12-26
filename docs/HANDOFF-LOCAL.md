# Relevo del trabajo local: pantallas y pruebas con navegador

Trabajo hecho en Windows con Microsoft Edge, según el encargo `PROMPT-LOCAL.md`. La rama está lista para revisar y **no se unió a `main` ni tiene pull request**.

> **Actualización del 26 de diciembre de 2026.** Esta rama y la de la nube ya están en `main` (`fd1c6ea`). La sección 7 describe lo que se añadió después en `claude/inspiring-bohr-fsxqpd`, que todavía no está unida.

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
Lo que falta está en la sección 7.3, con su línea y el cambio exacto.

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
| Rama | `claude/inspiring-bohr-fsxqpd`, sin unir y sin pull request |
| Parte de | `main` en `fd1c6ea` |
| Último commit con código | `0020f26`. El siguiente solo cambia este documento. |
| Equipo | Contenedor Linux, Microsoft Edge 155 para Linux, Node.js 22.24 |

### 7.1 Resultados

| Comando | `main` | Esta rama |
| --- | --- | --- |
| `npm run typecheck` | 0 errores | 0 errores |
| `npm run lint` | 0 errores, 4 avisos | 0 errores, los mismos 4 avisos |
| `npm test` | 360 de 360 | 360 de 360 |
| `npm run build` | Correcto | Correcto |
| `npm run test:ui`, con las pruebas nuevas | 127 de 140 | 139 de 140 |
| `npm run test:flujos` | 29 de 29 | 29 de 29. Una es intermitente en las dos ramas (7.5). |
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

### 7.3 Falta en cuatro archivos que no se podían editar

El encargo prohibía tocar `captures.tsx`, `course-lifecycle.tsx`, `executive-report.tsx` y `student-profile.tsx`. Los cambios de abajo se probaron en una copia: con ellos pasan las 140 pruebas de `test:ui` y las 29 de `test:flujos`. Las líneas son de `main` en `fd1c6ea`.

**La única prueba en rojo** es «registro oficial mensual con una clase impartida»: la tabla no se alcanza con el teclado. En `captures.tsx:551`:

```tsx
<div
  className="table-wrap monthly-register-table-wrap"
  tabIndex={0}
  role="region"
  aria-label="Registro mensual"
>
```

**Singular y plural.** Con `import { plural, pluralWord } from './plural';`

| Lugar | Cambio |
| --- | --- |
| `captures.tsx:504` | `{plural(month.taught, 'día trabajado', 'días trabajados')}` |
| `captures.tsx:554` | `{plural(selectedMonth.taught, 'día trabajado', 'días trabajados')}; {plural(selectedMonth.notTaught, 'no impartido', 'no impartidos')}, fuera del conteo.` |
| `captures.tsx:627` | `${plural(standing.marked, 'clase impartida', 'clases impartidas')} con marca` |
| `captures.tsx:738` | `plural(row.pending, 'pendiente')` |
| `captures.tsx:1119` | `de ${plural(assessableCount, 'estudiante')}.` |
| `captures.tsx:1120` | `de ${plural(assessableCount, 'estudiante completo', 'estudiantes completos')}.` |
| `captures.tsx:1458` | `{pluralWord(pendingCount, 'Queda', 'Quedan')} {plural(pendingCount, 'estudiante')} sin estado.` |
| `captures.tsx:1483` | `'Confirmar con ' + plural(pendingCount, 'pendiente')` |
| `captures.tsx:1491` | `de {plural(attendanceDraft.value.rows.length, 'estudiante')} con estado y <strong>{pendingCount}</strong> {pluralWord(pendingCount, 'pendiente')}.` |
| `captures.tsx:1803` | `de {plural(assessableCount, 'estudiante')} con comportamiento registrado` |
| `captures.tsx:2237` y `2256` | `a ${plural(changed, 'estudiante pendiente', 'estudiantes pendientes')}.` |
| `captures.tsx:2353` | `{plural(draft.value.length, 'estudiante')} en esta lista` |
| `captures.tsx:3001` | ``incluye {draft.value.length === 1 ? 'la fila' : `las ${draft.value.length} filas`} de la lista.`` |
| `captures.tsx:3043` | `{plural(activity.maxPoints, 'punto')}` |
| `course-lifecycle.tsx:113` | `{plural(doc.studentCount, 'estudiante')}` |
| `course-lifecycle.tsx:469` | `{plural(review.active, 'estudiante activo', 'estudiantes activos')}` |
| `executive-report.tsx:246` | `${plural(summary.inactiveStudents, 'inactivo')} de ${summary.totalStudents}` |
| `executive-report.tsx:277` | `{plural(summary.taughtSessions, 'clase impartida', 'clases impartidas')}` |
| `executive-report.tsx:313` | `plural(Number(value), 'estudiante')` |
| `student-profile.tsx:557` | `{plural(report.attendance.present, 'presente')} · {plural(report.attendance.sessions, 'clase')}` |

### 7.4 Capturas

No se regeneró ninguna: las de referencia son de Windows. Hay que actualizar una, `informe-estudiante`, porque sus tres botones ahora caben en una fila y la página mide 4 px menos. Hasta entonces `test:ui` marcará también ese fallo en Windows. Para actualizar solo esa:

```powershell
npm run test:ui:actualizar -- --project=pantallas -g informe-estudiante
```

### 7.5 Notas

- **Prueba intermitente:** `tests/flujos/cursos.spec.ts:38` falla en `main` 5 de cada 24 veces. En un año sin cursos la aplicación abre sola el grupo «Cursos» y, si la prueba lo pulsa en ese instante, lo cierra. Con esta línea después de la 37 pasó 24 de 24:

  ```ts
  await expect(page.getByRole('heading', { level: 1, name: 'Cursos' })).toBeVisible();
  ```

- **Asistencia en el teléfono:** las cinco marcas de cada estudiante se apilan en vertical y ocupan 197 px. Con 21 estudiantes la página mide unos 5.700 px. No se tocó: es una decisión de diseño.
- **Sin comprobar:** las pruebas nuevas en Windows, un teléfono físico y lectores de pantalla.
