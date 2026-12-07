import { useLayoutEffect, useRef, useState } from "react";
import { Check, MessageCircle, X } from "lucide-react";
import { idResponseSchema } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useCan } from "../../shared/access.js";
import { Button } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Composer } from "./Composer.js";

export type CommentAnchor = {
  /** null: the process itself. */
  elementId: string | null;
  /** Pointer position, relative to the editor canvas. */
  x: number;
  y: number;
};

/**
 * Quick comment written where the user clicked, without opening the properties
 * panel. The full discussion stays one click away ("Voir la discussion").
 */
export function CommentPopover({
  api,
  processId,
  anchor,
  label,
  onPublished,
  onOpenThread,
  onClose,
}: {
  api: ApiClient;
  processId: string;
  anchor: CommentAnchor;
  label: string;
  onPublished: () => void;
  onOpenThread: (feedbackId: string | undefined) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const canComment = useCan()("process.comment");
  const box = useRef<HTMLDivElement>(null);
  const [published, setPublished] = useState<string | null>(null);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y });
  useLayoutEffect(() => {
    // Keep the bubble inside the canvas: right of the pointer, else left.
    const element = box.current;
    const parent = element?.offsetParent as HTMLElement | null;
    if (!element || !parent) return;
    const w = element.offsetWidth;
    const h = element.offsetHeight;
    const maxLeft = parent.clientWidth - w - 8;
    const maxTop = parent.clientHeight - h - 8;
    const left =
      anchor.x + 16 + w <= parent.clientWidth - 8
        ? anchor.x + 16
        : anchor.x - 16 - w;
    setPosition({
      left: Math.max(8, Math.min(left, maxLeft)),
      top: Math.max(8, Math.min(anchor.y - 24, maxTop)),
    });
  }, [anchor.x, anchor.y, published]);
  return (
    <div
      ref={box}
      className="comment-popover"
      role="dialog"
      aria-label={t("feedback.quick.label", { name: label })}
      style={{ left: position.left, top: position.top }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <MessageCircle size={14} aria-hidden="true" />
        <strong title={label}>{label}</strong>
        <Button aria-label={t("feedback.quick.close")} onClick={onClose}>
          <X size={14} />
        </Button>
      </header>
      {published ? (
        <div className="comment-popover-done" role="status">
          <p>
            <Check size={14} aria-hidden="true" />
            {t("feedback.quick.published")}
          </p>
          <div>
            <Button onClick={() => onOpenThread(published)}>
              {t("feedback.quick.openThread")}
            </Button>
            <Button className="primary" onClick={onClose}>
              {t("feedback.quick.done")}
            </Button>
          </div>
        </div>
      ) : !canComment ? (
        <p className="muted" role="note">
          {t("access.denied.comment")}
        </p>
      ) : (
        <Composer
          compact
          autoFocus
          placeholder={t("feedback.quick.placeholder")}
          submit={async (id, content) => {
            const value = await api.request(
              "/api/v1/feedbacks",
              idResponseSchema,
              {
                method: "POST",
                body: { id, processId, elementId: anchor.elementId, content },
              },
            );
            setPublished(value.id);
            onPublished();
          }}
        />
      )}
      {!published && (
        <button
          type="button"
          className="comment-popover-link"
          onClick={() => onOpenThread(undefined)}
        >
          {t("feedback.quick.allThreads")}
        </button>
      )}
    </div>
  );
}
