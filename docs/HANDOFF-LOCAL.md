# Relevo del trabajo local: pantallas y pruebas con navegador

Trabajo hecho en Windows con Microsoft Edge, según el encargo `PROMPT-LOCAL.md`. La rama está lista para revisar y **no se unió a `main` ni tiene pull request**.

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

## 5. Al unir con la rama de la nube

- **Un solo choque**, en `src/components/activity-workspace.tsx`, dentro de `onClose` de `<EvaluationDrawer>`. Debe quedar:

  ```tsx
  setShowEvaluation(null);
  // Sin guardar no cambió nada. Solo tras un guardado fallido conviene traer lo último.
  if (activityError) void onChange();
  ```

- **Capturas:** hay que regenerarlas una vez más después de unir.
- **Recorridos repetidos:** la nube creó `tests/flujos/`, que cubre buena parte de `tests/ui/flujos/`. Pueden convivir. Solo aquí están `barras`, `ventanas`, `telefono` y la accesibilidad con cada ventana abierta.
- **Ventanas:** `use-dialog-focus.ts` y `Popup` de `modal.tsx` resuelven lo mismo. Conviene quedarse con uno; las pruebas de `ventanas.spec.ts` sirven para los dos.

## 6. Pendiente

Las líneas son de `main` en `46c8c95`.

### 6.1 Defectos en archivos de la nube, ya corregidos allí
| Dónde | Qué pasa | Cambio |
| --- | --- | --- |
| `registro-app.tsx:927` | El nombre accesible «Reporte final a Dirección» no coincide con el texto «Reporte a Dirección». Hace fallar `pantallas.spec.ts`. | `aria-label="Reporte a Dirección"` |
| `registro-app.tsx:1770` | La lista del salto rápido tiene `role="listbox"` sin nombre ni opciones. Hace fallar dos casos de `ventanas-accesibles.spec.ts`. | Quitar el `role`. |
| `registro-app.tsx:1187` | En un año escolar sin cursos, Ajustes avanzados sale en blanco y no se puede reciclar una lista. | Añadir esa vista a la lista de las que no necesitan curso. |
| `registro-app.tsx` (`boot.reload`) | Tras guardar notas o reciclar, la pantalla se recarga entera y borra el mensaje de guardado. | Usar `boot.refresh`. |

### 6.2 Singular y plural en archivos de la nube
Siguen igual en su rama, salvo dos ya corregidos (`registro-app.tsx:1727` y `captures.tsx:1041`). Usar `plural` de `src/components/plural.ts`:

- `registro-app.tsx`: 2124, 2151
- `captures.tsx`: 728, 1418, 1443, 1451, 2183, 2202, 2288
- `course-lifecycle.tsx`: 137, 452
- `student-profile.tsx`: 524
- `executive-report.tsx`: 265, 296, 332
- `participation-cards.tsx`: 236
- `reteaching-insights.tsx`: 207

### 6.3 Errores del servidor
**Un indicador propio impide volver a guardar la secuencia.** Está en `src/lib/service.ts:5642` y, en la nube, en `src/lib/registro/sequences.ts:487`. Reproducido con la API:

1. Guardar una secuencia sin revisar (`curriculum-sequence`).
2. Crear una actividad con rúbrica y un indicador escrito a mano (`configure-activity` con `manualIndicators`).
3. Guardar otra vez la secuencia, sin quitarle nada.

Responde 409, «No se puede retirar un indicador que ya está asignado a una actividad calificada», aunque ese indicador nunca estuvo en la secuencia. La comprobación debería mirar solo los indicadores que ya estaban en la secuencia guardada.

### 6.4 Por decidir
- Marcar «R» en asistencia no desactiva al estudiante, así que sigue saliendo en el `.zip` de boletines. La prueba comprueba un PDF por cada estudiante activo según la lista.

### 6.5 Sin comprobar
- Un teléfono físico: el tamaño 375×812 se probó en Edge de escritorio.
- Lectores de pantalla reales: se revisó con axe y con el teclado.
