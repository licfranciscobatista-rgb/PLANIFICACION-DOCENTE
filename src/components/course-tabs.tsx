'use client';

import { useEffect, useRef } from 'react';
import type { Course } from '@/lib/model';

/** Selector del curso activo. Un docente de secundaria puede tener más de diez secciones. */
export default function CourseTabs({
  courses,
  selectedId,
  onSelect,
}: {
  courses: Course[];
  selectedId: string;
  onSelect: (courseId: string) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  // En el teléfono las pestañas se deslizan: la elegida queda a la vista sin mover la página.
  useEffect(() => {
    const selected = bar.current?.querySelector('[aria-pressed="true"]');
    if (!bar.current || !selected) return;
    const offset = selected.getBoundingClientRect().left - bar.current.getBoundingClientRect().left;
    bar.current.scrollLeft += offset - 40;
  }, [selectedId]);
  return (
    <div className="course-tabs" role="group" aria-label="Seleccionar curso" ref={bar}>
      {courses.map((course) => (
        <button
          key={course.id}
          type="button"
          aria-pressed={selectedId === course.id}
          className={selectedId === course.id ? 'selected' : ''}
          onClick={() => onSelect(course.id)}
        >
          {course.code}
          <span>{course.students.length}</span>
        </button>
      ))}
    </div>
  );
}
