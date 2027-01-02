'use client';
import { yearUrl } from '@/lib/client';

import { useEffect, useState } from 'react';
import { Download, Monitor, Moon, Sun } from 'lucide-react';
import {
  ACCENT_CHOICES,
  APPEARANCE_EVENT,
  DENSITY_CHOICES,
  applyAccentChoice,
  applyDensityChoice,
  applyThemeChoice,
  readAccentChoice,
  readDensityChoice,
  readThemeChoice,
  type AccentChoice,
  type DensityChoice,
  type ThemeChoice,
} from '@/lib/appearance';
import { ApiError, apiGet, downloadJson, errorText } from '@/lib/client';
import { buildLedgerCsv } from '@/lib/grade-capture-helpers';
import type { Course, TeacherLedgerSummary } from '@/lib/model';
import { canReopen } from '@/lib/offline-copy';
import { buildAnnualRecoveryCsv, type CourseAnnualRecoverySummary } from '@/lib/recovery';
import { useEvaluationProfile } from './evaluation-profile-context';

const THEME_OPTIONS: { id: ThemeChoice; label: string; detail: string; icon: typeof Sun }[] = [
  { id: 'light', label: 'Claro', detail: 'Fondo blanco', icon: Sun },
  { id: 'dark', label: 'Oscuro', detail: 'Fondo oscuro', icon: Moon },
  { id: 'system', label: 'Según el equipo', detail: 'Sigue el modo del sistema', icon: Monitor },
];

const PERIODS = ['P1', 'P2', 'P3', 'P4'] as const;

function downloadText(name: string, text: string, type: string) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function registroUrl(params: Record<string, string>) {
  return yearUrl(`/api/registro?${new URLSearchParams(params).toString()}`);
}

/** Descarga un archivo del servidor; si no se puede generar, muestra su mensaje en la página. */
async function downloadFromServer(url: string, fallbackName: string) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(response.status, body?.error || 'No se pudo preparar la descarga.');
  }
  const disposition = response.headers.get('content-disposition') ?? '';
  const name = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? fallbackName;
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/** Si este equipo puede abrir el registro sin conexión: conviene saberlo antes de ir al aula. */
function OfflineCopy() {
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    void canReopen().then(setReady, () => setReady(false));
  }, []);
  return (
    <section className="panel preferences-section" aria-labelledby="preferences-offline">
      <h2 id="preferences-offline">Trabajar sin internet</h2>
      <p>
        {ready === undefined
          ? 'Comprobando este equipo…'
          : ready
            ? 'Este equipo está listo. Sin conexión puedes cerrar y abrir la página, ver lo último que consultaste y pasar lista; se enviará cuando vuelva el internet. La copia dura siete días y se borra al cerrar sesión.'
            : 'Este equipo todavía no puede abrir el registro sin conexión. Recarga la página con internet y vuelve aquí. Si sigue igual, este navegador no lo permite; pasa, por ejemplo, en una ventana privada.'}
      </p>
    </section>
  );
}

