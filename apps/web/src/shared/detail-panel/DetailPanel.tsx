import type { ReactNode } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n/public.js";
import {
  confirmLeave,
  UnsavedScopeProvider,
  useNewUnsavedScope,
} from "../unsaved-changes.js";

/**
 * The detail of an element, beside its list or canvas: the common page
 * organization of Inventories. One panel on the right, with a title, its actions and a
 * close button; never below the content nor over a canvas. Stacked under it on phones.
 * The forms inside belong to the panel's scope of unsaved changes, and
 * closing asks before dropping them (unsaved-changes.ts).
 */
export function DetailPanel({
  title,
  heading,
  actions,
  onClose,
  children,
  className = "",
}: {
  /** Accessible name of the panel and of its close button. */
  title: string;
  /** Visible heading, the title by default. */
  heading?: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useI18n();
  const scope = useNewUnsavedScope("panel");
  return (
    <UnsavedScopeProvider value={scope}>
      <aside className={`detail-panel ${className}`} aria-label={title}>
        <header className="detail-panel-header">
          <h2>{heading ?? title}</h2>
          <span className="detail-panel-actions">
            {actions}
            <button
              type="button"
              className="ghost icon-button"
              aria-label={t("common.closeNamed", { name: title })}
              title={t("common.closeNamed", { name: title })}
              onClick={() => {
                void confirmLeave(scope.id).then((leave) => {
                  if (leave) onClose();
                });
              }}
            >
              <X size={16} />
            </button>
          </span>
        </header>
        <div className="detail-panel-body">{children}</div>
      </aside>
    </UnsavedScopeProvider>
  );
}

/** A list or canvas taking the whole width, with its detail panel when one is open. */
export function ListWithDetail({
  children,
  detail,
}: {
  children: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <div className="list-with-detail">
      <div className="list-with-detail-main">{children}</div>
      {detail}
    </div>
  );
}
