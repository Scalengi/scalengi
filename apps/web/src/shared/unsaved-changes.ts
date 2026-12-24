import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { RefObject } from "react";

/**
 * Unsaved changes (docs/ux/settings-audit.md): save on demand, and one
 * question before changes are lost.
 *
 * A page or a form registers what it holds: whether something changed (`dirty`),
 * how to save it (`save`, resolving `true` once saved) and how to forget it
 * (`discard`). Everything else follows:
 * - the page bar (`PageBar`) shows « Enregistrer » and « Annuler » only while a card
 *   of its page changed, and saves or restores all of them at once;
 * - a side panel (`DetailPanel`, `EditPanel`) shows its own buttons only once its
 *   item changed, and asks before closing;
 * - leaving (hash change: tab, menu entry, browser back) asks « Voulez-vous
 *   enregistrer vos modifications ? » — Enregistrer / Ne pas enregistrer / Annuler —
 *   through the one dialog of the shell (`UnsavedChangesDialog`); a reload or a
 *   closed tab gets the browser's own `beforeunload` question.
 *
 * Scopes: `UnsavedScope` (provided by `SettingsSurface` as a "page" and by
 * `DetailPanel` as a "panel") groups the entries registered under it, so a page
 * bar saves its cards and not the panel beside them, and closing a panel only asks
 * about that panel. Navigation asks about every entry.
 *
 * Plugging a form in (for instance the inventory object form, which
 * exposes `dirty`):
 *
 * ```tsx
 * // A <form> with a submit handler and a useMutation: the simplest.
 * const form = useRef<HTMLFormElement>(null);
 * useSavableForm({ form, busy: mutation.busy, error: mutation.error, dirty,
 *   discard: () => setDraft(initial) });
 * <form ref={form} onSubmit={…}>…</form>
 *
 * // Anything else: give the save itself.
 * useUnsavedChanges({ dirty, save: async () => { await persist(); return true; },
 *   discard: reset });
 * ```
 *
 * Inside a `DetailPanel` the entry belongs to that panel automatically. To guard an
 * action that would drop the changes without navigating (switching an inner tab,
 * opening another item kept in local state), wrap it: `void
 * confirmLeave(scope).then((ok) => ok && act())`, `scope` from `useUnsavedScope()`.
 */

export type UnsavedAnswer = "save" | "discard" | "stay";

export type UnsavedChanges = {
  /** Something changed and is not saved yet. */
  readonly dirty: boolean;
  /** Saves; `true` once saved, `false` keeps the user where they are (invalid or failed). */
  readonly save: () => Promise<boolean>;
  /** Forgets the changes and shows the saved values again. */
  readonly discard: () => void;
  /**
   * Changes that save themselves (the diagram editor): waited for before any question,
   * which is asked only if some are still not saved. `false`: one was refused, the page
   * says why, so the user stays.
   */
  readonly settle?: () => Promise<boolean>;
};

type Entry = UnsavedChanges & {
  /** Scopes from the outermost to the innermost. */
  readonly path: readonly string[];
};

export type UnsavedScopeValue = {
  readonly id: string;
  readonly kind: "page" | "panel";
  readonly path: readonly string[];
};

const entries = new Map<number, Entry>();
const listeners = new Set<() => void>();
let nextId = 1;
let pendingQuestion: {
  readonly promise: Promise<UnsavedAnswer>;
  readonly resolve: (answer: UnsavedAnswer) => void;
} | null = null;
let questionHost = false;

function emit() {
  for (const listener of listeners) listener();
}

