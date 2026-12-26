'use client';

import { ChevronRight } from 'lucide-react';
import type { Course } from '@/lib/model';
import { breadcrumbLabel, type ActivitySection, type View } from './app-views';
import QuickJump from './quick-jump';
import SchoolClockPill from './school-clock-pill';

/** Dónde está el docente, la hora escolar con su bloque actual y el salto rápido. */
export default function TopBar({
  view,
  section,
  courses,
  activeCourseId,
  activePeriod,
  schoolYear,
  demo,
  onOpen,
  onOpenCourse,
  onSelectCourse,
  onOpenStudent,
}: {
  view: View;
  section: ActivitySection;
  courses: Course[];
  activeCourseId: string;
  activePeriod: string;
  schoolYear: string;
  demo: boolean;
  onOpen: (view: View, section?: ActivitySection) => void;
  onOpenCourse: (view: View, courseId: string) => void;
  onSelectCourse: (courseId: string) => void;
  onOpenStudent: (courseId: string, studentId: string) => void;
}) {
  return (
    <header className="topbar">
      <div className="breadcrumb">
        <button
          type="button"
          className="breadcrumb-home-link"
          onClick={() => onOpen('home')}
          title="Volver a Inicio"
        >
          Mi registro
        </button>{' '}
        <ChevronRight size={14} />
        <strong>{breadcrumbLabel(view, section)}</strong>
      </div>
      <div className="topbar-right">
        <SchoolClockPill
          courses={courses}
          activeCourseId={activeCourseId}
          activePeriod={activePeriod}
          onOpenTimetable={() => onOpen('timetable')}
          onOpenAttendance={(id) => onOpenCourse('attendance', id)}
        />
        <QuickJump
          courses={courses}
          onOpen={onOpen}
          onSelectCourse={onSelectCourse}
          onOpenStudent={onOpenStudent}
        />
        <span className="year-pill">{schoolYear.replace('-', '–')}</span>
        <span className="connection">
          <span /> {demo ? 'Base local de prueba' : 'Espacio privado'}
        </span>
      </div>
    </header>
  );
}
