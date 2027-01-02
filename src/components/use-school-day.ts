'use client';

import { useEffect, useState } from 'react';
import { schoolDateIso } from '@/lib/school-clock';

const DAY = 24 * 60 * 60_000;
const midday = (date: string) => Date.parse(`${date}T12:00:00Z`);

/**
 * La fecha de hoy que dio el servidor, puesta al día. Una pestaña abierta desde ayer, o la página que
 * se abre sin internet con los datos de ayer, no debe proponer la fecha de ayer al pasar lista.
 */
export function currentSchoolDay(today: string, seenAt: number, now: number) {
  const passed = midday(schoolDateIso(new Date(now))) - midday(schoolDateIso(new Date(seenAt)));
  return passed > 0
    ? new Date(midday(today) + Math.round(passed / DAY) * DAY).toISOString().slice(0, 10)
    : today;
}

export function useSchoolDay(today: string | undefined, seenAt: number) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    // Solo cambia al empezar otro día, para no volver a dibujar la página a cada rato.
    const check = () =>
      setNow((known) =>
        schoolDateIso(new Date(known)) === schoolDateIso(new Date()) ? known : Date.now(),
      );
    check();
    const timer = window.setInterval(check, 60_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return today && seenAt ? currentSchoolDay(today, seenAt, now) : today;
}
