import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";

/** Non-modal: outside pointer events still reach the page; only explicit closing restores focus. */
export function AccountPopover({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const anchor = document.querySelector<HTMLElement>("[data-account-anchor]");
    ref.current?.querySelector<HTMLElement>("button, input")?.focus();
    const close = (restoreFocus: boolean) => {
      closeRef.current();
      if (restoreFocus) anchor?.focus();
    };
    const key = (event: KeyboardEvent) => {
      // A password/confirmation dialog owns Escape while it is in the top layer.
      if (event.key !== "Escape" || document.querySelector("dialog:modal"))
        return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        document.querySelector("dialog:modal")
      )
        return;
      if (
        ref.current?.contains(target) ||
        target.closest("[data-navigation-control], [data-account-anchor]")
      )
        return;
      close(false);
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", outside);
    };
  }, []);
  return (
    <dialog
      ref={ref}
      open
      aria-labelledby={title}
      className="account-settings-window"
      onCancel={(event) => event.preventDefault()}
    >
      <div className="modal-heading">
        <h2 id={title}>{t("account.title")}</h2>
        <Button
          aria-label={t("account.close")}
          onClick={() => {
            onClose();
            document
              .querySelector<HTMLElement>("[data-account-anchor]")
              ?.focus();
          }}
        >
          <X size={16} />
        </Button>
      </div>
      {children}
    </dialog>
  );
}
