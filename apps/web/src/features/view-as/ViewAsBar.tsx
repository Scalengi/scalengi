import { useEffect, useRef } from "react";
import { Eye, LogOut, Pencil } from "lucide-react";
import { Button } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import { viewNames } from "./names.js";
import type { OpenView } from "./view.js";

function Seen({ view }: { view: OpenView }) {
  const { t } = useI18n();
  const parts = viewNames(t, view);
  return (
    <>
      <span className="view-as-label">{t("viewAs.barLabel")}</span>
      {[parts.role, parts.function].map((part, index) => (
        <span
          key={index}
          className={part.own ? "view-as-part own" : "view-as-part"}
          title={part.text}
        >
          {part.own ? t("viewAs.own", { name: part.text }) : part.text}
        </span>
      ))}
    </>
  );
}

/**
 * Says on every page through whose eyes the application is seen, and leads out. The
 * frame around the window repeats it where the strip is out of sight; a surface in full
 * screen hides both, so a compact copy joins the browser's top layer above it.
 */
export function ViewAsBar({
  view,
  onChange,
  onExit,
  exiting,
}: {
  view: OpenView;
  onChange: () => void;
  onExit: () => void;
  exiting: boolean;
}) {
  const { t } = useI18n();
  const overlay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = overlay.current;
    const update = () => {
      if (!element?.isConnected || !element.showPopover) return;
      // Shown again on each change: the last one in is the one on top.
      if (element.matches(":popover-open")) element.hidePopover();
      if (document.fullscreenElement) element.showPopover();
    };
    update();
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  return (
    <>
      <section className="view-as-bar" aria-label={t("viewAs.title")}>
        <Eye size={16} aria-hidden="true" />
        <p role="status">
          <Seen view={view} />
        </p>
        <span className="view-as-read-only">{t("viewAs.readOnly")}</span>
        <Button onClick={onChange} aria-label={t("viewAs.changeView")}>
          <Pencil size={14} aria-hidden="true" />
          <span>{t("viewAs.change")}</span>
        </Button>
        <Button
          className="view-as-exit"
          onClick={onExit}
          disabled={exiting}
          aria-label={t("viewAs.exitView")}
        >
          <LogOut size={14} aria-hidden="true" />
          <span>{t("viewAs.exit")}</span>
        </Button>
      </section>
      <div className="view-as-frame" aria-hidden="true" />
      <div
        ref={overlay}
        popover="manual"
        className="view-as-fullscreen"
        aria-hidden="true"
      >
        <p>
          <Eye size={14} />
          <Seen view={view} />
        </p>
      </div>
    </>
  );
}
