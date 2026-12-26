'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/**
 * Ventana sobre la página. El navegador se ocupa del foco: lo encierra mientras está abierta y lo
 * devuelve al botón que la abrió.
 */
export default function Modal({
  title,
  close,
  busy = false,
  children,
}: {
  title: string;
  close: () => void;
  /** Mientras trabaja no se cierra, para no perder el resultado. */
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return createPortal(
    <dialog
      className="cycle-dialog"
      aria-label={title}
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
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
