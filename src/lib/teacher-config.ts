import { SCHOOL_YEAR } from './evaluation-profile';
import { getEducationLevelSpec } from './minerd';
import type {
  Course,
  TeacherProfile,
  TeacherProfileFields,
  TeacherTimetableBlockTime,
  TeacherTimetableEntry,
} from './model';

/** Bell schedule shown in the teacher's timetable example; teachers can edit every time. */
export const DEFAULT_BLOCK_TIMES: TeacherTimetableBlockTime[] = [
  { block: 1, startTime: '08:00', endTime: '08:40' },
  { block: 2, startTime: '08:50', endTime: '09:30' },
  { block: 3, startTime: '09:30', endTime: '10:10' },
  { block: 4, startTime: '10:40', endTime: '11:20' },
  { block: 5, startTime: '11:20', endTime: '12:00' },
  { block: 6, startTime: '12:00', endTime: '12:40' },
  { block: 7, startTime: '13:40', endTime: '14:20' },
  { block: 8, startTime: '14:20', endTime: '15:00' },
];

export function defaultTeacherProfile(fullName = ''): TeacherProfile {
  return {
    fullName,
    schoolName: '',
    subject: '',
    educationLevel: '',
    regional: '',
    district: '',
    schoolCode: '',
    shift: '',
    schoolYear: SCHOOL_YEAR,
    revision: 0,
    updatedAt: null,
  };
}

/**
 * Asignatura y nivel que encabezan los documentos de un curso: los del curso. Un docente puede dar
 * varias asignaturas y niveles, así que los de su perfil solo suplen lo que el curso no dice.
 */
export const documentHeading = (
  course: Pick<Course, 'subject' | 'educationLevel'> | null | undefined,
  teacher: Pick<TeacherProfile, 'subject' | 'educationLevel'> | null | undefined,
) => ({
  subject: course?.subject?.trim() || teacher?.subject || '',
  level: getEducationLevelSpec(course?.educationLevel)?.shortLabel || teacher?.educationLevel || '',
});

export function normalizeTeacherBlockTimes(
  stored: TeacherTimetableBlockTime[],
  entries: TeacherTimetableEntry[],
): TeacherTimetableBlockTime[] {
  // The example bells fill in only until the teacher saves their own centre's bells. Merging them
  // under a saved schedule would bring back blocks the teacher removed and, for an afternoon shift
  // or longer blocks, make them overlap the teacher's own blocks.
  const periods = new Map<number, TeacherTimetableBlockTime>(
    (stored.length ? [] : DEFAULT_BLOCK_TIMES).map((item) => [item.block, item]),
  );
  for (const item of stored) periods.set(item.block, item);
  for (const entry of entries)
    if (!periods.has(entry.block))
      periods.set(entry.block, {
        block: entry.block,
        startTime: entry.startTime,
        endTime: entry.endTime,
      });
  if (!stored.length) {
    const inferred = new Set<number>();
    for (const entry of entries) {
      if (!inferred.has(entry.block)) {
        periods.set(entry.block, {
          block: entry.block,
          startTime: entry.startTime,
          endTime: entry.endTime,
        });
        inferred.add(entry.block);
      }
    }
  }
  return [...periods.values()].sort((a, b) => a.block - b.block);
}

export function profileFields(value: TeacherProfileFields): Required<TeacherProfileFields> {
  return {
    fullName: value.fullName.trim(),
    schoolName: value.schoolName.trim(),
    subject: value.subject.trim(),
    educationLevel: value.educationLevel.trim(),
    regional: (value.regional ?? '').trim(),
    district: (value.district ?? '').trim(),
    schoolCode: (value.schoolCode ?? '').trim(),
    shift: (value.shift ?? '').trim(),
  };
}