export default function PreferencesPanel({
  courses,
  activePeriod,
}: {
  courses: Course[];
  activePeriod: string;
}) {
  const profile = useEvaluationProfile();
  const [theme, setTheme] = useState<ThemeChoice>('system');
  const [accent, setAccent] = useState<AccentChoice>('emerald');
  const [density, setDensity] = useState<DensityChoice>('normal');
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '');
  const [period, setPeriod] = useState<string>(activePeriod);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => {
      setTheme(readThemeChoice());
      setAccent(readAccentChoice());
      setDensity(readDensityChoice());
    };
    sync();
    window.addEventListener(APPEARANCE_EVENT, sync);
    return () => window.removeEventListener(APPEARANCE_EVENT, sync);
  }, []);

  const course = courses.find((item) => item.id === courseId) ?? courses[0];
  const yearly = period === 'ANUAL';

  async function run(id: string, task: () => Promise<void>) {
    setBusy(id);
    setError(null);
    try {
      await task();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  const exportLedger = () =>
    run('ledger', async () => {
      if (!course) return;
      const summary = await apiGet<TeacherLedgerSummary>('teacher-ledger', {
        period,
        courseId: course.id,
      });
      const rows = summary.rows.filter((row) => row.course.id === course.id);
      const csv = buildLedgerCsv(summary, rows, profile.scale.passingScore);
      downloadText(`libro-${course.code}-${summary.period}.csv`, csv, 'text/csv;charset=utf-8');
    });

  const exportRecovery = () =>
    run('recovery', async () => {
      if (!course) return;
      const summary = await apiGet<CourseAnnualRecoverySummary>('annual-recovery', {
        courseId: course.id,
      });
      downloadText(
        `sabana-anual-${course.code.toLowerCase()}.csv`,
        buildAnnualRecoveryCsv(summary),
        'text/csv;charset=utf-8',
      );
    });

  const exportRoster = () => {
    if (!course) return;
    downloadJson(
      `lista-${course.code}.json`,
      course.students.map((student) => ({
        id: student.externalId,
        numero: student.number,
        nombre: student.name,
      })),
    );
  };

  return (
    <div className="preferences-page">
      <div className="section-heading">
        <div>
          <h1>Configuración</h1>
          <p className="muted">
            Apariencia de la página, trabajo sin internet y descargas de tu registro.
          </p>
        </div>
      </div>

      <section className="panel preferences-section" aria-labelledby="preferences-appearance">
        <h2 id="preferences-appearance">Apariencia</h2>
        <p>Se guarda en este navegador. En otra computadora puedes elegirla de nuevo.</p>
        <fieldset className="preferences-group">
          <legend>Modo</legend>
          <div className="preferences-options">
            {THEME_OPTIONS.map((option) => (
              <label key={option.id} className="preferences-option">
                <input
                  type="radio"
                  name="preferences-theme"
                  value={option.id}
                  checked={theme === option.id}
                  onChange={() => applyThemeChoice(option.id)}
                />
                <span className="preferences-option-title">
                  <option.icon size={16} aria-hidden="true" />
                  {option.label}
                </span>
                <small>{option.detail}</small>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="preferences-group">
          <legend>Color de la app</legend>
          <div className="preferences-options preferences-options-colors">
            {ACCENT_CHOICES.map((option) => (
              <label key={option.id} className="preferences-option">
                <input
                  type="radio"
                  name="preferences-accent"
                  value={option.id}
                  checked={accent === option.id}
                  onChange={() => applyAccentChoice(option.id)}
                />
                <span className="preferences-option-title">{option.label}</span>
                <span className="preferences-swatches" aria-hidden="true">
                  <span className={`preferences-swatch-${option.id}-1`} />
                  <span className={`preferences-swatch-${option.id}-2`} />
                  <span className={`preferences-swatch-${option.id}-3`} />
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="preferences-group">
          <legend>Densidad de las tablas</legend>
          <div className="preferences-options">
            {DENSITY_CHOICES.map((option) => (
              <label key={option.id} className="preferences-option">
                <input
                  type="radio"
                  name="preferences-density"
                  value={option.id}
                  checked={density === option.id}
                  onChange={() => applyDensityChoice(option.id)}
                />
                <span className="preferences-option-title">{option.label}</span>
                <small>{option.detail}</small>
              </label>
            ))}
          </div>
        </fieldset>
      </section>

      <OfflineCopy />

      <section className="panel preferences-section" aria-labelledby="preferences-export">
        <h2 id="preferences-export">Exportación</h2>
        <p>
          Todas las descargas del registro en un solo lugar. Los botones de cada pantalla siguen
          donde estaban.
        </p>
        {course ? (
          <>
            <div className="preferences-export-filters">
              <label>
                Curso
                <select value={course.id} onChange={(event) => setCourseId(event.target.value)}>
                  {courses.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.code}, {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Período
                <select value={period} onChange={(event) => setPeriod(event.target.value)}>
                  {PERIODS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                  <option value="ANUAL">Año completo</option>
                </select>
              </label>
            </div>
            {error && (
              <p className="preferences-export-error" role="alert">
                {error}
              </p>
            )}
            <ul className="preferences-export-list">
              <li className="preferences-export-item">
                <div>
                  <strong>
                    Registro oficial de asistencia
                    <span className="preferences-export-format">PDF</span>
                  </strong>
                  <p>Las sesiones impartidas de {course.code}.</p>
                </div>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy !== null}
                  onClick={() =>
                    run('attendance', () =>
                      downloadFromServer(
                        registroUrl({ action: 'attendance-register-pdf', courseId: course.id }),
                        `registro-asistencia-${course.code}.pdf`,
                      ),
                    )
                  }
                >
                  <Download size={16} aria-hidden="true" />
                  {busy === 'attendance' ? 'Preparando…' : 'Descargar'}
                </button>
              </li>
              <li className="preferences-export-item">
                <div>
                  <strong>
                    Libro de calificaciones
                    <span className="preferences-export-format">Excel (CSV)</span>
                  </strong>
                  <p>
                    {yearly
                      ? 'Elige un período de P1 a P4 para descargar el libro.'
                      : `Notas de ${course.code} en ${period}.`}
                  </p>
                </div>
                <button
                  type="button"
                  className="button secondary"
                  disabled={yearly || busy !== null}
                  onClick={exportLedger}
                >
                  <Download size={16} aria-hidden="true" />
                  {busy === 'ledger' ? 'Preparando…' : 'Descargar'}
                </button>
              </li>
              <li className="preferences-export-item">
                <div>
                  <strong>
                    Reporte final a Dirección
                    <span className="preferences-export-format">PDF</span>
                  </strong>
                  <p>
                    Resumen de {course.code} {yearly ? 'del año completo' : `en ${period}`}.
                  </p>
                </div>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy !== null}
                  onClick={() =>
                    run('director', () =>
                      downloadFromServer(
                        registroUrl({ action: 'course-final-pdf', courseId: course.id, period }),
                        `reporte-direccion-${course.code}-${period}.pdf`,
                      ),
                    )
                  }
                >
                  <Download size={16} aria-hidden="true" />
                  {busy === 'director' ? 'Preparando…' : 'Descargar'}
                </button>
              </li>
              <li className="preferences-export-item">
                <div>
                  <strong>
                    Sábana anual de recuperación
                    <span className="preferences-export-format">Excel (CSV)</span>
                  </strong>
                  <p>Notas guardadas del año y recuperaciones de {course.code}.</p>
                </div>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy !== null}
                  onClick={exportRecovery}
                >
                  <Download size={16} aria-hidden="true" />
                  {busy === 'recovery' ? 'Preparando…' : 'Descargar'}
                </button>
              </li>
              <li className="preferences-export-item">
                <div>
                  <strong>
                    Lista del curso
                    <span className="preferences-export-format">JSON</span>
                  </strong>
                  <p>Número, nombre e identificador de cada estudiante de {course.code}.</p>
                </div>
                <button type="button" className="button secondary" onClick={exportRoster}>
                  <Download size={16} aria-hidden="true" /> Descargar
                </button>
              </li>
              <li className="preferences-export-item">
                <div>
                  <strong>
                    Respaldo completo
                    <span className="preferences-export-format">JSON</span>
                  </strong>
                  <p>Todos tus cursos, estudiantes, asistencia y notas.</p>
                </div>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy !== null}
                  onClick={() =>
                    run('backup', () =>
                      downloadFromServer(
                        registroUrl({ action: 'export' }),
                        'registro-docente-respaldo.json',
                      ),
                    )
                  }
                >
                  <Download size={16} aria-hidden="true" />
                  {busy === 'backup' ? 'Preparando…' : 'Descargar'}
                </button>
              </li>
            </ul>
          </>
        ) : (
          <p className="muted">Crea un curso para descargar su información.</p>
        )}
      </section>
    </div>
  );
}
