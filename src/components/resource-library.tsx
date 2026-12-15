'use client';

import { useMemo, useState } from 'react';
import {
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Folder,
  Image as ImageIcon,
  Link2,
  Pencil,
  Plus,
  Presentation,
  Search,
  Star,
  Trash2,
  Video,
  type LucideIcon,
} from 'lucide-react';
import { apiPost, errorText, useRemote } from '@/lib/client';
import { activityDateLabel } from '@/lib/activity-labels';
import {
  RESOURCE_KINDS,
  type Course,
  type TeachingResource,
  type TeachingResourceInput,
  type TeachingResourceKind,
} from '@/lib/model';

const KIND_ICONS: Record<TeachingResourceKind, LucideIcon> = {
  documento: FileText,
  presentacion: Presentation,
  hoja: FileSpreadsheet,
  video: Video,
  imagen: ImageIcon,
  enlace: Link2,
};
const DEFAULT_FOLDERS = [
  'Planificaciones',
  'Guías de estudio',
  'Evaluaciones y exámenes',
  'Presentaciones',
  'Material audiovisual',
  'Rúbricas',
];

function guessKind(url: string): TeachingResourceKind {
  const value = url.toLowerCase();
  if (/youtube\.com|youtu\.be|vimeo\.com|\.mp4/.test(value)) return 'video';
  if (/docs\.google\.com\/presentation|\.pptx?$/.test(value)) return 'presentacion';
  if (/docs\.google\.com\/spreadsheets|\.xlsx?$|\.csv$/.test(value)) return 'hoja';
  if (/\.(png|jpe?g|gif|webp)$/.test(value)) return 'imagen';
  if (/docs\.google\.com\/document|\.pdf$|\.docx?$/.test(value)) return 'documento';
  return 'enlace';
}

