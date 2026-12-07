import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { Button } from "./ui.js";
import { useI18n } from "./i18n/public.js";
/** Browser top layer, without a modal backdrop or a new stacking context in the canvas. */
export function AnchoredPopover({
  anchor,
  title,
  children,
  onClose,
  width = 380,
  side = "bottom-end",
  className = "",
}: {
  anchor: RefObject<HTMLElement | null>;
  title: string;
  children: ReactNode;
  onClose: () => void;
  width?: number;
  side?: "bottom-end" | "bottom-start" | "right-start";
  className?: string;
}) {
  const { t } = useI18n();
  const popup = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const element = popup.current;
    if (!element || !anchor.current) return;
    element.showPopover();
    function position() {
      const target = anchor.current?.getBoundingClientRect();
      if (!target) return;
      const w = Math.min(width, window.innerWidth - 16);
      element!.style.width = `${w}px`;
      const h = element!.offsetHeight;
      const left =
        side === "right-start"
          ? target.right + 8
          : side === "bottom-start"
            ? target.left
            : target.right - w;
      let top = side === "right-start" ? target.top : target.bottom + 8;
      if (
        side !== "right-start" &&
        top + h > window.innerHeight - 8 &&
        target.top >= h + 8
      )
        top = target.top - h - 8;
      element!.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8))}px`;
      element!.style.top = `${Math.max(8, Math.min(top, window.innerHeight - h - 8))}px`;
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    observer.observe(anchor.current);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    const focus = requestAnimationFrame(() =>
      element
        .querySelector<HTMLElement>("[data-autofocus], input, [role=tab]")
        ?.focus(),
    );
    return () => {
      cancelAnimationFrame(focus);
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, [anchor, width, side]);
  function dismiss() {
    close.current();
    anchor.current?.focus();
  }
  return (
    <div
      ref={popup}
      popover="auto"
      className={`anchored-popover ${className}`}
      role="dialog"
      aria-label={title}
      aria-modal="false"
      onToggle={(event) => {
        if (!event.currentTarget.matches(":popover-open")) close.current();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      <header>
        <h2>{title}</h2>
        <Button
          aria-label={t("common.closeNamed", { name: title })}
          onClick={dismiss}
        >
          <X size={16} />
        </Button>
      </header>
      <div className="anchored-popover-content">{children}</div>
    </div>
  );
}
