import { memo, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { SET_NAME_MAX_LENGTH } from '../config';
import { actions } from '../state/store';
import { useBooth } from '../state/useBooth';
import type { SavedSet } from '../types';
import { CheckIcon, CloseIcon, LockIcon, PencilIcon, TrashIcon } from './Icons';

type Mode =
  | { kind: 'idle' }
  | { kind: 'save' }
  | { kind: 'rename'; id: string }
  | { kind: 'delete'; id: string };

const IDLE: Mode = { kind: 'idle' };

/** Why the name in the editor was refused. */
type Invalid = 'empty' | 'duplicate' | null;

const INVALID_TEXT: Record<Exclude<Invalid, null>, string> = {
  empty: 'Escribe un nombre para el set.',
  duplicate: 'Ya existe un set con ese nombre.',
};

/** Focus targets, matched against `data-focus` once the new mode has rendered. */
const FOCUS_FIELD = 'field';
const FOCUS_SAVE = 'save';
const FOCUS_KEEP = 'keep';
const focusRename = (id: string) => `rename:${id}`;
const focusDelete = (id: string) => `delete:${id}`;

interface NameFormProps {
  value: string;
  invalid: boolean;
  submitLabel: string;
  onInput: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

function NameForm({ value, invalid, submitLabel, onInput, onSubmit, onCancel }: NameFormProps) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  const keyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <form className="nameform" onSubmit={submit} onKeyDown={keyDown}>
      <input
        className="field"
        type="text"
        data-focus={FOCUS_FIELD}
        value={value}
        onChange={(e) => onInput(e.target.value)}
        maxLength={SET_NAME_MAX_LENGTH}
        placeholder="Nombre del set"
        aria-label="Nombre del set"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? 'set-name-error' : undefined}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
      />
      <button type="submit" className="btn btn--icon" aria-label={submitLabel}>
        <CheckIcon />
      </button>
      <button type="button" className="btn btn--icon" aria-label="Cancelar" onClick={onCancel}>
        <CloseIcon />
      </button>
    </form>
  );
}

