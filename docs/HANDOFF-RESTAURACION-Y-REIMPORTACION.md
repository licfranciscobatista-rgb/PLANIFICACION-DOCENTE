# Restaurar un respaldo y volver a subir el libro de Excel

Contratos y reglas de las dos funciones que traen datos de un archivo al registro. Un archivo sale del sistema, pasa por otras manos y vuelve, así que ninguna de las dos da por cierto lo que trae ni escribe encima de algo sin avisar.

| Función | Módulo | Ruta | Pruebas |
| --- | --- | --- | --- |
| Restaurar el `.zip` | `src/lib/backup-restore.ts` | `POST /api/registro/backup-restore` | `tests/backup-restore.test.ts`, `tests/backup-restore-safety.test.ts` |
| Notas editadas en Excel | `src/lib/gradebook-import.ts` | `POST /api/registro/gradebook-import` | `tests/gradebook-import.test.ts`, `tests/gradebook-import-safety.test.ts` |

En la pantalla: **Historial y respaldo → Comprobar un respaldo** (`history.tsx`) e **Importación de datos → Calificaciones del libro en Excel** (`gradebook-workbook-import.tsx`). El recorrido completo está en `tests/flujos/restauracion-y-reimportacion.spec.ts`.

---

## 1. Restaurar un respaldo

### 1.1 Entrada

`multipart/form-data`: `file` (`.zip`, hasta 50 MB), `mode`, `targetSchoolYear` y `dryRun=true` para probar sin guardar.

| `mode` | Destino |
| --- | --- |
| `restore-into-empty` | El año escolar abierto, si es el mismo del respaldo y no tiene cursos. |
| `restore-as-new-workspace` | Un año escolar que la cuenta no tenga (`targetSchoolYear`). |
| `sql-dry-run` | Ninguno: solo prueba el contenido. La pantalla usa `dryRun`, que además comprueba el destino. |

Respuesta: `RestoreBackupResult`, con `committed`, `schoolYear`, `inserted`, `uncertifiedArchives` y `olderFormat`.

### 1.2 Reglas

- **Todo o nada**, en una transacción. Los años de la cuenta quedan bloqueados mientras dura: de dos restauraciones a la vez entra una.
- **Nunca escribe encima de cursos.** Códigos: `WORKSPACE_NOT_EMPTY`, `SCHOOL_YEAR_EXISTS`, `SCHOOL_YEAR_MISMATCH`.
- **Una copia no puede ocupar un año por venir** (`FUTURE_SCHOOL_YEAR`): después no se podría abrir vacío. Sí entra el año del propio respaldo si la cuenta no lo tiene.
- **Vuelve cada tabla de `SECTIONS`** (`src/lib/backup.ts`) con las columnas que traiga el archivo. Una tabla o columna nueva no exige cambios aquí. No vuelven el historial ni las entregas de curso.
- **Un año sin cursos puede conservar cosas**: los criterios del catálogo con el mismo nombre se reutilizan, y lo que el respaldo no trae se queda como estaba.
- **Identificadores:** se conservan, salvo los que ya use otro registro de la misma base; esos se cambian en todas partes, también dentro de una rúbrica o del horario.
- **Límite de la cuenta gratuita:** se aplica igual que al agregar estudiantes (`PLAN_LIMIT`).
- **Respaldos anteriores:** entran con lo que traen y se avisa. Las reglas de sus períodos cerrados se fijan con las del mismo archivo.

### 1.3 Actas

Cualquiera puede cambiar una nota dentro del `.zip` y volver a calcular las huellas. Por eso un acta solo se firma de nuevo si se demuestra que la emitió este sistema:

1. la original sigue guardada en la cuenta y es igual, dato por dato; o
2. lleva la firma `hmac:` del servidor y salió de un registro de esta cuenta.

Las demás se guardan con la marca `restored:`. Se pueden leer y descargar, pero la bóveda, el PDF y el verificador dicen que no están certificadas. El verificador responde `restored` solo en la cuenta donde está esa copia, y nunca en lugar de `altered`.

**Consecuencia:** sin `COURSE_ARCHIVE_SIGNING_KEY`, si se pierde la base completa, las actas vuelven sin certificar.

### 1.4 Límites

Un año con 10 cursos de 40 estudiantes son 95 000 filas y 44 MB de texto: se restaura en 38 consultas y 4,4 s, con unos 140 MB de memoria. `account-backup-bundle.ts` rechaza lo que pase de 100 MB descomprimidos o de 3 millones de valores antes de leerlo.

---

## 2. Notas editadas en Excel

### 2.1 Entrada

`multipart/form-data`: `file` (`.xlsx`, hasta 25 MB), `courseId`, `mode` (`preview` o `import`), `allowClear=true` para que una celda vaciada borre la nota, y `previewHash`, obligatorio al importar.

### 2.2 Reglas

- **Solo entra lo que el docente editó.** La hoja oculta `_meta` guarda cada nota como estaba al descargar el libro. Se comparan tres valores: el de la descarga, el del registro y el de la celda.

  | Celda | Registro | Resultado |
  | --- | --- | --- |
  | Sin editar | Igual o distinto | No se toca. |
  | Editada | Como al descargar | Se importa. |
  | Editada | También cambió | Aviso `CHANGED_SINCE_DOWNLOAD`; se queda la del registro. |

- **Cada columna se reconoce por el identificador de su actividad**, nunca por el título ni por el orden. Si la actividad ya no está, se avisa (`ACTIVITY_NOT_FOUND`) y las demás siguen en su sitio.
- **Se guarda exactamente lo revisado**, en una transacción. Si el registro cambió después de la revisión, responde `IMPORT_PREVIEW_STALE` y la pantalla vuelve a comparar.
- **Un libro descargado antes de esta versión** no trae los valores de partida (`WORKBOOK_WITHOUT_BASE`): hay que descargarlo otra vez.
- El libro debe ser del mismo curso (`COURSE_MISMATCH`), aunque otro tenga el mismo código.
- Los comentarios se conservan. Las actividades con rúbrica, lista de cotejo o escala se califican en la aplicación.
- Un período cerrado o un curso archivado no se modifican.
