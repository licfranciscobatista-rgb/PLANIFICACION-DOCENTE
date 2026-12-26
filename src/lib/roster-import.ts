import { createHash } from 'node:crypto';
import type { RosterRow } from './model';
import { openWorkbook } from './workbook-reader';

export interface ImportedCourseRoster {
  courseCode: string;
  sheetName: string;
  rows: RosterRow[];
}

export interface ImportedRosterWorkbook {
  courses: ImportedCourseRoster[];
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function courseSheetAliases(courseCode: string): Set<string> {
  const compact = normalize(courseCode).replace(/\s+/g, '');
  const aliases = new Set([compact]);
  const fifthGrade = compact.match(/^5([a-z])$/);
  if (fifthGrade) {
    aliases.add(`quinto${fifthGrade[1]}`);
    aliases.add(`5to${fifthGrade[1]}`);
  }
  return aliases;
}

function stableStudentId(courseCode: string, name: string): string {
  const canonical = normalize(name);
  const digest = createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  return `workbook-${courseCode.toLocaleUpperCase()}-${digest}`;
}

export async function parseRosterWorkbook(
  input: ArrayBuffer | Uint8Array,
  courseCodes: string[],
): Promise<ImportedRosterWorkbook> {
  if (
    !courseCodes.length ||
    courseCodes.length > 20 ||
    courseCodes.some((code) => !/^[\p{L}\p{N}_-]{1,12}$/u.test(code)) ||
    new Set(courseCodes.map((code) => code.toLocaleUpperCase())).size !== courseCodes.length
  ) {
    throw new Error('No pude determinar los códigos de los cursos que deben recibir la nómina.');
  }

  const { sheets } = await openWorkbook(input);

  const imported: ImportedCourseRoster[] = [];
  for (const requestedCode of courseCodes) {
    const code = requestedCode.toLocaleUpperCase();
    const aliases = courseSheetAliases(code);
    const matches = sheets.filter((item) => aliases.has(normalize(item.name).replace(/\s+/g, '')));
    if (!matches.length) throw new Error(`No encontré una pestaña llamada «${code}» en el libro.`);
    if (matches.length > 1)
      throw new Error(
        `Encontré varias pestañas que podrían corresponder a «${code}». Deja solo una con datos de ese curso.`,
      );
    const sheet = matches[0]!;
    const rows = await sheet.read();
    if (!rows) throw new Error(`El archivo anuncia una pestaña «${code}» que no está incluida.`);

    let headerRow = 0,
      numberColumn = 0,
      nameColumn = 0;
    for (const [rowNumber, row] of rows) {
      const headers = new Map(
        [...row].map(([column, value]) => [normalize(value).replace(/ /g, ''), column]),
      );
      const number =
        ['id', 'no', 'numero', 'numerodelista'].map((key) => headers.get(key)).find(Boolean) ?? 0;
      const name =
        ['estudiante', 'estudiantes', 'alumno', 'alumnos', 'nombre', 'nombrecompleto']
          .map((key) => headers.get(key))
          .find(Boolean) ?? 0;
      if (number && name) {
        headerRow = rowNumber;
        numberColumn = number;
        nameColumn = name;
        break;
      }
    }
    if (!headerRow)
      throw new Error(
        `La pestaña «${code}» necesita encabezados de número/ID y estudiante/nombre.`,
      );

    const roster: RosterRow[] = [];
    const ids = new Set<string>(),
      numbers = new Set<number>();
    let previousRowNumber = headerRow;
    for (const [rowNumber, row] of [...rows].sort((a, b) => a[0] - b[0])) {
      if (rowNumber <= headerRow) continue;
      // Roster workbooks often contain another table (grades, attendance, or
      // notes) below the class list. The first blank row separates those tables.
      if (roster.length && rowNumber > previousRowNumber + 1) break;
      previousRowNumber = rowNumber;
      const numberText = row.get(numberColumn)?.trim() ?? '';
      const name = row.get(nameColumn)?.trim() ?? '';
      if (!numberText && !name) {
        if (roster.length) break;
        continue;
      }
      if (!numberText && name && roster.length) break;
      // Excel teachers often put notes beneath the roster using the same columns.
      // Only rows whose ID cell is numeric can represent a numbered student.
      if (!/^\d+(?:\.0+)?$/.test(numberText)) {
        if (roster.length && numberText) break;
        continue;
      }
      const number = Number(numberText);
      if (!Number.isInteger(number) || number < 1 || number > 9999)
        throw new Error(
          `La pestaña «${code}», fila ${rowNumber}: el número de lista debe ser un entero de 1 a 9999.`,
        );
      if (!name || name.length > 180)
        throw new Error(
          `La pestaña «${code}», fila ${rowNumber}: escribe un nombre de 1 a 180 caracteres.`,
        );
      const externalId = stableStudentId(code, name);
      if (ids.has(externalId))
        throw new Error(
          `La pestaña «${code}» repite el nombre «${name}». Asigna identificadores oficiales distintos antes de importar personas con nombres iguales.`,
        );
      if (numbers.has(number))
        throw new Error(`La pestaña «${code}» repite el número de lista ${number}.`);
      ids.add(externalId);
      numbers.add(number);
      roster.push({ externalId, number, name });
      if (roster.length > 250)
        throw new Error(`La pestaña «${code}» supera el límite de 250 estudiantes.`);
    }
    if (!roster.length) throw new Error(`La pestaña «${code}» no contiene estudiantes.`);
    imported.push({
      courseCode: code,
      sheetName: sheet.name,
      rows: roster,
    });
  }
  return { courses: imported };
}