/** Subscribes to any change of the registered entries or of the question. */
export function subscribeUnsaved(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const inScope = (entry: Entry, scope: string | undefined) =>
  scope === undefined || entry.path.includes(scope);

function dirtyEntries(scope?: string, exact = false) {
  return [...entries].filter(
    ([, entry]) =>
      entry.dirty &&
      (exact
        ? entry.path[entry.path.length - 1] === scope
        : inScope(entry, scope)),
  );
}

/**
 * Saved or discarded: clean at once, so that a navigation that follows in the same
 * task is not asked about it again before the component re-renders.
 */
function markClean(id: number) {
  const entry = entries.get(id);
  if (entry?.dirty) entries.set(id, { ...entry, dirty: false });
}

/**
 * Registers changes; returns the functions that update and remove them. Prefer the
 * hooks below in components.
 */
export function registerUnsaved(
  changes: UnsavedChanges,
  path: readonly string[] = [],
) {
  const id = nextId++;
  entries.set(id, { ...changes, path });
  emit();
  return {
    update(next: UnsavedChanges) {
      const previous = entries.get(id);
      entries.set(id, { ...next, path });
      if (previous?.dirty !== next.dirty) emit();
    },
    remove() {
      if (entries.delete(id)) emit();
    },
    /** Forgets these changes only (an explicit « Annuler »). */
    discard() {
      entries.get(id)?.discard();
      markClean(id);
      emit();
    },
  };
}

/** Whether something changed in the scope (`exact`: registered right under it), or anywhere. */
export function hasUnsavedChanges(scope?: string, exact = false) {
  return dirtyEntries(scope, exact).length > 0;
}

/** Saves every changed entry of the scope in turn; stops at the first that cannot. */
export async function saveUnsaved(scope?: string, exact = false) {
  try {
    for (const [id, entry] of dirtyEntries(scope, exact)) {
      if (!(await entry.save())) return false;
      markClean(id);
    }
    return true;
  } finally {
    emit();
  }
}

/** Forgets every change of the scope. */
export function discardUnsaved(scope?: string, exact = false) {
  for (const [id, entry] of dirtyEntries(scope, exact)) {
    entry.discard();
    markClean(id);
  }
  emit();
}

/** The question waiting for an answer, for the dialog of the shell. */
export function currentQuestion() {
  return pendingQuestion !== null;
}

/** Asks « Voulez-vous enregistrer vos modifications ? »; one question at a time. */
export function askToSave(): Promise<UnsavedAnswer> {
  // Without the dialog of the shell nobody can answer: stay, never lose anything.
  if (!questionHost) return Promise.resolve("stay");
  if (pendingQuestion) return pendingQuestion.promise;
  let resolve: (answer: UnsavedAnswer) => void = () => undefined;
  const promise = new Promise<UnsavedAnswer>((done) => {
    resolve = done;
  });
  pendingQuestion = { promise, resolve };
  emit();
  return promise;
}

/** Called by the dialog with the chosen button (Escape and closing mean "stay"). */
export function answerQuestion(answer: UnsavedAnswer) {
  const question = pendingQuestion;
  if (!question) return;
  pendingQuestion = null;
  emit();
  question.resolve(answer);
}

/**
 * Before leaving the scope (or the page): `true` when nothing changed, or once the
 * changes are saved or discarded as the user chose; `false` to stay.
 */
export async function confirmLeave(scope?: string) {
  const settling = dirtyEntries(scope).flatMap(([, entry]) =>
    entry.settle ? [entry.settle()] : [],
  );
  if (settling.length && (await Promise.all(settling)).includes(false))
    return false;
  if (!hasUnsavedChanges(scope)) return true;
  const answer = await askToSave();
  if (answer === "stay") return false;
  if (answer === "save") return saveUnsaved(scope);
  discardUnsaved(scope);
  return true;
}

/** A text still being typed on the canvas is a change only once it loses the focus. */
function endCanvasTyping() {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    active.closest("[data-scalengi-package]")
  )
    active.blur();
}

let bypass = false;
/**
 * Watches hash navigation and the browser's unload while the dialog host is
 * mounted. A hash change with unsaved changes is put back, the question asked, and
 * the navigation replayed once the changes are saved or discarded.
 */
export function installUnsavedGuard(target: Window = window) {
  questionHost = true;
  let current = target.location.href;
  const onHashChange = (event: Event) => {
    const next = target.location.href;
    if (!bypass && next !== current) endCanvasTyping();
    if (bypass || next === current || !hasUnsavedChanges()) {
      current = next;
      return;
    }
    // Capture phase: the application's own listeners never see this change.
    event.stopImmediatePropagation();
    const previous = current;
    target.history.replaceState(target.history.state, "", previous);
    void confirmLeave().then((leave) => {
      if (!leave) return;
      target.history.replaceState(target.history.state, "", next);
      current = next;
      bypass = true;
      try {
        target.dispatchEvent(
          new HashChangeEvent("hashchange", { oldURL: previous, newURL: next }),
        );
      } finally {
        bypass = false;
      }
    });
  };
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    endCanvasTyping();
    if (!hasUnsavedChanges()) return;
    event.preventDefault();
    // Older browsers only ask when a value is set.
    event.returnValue = "";
  };
  target.addEventListener("hashchange", onHashChange, true);
  target.addEventListener("beforeunload", onBeforeUnload);
  return () => {
    questionHost = false;
    target.removeEventListener("hashchange", onHashChange, true);
    target.removeEventListener("beforeunload", onBeforeUnload);
    answerQuestion("stay");
  };
}

/** Test helper: forgets every entry and question. */
export function resetUnsavedForTests() {
  entries.clear();
  pendingQuestion = null;
  questionHost = false;
  bypass = false;
  emit();
}

const ScopeContext = createContext<UnsavedScopeValue | null>(null);
export const UnsavedScopeProvider = ScopeContext.Provider;

/** The innermost scope (page or panel), or null outside of any. */
export function useUnsavedScope() {
  return useContext(ScopeContext);
}

/** A new scope under the current one, for `UnsavedScopeProvider`. */
export function useNewUnsavedScope(kind: UnsavedScopeValue["kind"]) {
  const parent = useContext(ScopeContext);
  const id = useId();
  return useMemo<UnsavedScopeValue>(
    () => ({ id, kind, path: [...(parent?.path ?? []), id] }),
    [id, kind, parent],
  );
}

