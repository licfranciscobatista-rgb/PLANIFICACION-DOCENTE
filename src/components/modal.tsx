'use client';

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/**
 * Abre un `<dialog>` como ventana. El navegador encierra el foco y, al cerrarla, lo devuelve al botón
 * que la abrió; por eso se cierra antes de que React la retire de la página.
 */
function useDialog(close: () => void, busy: boolean, closesOutside: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    const element = ref.current!;
    // Cancelar el selector de archivos también avisa aquí: solo cuenta el aviso de la ventana.
    const onCancel = (event: Event) => {
      if (event.target !== element) return;
      event.preventDefault();
      if (!busy) close();
    };
    // Fuera del recuadro solo queda el fondo, que pertenece a la propia ventana.
    const onClick = (event: MouseEvent) => {
      if (closesOutside && !busy && event.target === element) close();
    };
    element.addEventListener('cancel', onCancel);
    element.addEventListener('click', onClick);
    return () => {
      element.removeEventListener('cancel', onCancel);
      element.removeEventListener('click', onClick);
    };
  });
  return ref;
}

/** Ventana con su propio diseño. Se cierra con Escape o pulsando fuera. */
export function Popup({
  className,
  label,
  close,
  busy = false,
  children,
}: {
  className: string;
  label: string;
  close: () => void;
  /** Mientras trabaja no se cierra, para no perder el resultado. */
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useDialog(close, busy, true);
  return createPortal(
    <dialog className={`popup ${className}`} aria-label={label} ref={ref}>
      {children}
    </dialog>,
    document.body,
  );
}

/** Ventana de formulario, con su título y su botón de cerrar. */
export default function Modal({
  title,
  close,
  busy = false,
  children,
}: {
  title: string;
  close: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useDialog(close, busy, false);
  return createPortal(
    <dialog className="cycle-dialog" aria-label={title} ref={ref}>
      <div className="cycle-row">
        <h2>{title}</h2>
        <button
          type="button"
          className="button secondary compact"
          disabled={busy}
          onClick={close}
          aria-label="Cerrar ventana"
        >
          <X size={17} />
        </button>
      </div>
      {children}
    </dialog>,
    document.body,
  );
}
