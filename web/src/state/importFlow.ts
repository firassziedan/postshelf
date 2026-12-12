import type { ImportPreview, ImportResult } from '../../../shared/types.ts';

/**
 * Where the import page is in its job. It is kept outside React, like the toasts, because the job outlives
 * the page: a preview waits for a decision while the user looks at the library, and a commit that is under
 * way finishes whether or not the page is open. Opening the import page again finds the job as it stands.
 */
export type ImportFlow =
  /** Nothing in progress. `error` is why the last try failed, `notice` something to say about how it ended. */
  | { step: 'choose'; error: string | null; notice: string | null }
  /** A ZIP is being opened in the browser to take the saved posts out of it. */
  | { step: 'reading'; name: string }
  | { step: 'uploading'; names: string[]; sent: number; total: number }
  /** The server staged the file and shows what importing it would do. `busy`: a decision is being carried out. */
  | { step: 'preview'; preview: ImportPreview; busy: null | 'committing' | 'discarding'; error: string | null }
  | { step: 'done'; result: ImportResult };

export type ImportFlowAction =
  | { type: 'reading'; name: string }
  | { type: 'uploading'; names: string[]; total: number }
  | { type: 'progress'; sent: number; total: number }
  | { type: 'previewed'; preview: ImportPreview }
  | { type: 'committing' }
  | { type: 'committed'; result: ImportResult }
  | { type: 'discarding' }
  | { type: 'discarded' }
  /** Whatever was being done failed. A preview survives it (its buttons work again); everything else is over. */
  | { type: 'failed'; message: string }
  /** The staged import is gone from the server, so the preview is of no use any more. */
  | { type: 'stale'; message: string }
  | { type: 'cancelled' }
  | { type: 'dismissError' }
  | { type: 'restart' }
  /** The page was closed: what is finished is forgotten, what is still going on is kept. */
  | { type: 'left' }
  /**
   * The dashboard locked (A14): the job is forgotten, with nothing said about it. What was under way answers into a
   * flow that has no use for it, and the lock screen says it all.
   */
  | { type: 'locked' };

const CHOOSE: ImportFlow = { step: 'choose', error: null, notice: null };
const choose = (error: string | null = null, notice: string | null = null): ImportFlow => ({ step: 'choose', error, notice });

/** The next state, or the same object when the action does not apply to the current step. */
export function reduceImportFlow(state: ImportFlow, action: ImportFlowAction): ImportFlow {
  switch (action.type) {
    case 'reading':
      return state.step === 'choose' || state.step === 'reading' ? { step: 'reading', name: action.name } : state;
    case 'uploading':
      return state.step === 'choose' || state.step === 'reading'
        ? { step: 'uploading', names: action.names, sent: 0, total: action.total }
        : state;
    case 'progress':
      return state.step === 'uploading' ? { ...state, sent: action.sent, total: action.total } : state;
    case 'previewed':
      return state.step === 'uploading' ? { step: 'preview', preview: action.preview, busy: null, error: null } : state;
    case 'committing':
    case 'discarding':
      // Only an idle preview can start something: a second click finds it busy and is refused.
      return state.step === 'preview' && state.busy === null
        ? { ...state, busy: action.type, error: null }
        : state;
    case 'committed':
      return state.step === 'preview' && state.busy === 'committing' ? { step: 'done', result: action.result } : state;
    case 'discarded':
      return state.step === 'preview' && state.busy === 'discarding'
        ? choose(null, 'Discarded. Your library was not changed.')
        : state;
    case 'failed':
      if (state.step === 'preview') return { ...state, busy: null, error: action.message };
      return state.step === 'done' ? state : choose(action.message);
    case 'stale':
      return state.step === 'preview' ? choose(action.message) : state;
    case 'cancelled':
      return state.step === 'uploading' ? choose(null, 'Upload cancelled.') : state;
    case 'dismissError':
      if (state.step === 'choose') return state.error === null ? state : { ...state, error: null };
      return state.step === 'preview' && state.error !== null ? { ...state, error: null } : state;
    case 'restart':
      return state.step === 'done' ? CHOOSE : state;
    case 'left':
      if (state.step === 'done') return CHOOSE;
      return state.step === 'choose' && (state.error !== null || state.notice !== null) ? CHOOSE : state;
    case 'locked':
      return state.step === 'choose' && state.error === null && state.notice === null ? state : CHOOSE;
  }
}

export function createImportFlow() {
  let state: ImportFlow = CHOOSE;
  const listeners = new Set<() => void>();
  return {
    /** The state; the same object until something changes. */
    getSnapshot: (): ImportFlow => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Applies the action. Returns whether it applied: false when the current step has no use for it. */
    dispatch(action: ImportFlowAction): boolean {
      const next = reduceImportFlow(state, action);
      if (next === state) return false;
      state = next;
      for (const listener of listeners) listener();
      return true;
    },
  };
}

/** The import page's job. */
export const importFlow = createImportFlow();
