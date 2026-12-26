import { Lock } from 'lucide-react';

/** Avisa que lo que se ve pertenece a un período cerrado y lleva a donde se reabre. */
export default function LockNotice({
  period,
  courseCode,
  onOpenClosing,
}: {
  period: string;
  courseCode: string;
  onOpenClosing: () => void;
}) {
  return (
    <div className="notice" role="status">
      <Lock size={17} aria-hidden="true" />
      <span>
        <strong>
          {period === 'ANUAL' ? 'El año' : period} está cerrado en {courseCode}.
        </strong>{' '}
        Puedes consultar lo registrado, pero no cambiarlo. Si hay que corregir algo, reabre el
        período con su motivo.
      </span>
      <button type="button" className="button secondary compact" onClick={onOpenClosing}>
        Ver el cierre
      </button>
    </div>
  );
}