/** Whether entries of the scope changed (`exact`: registered right under it). */
export function useHasUnsavedChanges(scope?: string, exact = false) {
  return useSyncExternalStore(
    subscribeUnsaved,
    () => hasUnsavedChanges(scope, exact),
    () => false,
  );
}

/**
 * Registers the changes of a component under the current scope while it is
 * mounted. Returns `discard`, for its own « Annuler »: it forgets the changes and
 * marks them clean at once.
 */
export function useUnsavedChanges(changes: UnsavedChanges) {
  const scope = useContext(ScopeContext);
  const latest = useRef(changes);
  latest.current = changes;
  const handle = useRef<ReturnType<typeof registerUnsaved> | null>(null);
  const path = scope?.path;
  useEffect(() => {
    const registered = registerUnsaved(
      {
        dirty: latest.current.dirty,
        save: () => latest.current.save(),
        discard: () => latest.current.discard(),
      },
      path,
    );
    handle.current = registered;
    return () => {
      handle.current = null;
      registered.remove();
    };
  }, [path]);
  const discard = useCallback(() => {
    if (handle.current) handle.current.discard();
    else latest.current.discard();
  }, []);
  // Every render: the component's own state wins over a clean mark that its
  // discard did not follow (a form that keeps its values until it closes).
  useEffect(() => {
    handle.current?.update({
      dirty: latest.current.dirty,
      save: () => latest.current.save(),
      discard: () => latest.current.discard(),
    });
  });
  return { discard };
}

/**
 * A field of the form changed; cleared by a successful save. It listens to the
 * native `input` and `change` events: after a native reset React would not report
 * a value typed again identical to the one before.
 *
 * On the document, above the root where React listens: set from the form itself, the
 * state would render before React reads the event, and a render already waiting (data
 * that just arrived) would put the old value back and lose what was typed.
 */
export function useChangeTracking(
  form: RefObject<HTMLFormElement | null>,
  busy: boolean,
  error: unknown,
  enabled = true,
) {
  const [value, setValue] = useState(false);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && error == null) setValue(false);
    wasBusy.current = busy;
  }, [busy, error]);
  useEffect(() => {
    if (!enabled) return;
    const changed = (event: Event) => {
      if (event.target instanceof Node && form.current?.contains(event.target))
        setValue(true);
    };
    document.addEventListener("input", changed);
    document.addEventListener("change", changed);
    return () => {
      document.removeEventListener("input", changed);
      document.removeEventListener("change", changed);
    };
  }, [form, enabled]);
  const clear = useCallback(() => setValue(false), []);
  return { value, clear };
}

/**
 * The changes of a `<form>` whose submit handler runs a mutation: saving submits the
 * form (after the browser's own validation) and resolves once `busy` went back to
 * false, `true` without error.
 */
export function useSavableForm({
  form,
  busy,
  error,
  dirty,
  discard,
}: {
  form: RefObject<HTMLFormElement | null>;
  busy: boolean;
  error: unknown;
  dirty: boolean;
  discard: () => void;
}) {
  const pending = useRef<{
    resolve: (saved: boolean) => void;
    started: boolean;
  } | null>(null);
  useEffect(() => {
    const waiting = pending.current;
    if (!waiting) return;
    if (busy) waiting.started = true;
    else if (waiting.started) {
      pending.current = null;
      waiting.resolve(error == null);
    }
  }, [busy, error]);
  const save = useCallback(() => {
    const element = form.current;
    if (!element || !element.reportValidity()) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const waiting = { resolve, started: false };
      pending.current = waiting;
      element.requestSubmit();
      // A submit that sent nothing never becomes busy: nothing was left to save.
      setTimeout(() => {
        if (pending.current === waiting && !waiting.started) {
          pending.current = null;
          resolve(true);
        }
      }, 400);
    });
  }, [form]);
  // A save that succeeded leaves the form clean until a field changes again: its own
  // follow-up (closing, opening what it created) never asks, even when the navigation
  // lands after the render that ends the save.
  const saved = useRef(false);
  const wasBusy = useRef(busy);
  if (wasBusy.current && !busy && error == null) saved.current = true;
  wasBusy.current = busy;
  if (!dirty) saved.current = false;
  useEffect(() => {
    const element = form.current;
    if (!element) return;
    const changed = () => {
      saved.current = false;
    };
    element.addEventListener("input", changed);
    element.addEventListener("change", changed);
    return () => {
      element.removeEventListener("input", changed);
      element.removeEventListener("change", changed);
    };
  }, [form]);
  // While it saves, the form's own follow-up (opening what it created) never asks.
  return useUnsavedChanges({
    dirty: dirty && !busy && !saved.current,
    save,
    discard,
  });
}
