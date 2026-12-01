import { actions } from '../state/store';
import { useBooth } from '../state/useBooth';
import { CloseIcon } from './Icons';

export function ErrorMessage() {
  const error = useBooth((s) => s.error);
  if (error === null) return null;

  return (
    <div className="alert" role="alert">
      <span className="alert__mark" aria-hidden="true">
        !
      </span>
      <p className="alert__text">{error}</p>
      <button
        type="button"
        className="btn btn--icon"
        aria-label="Cerrar aviso"
        onClick={() => actions.clearError()}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
