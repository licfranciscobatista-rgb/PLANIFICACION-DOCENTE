'use client';

import { useId, useState } from 'react';
import {
  CircleHelp,
  FileCheck2,
  FileUp,
  FileWarning,
  LoaderCircle,
  ShieldAlert,
} from 'lucide-react';
import { errorText } from '@/lib/client';
import type { DocumentVerification } from '@/lib/model';

const moment = (value: string) =>
  new Date(value).toLocaleString('es-DO', {
    timeZone: 'America/Santo_Domingo',
    dateStyle: 'long',
    timeStyle: 'short',
  });

const RESULT = {
  authentic: {
    icon: FileCheck2,
    title: 'El acta es auténtica',
    text: 'Su contenido es igual al que emitió el sistema.',
  },
  altered: {
    icon: FileWarning,
    title: 'El acta fue modificada',
    text: 'El sistema emitió un acta con este identificador, pero su contenido es distinto.',
  },
  unknown: {
    icon: CircleHelp,
    title: 'No coincide con ninguna acta',
    text: 'No fue emitida por este sistema, fue modificada o pertenece a un registro que no puedes consultar. Si te la entregó un docente, pídele acceso a su registro para ver qué cambió.',
  },
  damaged: {
    icon: ShieldAlert,
    title: 'El original guardado está dañado',
    text: 'La copia del sistema no supera su propia comprobación. No uses ninguna de las dos hasta que el administrador la revise.',
  },
  restored: {
    icon: CircleHelp,
    title: 'Coincide con una copia restaurada',
    text: 'Es igual a un acta recuperada de un respaldo, pero no se puede confirmar que sea la que emitió el sistema. Compárala con la copia firmada en papel.',
  },
  unverifiable: {
    icon: ShieldAlert,
    title: 'No se pudo comprobar la firma',
    text: 'Falta la clave con la que el servidor firmó esta acta. Avisa al administrador.',
  },
} as const;

/** Comprueba un acta .md descargada. Lo usan el docente y Supervisión, cada uno con su ruta. */
export default function DocumentVerifier({
  verify,
}: {
  verify: (content: string) => Promise<DocumentVerification>;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<DocumentVerification | null>(null);

  async function check(content: string) {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setResult(await verify(content));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  async function pick(file: File | undefined) {
    if (!file) return;
    setFileName(file.name);
    setText('');
    if (file.size > 1_000_000) {
      setResult(null);
      setError('Ese archivo es demasiado grande para ser un acta.');
      return;
    }
    await check(await file.text());
  }

  const view = result && RESULT[result.status];
  return (
    <div className="verifier">
      <label className="verifier-drop" htmlFor={`${id}-file`}>
        <FileUp size={20} aria-hidden="true" />
        <span>
          <strong>Elegir el archivo .md</strong>
          <small>{fileName || 'El que se descargó al cerrar el período o el año.'}</small>
        </span>
        <input
          id={`${id}-file`}
          type="file"
          accept=".md,text/markdown,text/plain"
          disabled={busy}
          onChange={(event) => {
            void pick(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </label>
      <details className="verifier-paste">
        <summary>Pegar el contenido en su lugar</summary>
        <label htmlFor={`${id}-text`}>Contenido completo del acta</label>
        <textarea
          id={`${id}-text`}
          rows={6}
          value={text}
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
        />
        <button
          type="button"
          className="button secondary"
          disabled={busy || !text.trim()}
          onClick={() => {
            setFileName('');
            void check(text);
          }}
        >
          Verificar el texto pegado
        </button>
      </details>
      {busy && (
        <p role="status" className="verifier-busy">
          <LoaderCircle size={16} className="spin" aria-hidden="true" /> Comparando con el original…
        </p>
      )}
      {error && (
        <p role="alert" className="notice warning">
          {error}
        </p>
      )}
      {result && view && (
        <section className={`verifier-result is-${result.status}`} role="status">
          <h3>
            <view.icon size={20} aria-hidden="true" /> {view.title}
          </h3>
          <p>{view.text}</p>
          {result.reformatted && (
            <p>
              Algún programa cambió los saltos de línea o la codificación del archivo. Los datos son
              los mismos.
            </p>
          )}
          {result.supersededBy && (
            <p className="verifier-superseded">
              <strong>Ya no es la versión vigente.</strong> El cierre se rectificó: la versión{' '}
              {result.supersededBy.version} se emitió el {moment(result.supersededBy.closedAt)}.
            </p>
          )}
          {result.document && (
            <dl>
              <div>
                <dt>Curso</dt>
                <dd>
                  {result.document.courseCode} · {result.document.courseName}
                </dd>
              </div>
              <div>
                <dt>Cierre</dt>
                <dd>
                  {result.document.period === 'RESPALDO'
                    ? 'Respaldo preventivo'
                    : result.document.period}{' '}
                  · {result.document.schoolYear} · versión {result.document.version}
                </dd>
              </div>
              <div>
                <dt>Emitida</dt>
                <dd>{moment(result.document.closedAt)}</dd>
              </div>
              <div>
                <dt>Comprobación</dt>
                <dd>
                  {result.document.signed
                    ? 'Huella SHA-256 y firma del servidor'
                    : 'Huella SHA-256, sin firma del servidor'}
                </dd>
              </div>
            </dl>
          )}
          {result.changeCount > 0 && (
            <div className="verifier-changes">
              <h4>
                {result.changeCount === 1
                  ? '1 línea distinta'
                  : `${result.changeCount} líneas distintas`}
              </h4>
              <ul>
                {result.changes.map((change, index) => (
                  <li key={index}>
                    <span>Línea {change.line}</span>
                    <p>
                      <b>Original</b>
                      <code>{change.original ?? 'No existía'}</code>
                    </p>
                    <p>
                      <b>Recibida</b>
                      <code>{change.received ?? 'Fue eliminada'}</code>
                    </p>
                  </li>
                ))}
              </ul>
              {result.changeCount > result.changes.length && (
                <p>Se muestran las primeras {result.changes.length}.</p>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
