'use client';

/** Último recurso, cuando el fallo quedó fuera de una pantalla concreta (`screen-boundary.tsx`). */
export default function PageError() {
  return (
    <main className="login-page">
      <div className="login-card">
        <h1>La página no terminó de cargar</h1>
        <p>
          Lo que ya guardaste está a salvo. Las marcas y las notas sin enviar siguen en este equipo.
        </p>
        <button className="button primary" type="button" onClick={() => window.location.reload()}>
          Recargar
        </button>
      </div>
    </main>
  );
}
