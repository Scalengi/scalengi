import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button, Modal } from "./ui.js";
import { useI18n } from "./i18n/public.js";
import {
  answerQuestion,
  currentQuestion,
  installUnsavedGuard,
  subscribeUnsaved,
} from "./unsaved-changes.js";

/**
 * The one question before unsaved changes are lost (see
 * unsaved-changes.ts). Mounted once by the shell: it guards hash navigation and the
 * browser's unload, and asks Enregistrer / Ne pas enregistrer / Annuler. The native
 * modal dialog keeps the focus inside; Escape and the close button mean "stay".
 */
export function UnsavedChangesHost() {
  useEffect(() => installUnsavedGuard(), []);
  const asking = useSyncExternalStore(
    subscribeUnsaved,
    currentQuestion,
    () => false,
  );
  return asking ? <UnsavedChangesDialog /> : null;
}

function UnsavedChangesDialog() {
  const { t } = useI18n();
  const save = useRef<HTMLButtonElement>(null);
  // After the dialog opened (the parent's effect runs first): the safe choice first.
  useEffect(() => {
    save.current?.focus();
    // Tab and Shift+Tab cycle inside the dialog instead of reaching the browser.
    const dialog = save.current?.closest("dialog");
    if (!dialog) return;
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = [
        ...dialog.querySelectorAll<HTMLElement>("button:not([disabled])"),
      ];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (active === last || !dialog.contains(active))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener("keydown", trap);
    return () => dialog.removeEventListener("keydown", trap);
  }, []);
  return (
    <Modal
      title={t("unsaved.title")}
      description={t("unsaved.description")}
      className="unsaved-dialog"
      onClose={() => answerQuestion("stay")}
    >
      <div className="form-actions">
        <Button onClick={() => answerQuestion("stay")}>
          {t("common.cancel")}
        </Button>
        <Button onClick={() => answerQuestion("discard")}>
          {t("unsaved.discard")}
        </Button>
        <button
          type="button"
          ref={save}
          className="primary"
          onClick={() => answerQuestion("save")}
        >
          {t("common.save")}
        </button>
      </div>
    </Modal>
  );
}