export const SetsPanel = memo(function SetsPanel() {
  const sets = useBooth((s) => s.sets);
  const activeSetId = useBooth((s) => s.activeSetId);
  const modified = useBooth((s) => s.activeSetModified);

  const [mode, setMode] = useState<Mode>(IDLE);
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState<Invalid>(null);

  const rootRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef<string | null>(null);

  // Move focus after an editor opens or closes, once the new controls exist in the DOM.
  useEffect(() => {
    const key = pendingFocus.current;
    if (key === null) return;
    pendingFocus.current = null;
    const candidates = rootRef.current?.querySelectorAll<HTMLElement>('[data-focus]');
    if (!candidates) return;
    for (const el of candidates) {
      if (el.dataset.focus !== key) continue;
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
      return;
    }
  }, [mode]);

  const go = (next: Mode, focus: string) => {
    pendingFocus.current = focus;
    setInvalid(null);
    setMode(next);
  };

  // The field is already on screen: mark it and hand the focus back from the submit button.
  const reject = (reason: Exclude<Invalid, null>) => {
    setInvalid(reason);
    rootRef.current?.querySelector<HTMLElement>(`[data-focus="${FOCUS_FIELD}"]`)?.focus();
  };

  const editDraft = (value: string) => {
    setDraft(value);
    setInvalid(null);
  };

  const openSave = () => {
    const active = sets.find((set) => set.id === activeSetId);
    setDraft(active && !active.factory ? active.name : '');
    go({ kind: 'save' }, FOCUS_FIELD);
  };

  const openRename = (set: SavedSet) => {
    setDraft(set.name);
    go({ kind: 'rename', id: set.id }, FOCUS_FIELD);
  };

  const cancel = () => {
    if (mode.kind === 'rename') go(IDLE, focusRename(mode.id));
    else if (mode.kind === 'delete') go(IDLE, focusDelete(mode.id));
    else go(IDLE, FOCUS_SAVE);
  };

  const commitSave = () => {
    if (actions.saveSet(draft) === null) {
      reject('empty');
      return;
    }
    go(IDLE, FOCUS_SAVE);
  };

  const commitRename = (id: string) => {
    if (draft.trim() === '') {
      reject('empty');
      return;
    }
    // Refused while the set still exists: the name belongs to another set.
    if (!actions.renameSet(id, draft) && sets.some((set) => set.id === id)) {
      reject('duplicate');
      return;
    }
    go(IDLE, focusRename(id));
  };

  const commitDelete = (id: string) => {
    actions.deleteSet(id);
    go(IDLE, FOCUS_SAVE);
  };

  const renderRow = (set: SavedSet) => {
    const active = set.id === activeSetId;

    if (mode.kind === 'rename' && mode.id === set.id) {
      return (
        <li key={set.id} className="set">
          <NameForm
            value={draft}
            invalid={invalid !== null}
            submitLabel="Guardar nombre"
            onInput={editDraft}
            onSubmit={() => commitRename(set.id)}
            onCancel={cancel}
          />
        </li>
      );
    }

    if (mode.kind === 'delete' && mode.id === set.id) {
      return (
        <li
          key={set.id}
          className="set set--confirm"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              cancel();
            }
          }}
        >
          <span id="set-delete-question" className="set__question">
            ¿Borrar <span className="set__question-name">{set.name}</span>?
          </span>
          <button
            type="button"
            className="btn btn--lit"
            aria-describedby="set-delete-question"
            onClick={() => commitDelete(set.id)}
          >
            Borrar
          </button>
          <button
            type="button"
            className="btn"
            aria-label="No borrar"
            aria-describedby="set-delete-question"
            data-focus={FOCUS_KEEP}
            onClick={cancel}
          >
            No
          </button>
        </li>
      );
    }

    return (
      <li key={set.id} className="set" data-active={active || undefined}>
        <button
          type="button"
          className="set__load"
          aria-current={active ? 'true' : undefined}
          onClick={() => actions.loadSet(set.id)}
        >
          <span className="led" data-lit={active || undefined} aria-hidden="true" />
          <span className="set__name">
            <span className="sr-only">Cargar set </span>
            {set.name}
          </span>
          {active && modified && (
            <span className="set__mod">
              <span aria-hidden="true">*</span>
              <span className="sr-only"> (modificado)</span>
            </span>
          )}
          {set.factory && (
            <span className="set__tag">
              <LockIcon />
              Fábrica
            </span>
          )}
        </button>
        {!set.factory && (
          <>
            <button
              type="button"
              className="btn btn--icon"
              aria-label={`Renombrar ${set.name}`}
              data-focus={focusRename(set.id)}
              onClick={() => openRename(set)}
            >
              <PencilIcon />
            </button>
            <button
              type="button"
              className="btn btn--icon"
              aria-label={`Borrar ${set.name}`}
              data-focus={focusDelete(set.id)}
              onClick={() => go({ kind: 'delete', id: set.id }, FOCUS_KEEP)}
            >
              <TrashIcon />
            </button>
          </>
        )}
      </li>
    );
  };

  return (
    <section ref={rootRef} className="panel plate sets" aria-labelledby="sets-title">
      <header className="panel__head">
        <h2 id="sets-title" className="panel__title">
          Sets
        </h2>
        <span className="panel__count" aria-hidden="true">
          {String(sets.length).padStart(2, '0')}
        </span>
      </header>

      <ul className="sets__list">{sets.map(renderRow)}</ul>

      {mode.kind === 'save' ? (
        <NameForm
          value={draft}
          invalid={invalid !== null}
          submitLabel="Guardar set"
          onInput={editDraft}
          onSubmit={commitSave}
          onCancel={cancel}
        />
      ) : (
        <button type="button" className="btn btn--wide" data-focus={FOCUS_SAVE} onClick={openSave}>
          Guardar set
        </button>
      )}

      {invalid !== null && (
        <p id="set-name-error" className="panel__note panel__note--warn" role="alert">
          {INVALID_TEXT[invalid]}
        </p>
      )}
      {mode.kind === 'save' && invalid === null && (
        <p className="panel__note">Si ya tienes un set con ese nombre, se sobrescribe.</p>
      )}
    </section>
  );
});
