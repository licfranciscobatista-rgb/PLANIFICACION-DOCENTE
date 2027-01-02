'use client';

import { Component, type ReactNode } from 'react';
import { CloudOff } from 'lucide-react';

type Failure = 'missing' | 'error';
/** El archivo de la pantalla no llegó, o su versión ya no existe en el servidor. */
const MISSING = /load chunk|ChunkLoadError|dynamically imported module|CSS chunk/i;

/**
 * Si una pantalla no se puede mostrar, el resto de la página sigue en pie. Pasa con las que se cargan
 * aparte: sin internet no llegan, y al publicar una versión nueva su archivo anterior desaparece.
 */
export default class ScreenBoundary extends Component<
  { children: ReactNode; className?: string },
  { failed: Failure | null; unreachable: boolean }
> {
  override state = { failed: null as Failure | null, unreachable: false };

  static getDerivedStateFromError(error: unknown) {
    const failed: Failure = MISSING.test(`${(error as Error)?.name} ${error}`)
      ? 'missing'
      : 'error';
    return { failed };
  }

  /** Un archivo que falló no se vuelve a pedir: hace falta recargar, y para eso debe haber red. */
  private retry = async () => {
    if (this.state.failed === 'error') return this.setState({ failed: null });
    const reachable = await fetch('/sw.js', { cache: 'no-store' }).then(
      (response) => response.ok,
      () => false,
    );
    if (reachable) window.location.reload();
    else this.setState({ unreachable: true });
  };

  override render() {
    const { className } = this.props;
    const content = this.state.failed ? this.notice() : this.props.children;
    return className ? <div className={className}>{content}</div> : content;
  }

  private notice() {
    const { failed, unreachable } = this.state;
    return (
      <div className="empty-state" role="alert">
        <CloudOff size={28} aria-hidden="true" />
        <h2>
          {failed === 'missing'
            ? 'Esta parte no terminó de cargar'
            : 'Esta parte no se pudo mostrar'}
        </h2>
        <p>
          {failed === 'missing'
            ? 'Necesita internet la primera vez que se abre en este equipo. Lo demás sigue funcionando.'
            : 'El resto del registro sigue funcionando. Si se repite, avisa qué estabas abriendo.'}
        </p>
        {unreachable && <p>Todavía no hay conexión.</p>}
        <button type="button" className="button secondary" onClick={() => void this.retry()}>
          Volver a intentar
        </button>
      </div>
    );
  }
}