/** Solo se abren enlaces web; cualquier otro esquema se descarta por seguridad. */
function safeHref(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function emptyDraft(folder: string): TeachingResourceInput {
  return {
    courseId: null,
    title: '',
    url: '',
    kind: 'enlace',
    folder: folder === 'all' || folder === 'favorites' ? 'General' : folder,
    tags: [],
    notes: '',
    favorite: false,
  };
}

export default function ResourceLibrary({ courses }: { courses: Course[] }) {
  const remote = useRemote<TeachingResource[]>('teaching-resources');
  const [folder, setFolder] = useState('all');
  const [kind, setKind] = useState<'all' | TeachingResourceKind>('all');
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<TeachingResourceInput | null>(null);
  const [tagText, setTagText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resources = useMemo(() => remote.data ?? [], [remote.data]);
  const folders = useMemo(() => {
    const names = new Set([...DEFAULT_FOLDERS, ...resources.map((item) => item.folder)]);
    return [...names].sort((a, b) => a.localeCompare(b, 'es'));
  }, [resources]);
  const query = search.trim().toLowerCase();
  const visible = resources.filter(
    (item) =>
      (folder === 'all' || (folder === 'favorites' ? item.favorite : item.folder === folder)) &&
      (kind === 'all' || item.kind === kind) &&
      (!query ||
        item.title.toLowerCase().includes(query) ||
        item.tags.some((tag) => tag.toLowerCase().includes(query))),
  );
  const courseCode = (id: string | null) =>
    id ? (courses.find((course) => course.id === id)?.code ?? '') : '';

  async function save(input: TeachingResourceInput) {
    setBusy(true);
    setError(null);
    try {
      await apiPost<TeachingResource>('save-teaching-resource', input);
      await remote.refresh();
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: TeachingResource) {
    if (!window.confirm(`¿Quitar «${item.title}» de la biblioteca? El archivo original no se borra.`))
      return;
    setBusy(true);
    setError(null);
    try {
      await apiPost('delete-teaching-resource', { id: item.id });
      await remote.refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const edit = (item: TeachingResource) => {
    setDraft({
      id: item.id,
      courseId: item.courseId,
      title: item.title,
      url: item.url,
      kind: item.kind,
      folder: item.folder,
      tags: item.tags,
      notes: item.notes,
      favorite: item.favorite,
    });
    setTagText(item.tags.join(', '));
  };

  return (
    <div className="library-page">
      <div className="section-heading screen-heading">
        <div>
          <h1>Biblioteca de recursos</h1>
          <p className="muted">
            Guarda los enlaces de tus guías, presentaciones, videos y hojas de cálculo, ordenados
            por carpeta. Los archivos siguen en tu Drive o donde los tengas.
          </p>
        </div>
        <button
          type="button"
          className="button primary"
          onClick={() => {
            setDraft(emptyDraft(folder));
            setTagText('');
          }}
        >
          <Plus size={16} aria-hidden="true" /> Agregar recurso
        </button>
      </div>

      {error && (
        <p className="screen-error" role="alert">
          {error}
        </p>
      )}

      {draft && (
        <form
          className="panel screen-form"
          onSubmit={async (event) => {
            event.preventDefault();
            const tags = tagText
              .split(',')
              .map((tag) => tag.trim())
              .filter(Boolean)
              .slice(0, 12);
            if (await save({ ...draft, tags })) setDraft(null);
          }}
        >
          <h2>{draft.id ? 'Editar recurso' : 'Nuevo recurso'}</h2>
          <div className="screen-form-grid">
            <label className="screen-form-wide">
              Enlace
              <input
                type="url"
                required
                placeholder="https://"
                value={draft.url}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    url: event.target.value,
                    kind: draft.id ? draft.kind : guessKind(event.target.value),
                  })
                }
              />
            </label>
            <label className="screen-form-wide">
              Nombre
              <input
                required
                maxLength={200}
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </label>
            <label>
              Tipo
              <select
                value={draft.kind}
                onChange={(event) =>
                  setDraft({ ...draft, kind: event.target.value as TeachingResourceKind })
                }
              >
                {RESOURCE_KINDS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Carpeta
              <input
                list="library-folders"
                maxLength={80}
                value={draft.folder}
                onChange={(event) => setDraft({ ...draft, folder: event.target.value })}
              />
              <datalist id="library-folders">
                {folders.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </datalist>
            </label>
            <label>
              Curso
              <select
                value={draft.courseId ?? ''}
                onChange={(event) => setDraft({ ...draft, courseId: event.target.value || null })}
              >
                <option value="">Todos los cursos</option>
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.code}, {course.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Etiquetas
              <input
                placeholder="Separadas por comas"
                value={tagText}
                onChange={(event) => setTagText(event.target.value)}
              />
            </label>
            <label className="screen-form-wide">
              Notas
              <textarea
                rows={2}
                maxLength={2000}
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
              />
            </label>
          </div>
          <div className="screen-form-actions">
            <button type="button" className="button secondary" onClick={() => setDraft(null)}>
              Cancelar
            </button>
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? 'Guardando…' : 'Guardar recurso'}
            </button>
          </div>
        </form>
      )}

      <div className="library-layout">
        <nav className="panel library-folders" aria-label="Carpetas">
          <h2>Carpetas</h2>
          <ul>
            {[
              ['all', 'Todos los recursos'],
              ['favorites', 'Favoritos'],
              ...folders.map((name) => [name, name]),
            ].map(([id, label]) => (
              <li key={id}>
                <button
                  type="button"
                  aria-pressed={folder === id}
                  className="library-folder"
                  onClick={() => setFolder(id!)}
                >
                  {id === 'favorites' ? (
                    <Star size={15} aria-hidden="true" />
                  ) : (
                    <Folder size={15} aria-hidden="true" />
                  )}
                  <span>{label}</span>
                  <small>
                    {id === 'all'
                      ? resources.length
                      : id === 'favorites'
                        ? resources.filter((item) => item.favorite).length
                        : resources.filter((item) => item.folder === id).length}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <section className="library-main" aria-label="Recursos">
          <div className="library-toolbar">
            <label className="screen-search">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                placeholder="Buscar por nombre o etiqueta"
                aria-label="Buscar recursos"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <div className="screen-tabs" role="group" aria-label="Filtrar por tipo">
              <button type="button" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>
                Todos ({resources.length})
              </button>
              {RESOURCE_KINDS.map((item) => {
                const count = resources.filter((resource) => resource.kind === item.id).length;
                return count ? (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={kind === item.id}
                    onClick={() => setKind(item.id)}
                  >
                    {item.label} ({count})
                  </button>
                ) : null;
              })}
            </div>
          </div>

          {remote.loading && !remote.data ? (
            <p className="muted">Cargando biblioteca…</p>
          ) : visible.length ? (
            <ul className="library-grid">
              {visible.map((item) => {
                const Icon = KIND_ICONS[item.kind] ?? Link2;
                const href = safeHref(item.url);
                return (
                  <li key={item.id} className="panel library-card">
                    <div className={`library-thumb library-kind-${item.kind}`} aria-hidden="true">
                      <Icon size={34} />
                    </div>
                    <div className="library-card-body">
                      <strong>{item.title}</strong>
                      <div className="board-card-tags">
                        <span className="screen-chip screen-chip-soft">
                          {RESOURCE_KINDS.find((entry) => entry.id === item.kind)?.label}
                        </span>
                        {item.courseId && <span className="screen-chip">{courseCode(item.courseId)}</span>}
                        {item.tags.map((tag) => (
                          <span key={tag} className="screen-chip screen-chip-soft">
                            {tag}
                          </span>
                        ))}
                      </div>
                      <small>
                        {item.folder}, agregado el {activityDateLabel(item.createdAt.slice(0, 10))}
                      </small>
                    </div>
                    <div className="library-card-actions">
                      {href && (
                        <a className="button secondary" href={href} target="_blank" rel="noreferrer">
                          <ExternalLink size={15} aria-hidden="true" /> Abrir
                        </a>
                      )}
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={item.favorite ? 'Quitar de favoritos' : 'Marcar como favorito'}
                        aria-pressed={item.favorite}
                        disabled={busy}
                        onClick={() =>
                          save({
                            id: item.id,
                            courseId: item.courseId,
                            title: item.title,
                            url: item.url,
                            kind: item.kind,
                            folder: item.folder,
                            tags: item.tags,
                            notes: item.notes,
                            favorite: !item.favorite,
                          })
                        }
                      >
                        <Star size={16} className={item.favorite ? 'library-star-on' : undefined} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Editar ${item.title}`}
                        onClick={() => edit(item)}
                      >
                        <Pencil size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Quitar ${item.title}`}
                        disabled={busy}
                        onClick={() => remove(item)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="panel library-empty">
              <p>
                {resources.length
                  ? 'No hay recursos con estos filtros.'
                  : 'Tu biblioteca está vacía. Agrega el enlace de una guía, presentación o video para empezar.'}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
