'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { BookOpen, Building2, Check, LoaderCircle, Save, UserRound } from 'lucide-react';
import type { TeacherProfile } from '@/lib/model';
import { apiPost, errorText } from '@/lib/client';

export default function TeacherProfilePanel({
  profile,
  fallbackName,
  onChange,
}: {
  profile: TeacherProfile;
  fallbackName: string;
  onChange: () => void;
}) {
  const [draft, setDraft] = useState(profile);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(
    () => setDraft({ ...profile, fullName: profile.fullName || fallbackName }),
    [profile, fallbackName],
  );
  const dirty =
    draft.fullName !== profile.fullName ||
    draft.schoolName !== profile.schoolName ||
    draft.subject !== profile.subject ||
    draft.educationLevel !== profile.educationLevel ||
    (draft.regional ?? '') !== (profile.regional ?? '') ||
    (draft.district ?? '') !== (profile.district ?? '') ||
    (draft.schoolCode ?? '') !== (profile.schoolCode ?? '') ||
    (draft.shift ?? '') !== (profile.shift ?? '');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const saved = await apiPost<TeacherProfile>('teacher-profile', {
        revision: profile.revision,
        profile: {
          fullName: draft.fullName,
          schoolName: draft.schoolName,
          subject: draft.subject,
          educationLevel: draft.educationLevel,
          regional: draft.regional ?? '',
          district: draft.district ?? '',
          schoolCode: draft.schoolCode ?? '',
          shift: draft.shift ?? '',
        },
      });
      setDraft(saved);
      setMessage('Datos del docente guardados. Los informes usarán estos datos.');
      onChange();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="teacher-profile-page" aria-labelledby="teacher-profile-title">
      <header className="section-heading">
        <div>
          <p className="eyebrow">Configuración del docente</p>
          <h1 id="teacher-profile-title">
            <UserRound size={22} /> Perfil docente
          </h1>
          <p className="muted">
            Define los datos que identifican tu registro y aparecen en los reportes oficiales.
          </p>
        </div>
      </header>
      <form className="panel teacher-profile-form" onSubmit={(event) => void save(event)}>
        <div className="teacher-profile-card-heading">
          <span className="account-card-icon">
            <Building2 size={19} />
          </span>
          <div>
            <h2>Datos del centro y de la docencia</h2>
            <p className="muted">
              Se guardan en tu cuenta y se usan al generar el registro mensual.
            </p>
          </div>
        </div>
        <div className="teacher-profile-fields">
          <label>
            Nombre del docente
            <input
              autoComplete="name"
              required
              maxLength={160}
              value={draft.fullName}
              onChange={(event) =>
                setDraft((value) => ({ ...value, fullName: event.target.value }))
              }
              placeholder="Nombre que aparecerá en los informes"
            />
          </label>
          <label>
            Centro educativo
            <input
              maxLength={180}
              value={draft.schoolName}
              onChange={(event) =>
                setDraft((value) => ({ ...value, schoolName: event.target.value }))
              }
              placeholder="Nombre del centro"
            />
          </label>
          <label>
            <span>
              <BookOpen size={14} /> Materia o área
            </span>
            <input
              maxLength={120}
              value={draft.subject}
              onChange={(event) => setDraft((value) => ({ ...value, subject: event.target.value }))}
              placeholder="Ej.: Matemática, Ciencias Sociales"
            />
          </label>
          <label>
            Nivel o grado por defecto
            <input
              maxLength={120}
              value={draft.educationLevel}
              onChange={(event) =>
                setDraft((value) => ({ ...value, educationLevel: event.target.value }))
              }
              placeholder="Ej.: Primaria y Secundaria (cada curso define su nivel)"
            />
          </label>
          <label>
            Regional Educativa
            <input
              maxLength={60}
              value={draft.regional ?? ''}
              onChange={(event) =>
                setDraft((value) => ({ ...value, regional: event.target.value }))
              }
              placeholder="Ej.: 15 · Santo Domingo III"
            />
          </label>
          <label>
            Distrito Educativo
            <input
              maxLength={60}
              value={draft.district ?? ''}
              onChange={(event) =>
                setDraft((value) => ({ ...value, district: event.target.value }))
              }
              placeholder="Ej.: 15-03"
            />
          </label>
          <label>
            Código del centro
            <input
              maxLength={60}
              value={draft.schoolCode ?? ''}
              onChange={(event) =>
                setDraft((value) => ({ ...value, schoolCode: event.target.value }))
              }
              placeholder="Ej.: 01234567"
            />
          </label>
          <label>
            Tanda habitual
            <input
              maxLength={60}
              value={draft.shift ?? ''}
              onChange={(event) => setDraft((value) => ({ ...value, shift: event.target.value }))}
              placeholder="Ej.: Jornada Escolar Extendida"
            />
          </label>
        </div>
        <div className="teacher-school-year">
          <div>
            <p className="eyebrow">Ciclo del registro</p>
            <strong>{draft.schoolYear.replace('-', '–')}</strong>
            <p>El ciclo actual se imprime en los documentos.</p>
          </div>
          <span className="pill">Activo</span>
        </div>
        <div className="notice teacher-profile-cycle-note">
          Este registro todavía guarda los cursos y sus historiales en un solo ciclo. Para cambiar
          de año sin mezclar listas, asistencia y calificaciones, hace falta primero crear el
          archivo de ciclos escolares.
        </div>
        {error && (
          <div className="notice warning" role="alert">
            {error}
          </div>
        )}
        {message && (
          <div className="notice success" role="status">
            <Check size={16} />
            {message}
          </div>
        )}
        <footer className="teacher-profile-footer">
          <span className="muted">El correo y la contraseña se administran desde tu cuenta.</span>
          <button className="button primary" type="submit" disabled={busy || !dirty}>
            {busy ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />} Guardar perfil
          </button>
        </footer>
      </form>
    </section>
  );
}
