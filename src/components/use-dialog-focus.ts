import { useEffect, useLayoutEffect, useRef } from 'react';

const CONTROLS =
  'a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]';

/** Los controles a los que se llega con Tab, en orden. */
function reachable(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(CONTROLS)].filter((element) => {
    if (element.tabIndex < 0 || element.matches(':disabled')) return false;
    if (!element.checkVisibility({ visibilityProperty: true })) return false;
    if (!(element instanceof HTMLInputElement) || element.type !== 'radio' || !element.name)
      return true;
    // De un grupo de opciones, Tab solo visita la elegida; si no hay ninguna, la primera.
    const group = [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter(
      (radio) => radio.name === element.name && radio.form === element.form,
    );
    return element === (group.find((radio) => radio.checked) ?? group[0]);
  });
}

/**
 * Teclado de una ventana con `role="dialog"`: el foco entra al abrirla, Tab da la vuelta sin salir,
 * Escape la cierra y al cerrarse el foco vuelve al botón que la abrió. La ventana necesita
 * `tabIndex={-1}` para recibir el foco.
 */
export function useDialogFocus<T extends HTMLElement>(close: () => void, busy: boolean) {
  const dialog = useRef<T>(null);
  const latest = useRef({ close, busy });
  useEffect(() => {
    latest.current = { close, busy };
  });
  useLayoutEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.focus({ preventScroll: true });

    let tabbing = false;
    const onKey = (event: KeyboardEvent) => {
      const active = document.activeElement;
      // Otra ventana abierta encima atiende su propio teclado.
      const owner = active?.closest('[role="dialog"], dialog');
      if (event.defaultPrevented || (owner && owner !== element)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!latest.current.busy) latest.current.close();
        return;
      }
      tabbing = event.key === 'Tab';
      if (!tabbing) return;
      const controls = reachable(element);
      const first = controls[0];
      const last = controls.at(-1);
      const outside = !active || !element.contains(active);
      let target: HTMLElement | undefined;
      if (!first || !last) target = element;
      else if (event.shiftKey && (outside || active === element || active === first)) target = last;
      else if (!event.shiftKey && (outside || active === last)) target = first;
      if (!target) return;
      event.preventDefault();
      target.focus();
    };
    // En un campo de varias líneas el navegador solo asegura que se vea el cursor. Con el ratón no se
    // mueve nada: la página se correría en mitad de un clic.
    const onPointer = () => {
      tabbing = false;
    };
    const onFocus = (event: FocusEvent) => {
      if (tabbing) (event.target as HTMLElement).scrollIntoView({ block: 'nearest' });
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer, true);
    element.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer, true);
      element.removeEventListener('focusin', onFocus);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return dialog;
}
