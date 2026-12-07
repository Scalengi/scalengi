import {
  ChevronLeft,
  ChevronRight,
  CornerLeftUp,
  Link2,
  LogIn,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Scan,
  Tags,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../shared/ui.js";
import type { presentationSteps } from "./presentation.js";
import type {
  PresentationAsides,
  PresentationLink,
} from "./PresentationAside.js";
import type { ParentLink } from "./ElementLinks.js";
import { useI18n } from "../../shared/i18n/public.js";
export function PresentationControls({
  steps,
  focused,
  fullscreen,
  asides,
  showAsides,
  badges,
  diagrams,
  parents,
  cameFrom,
  disabled,
  onFocus,
  onOverview,
  onToggleAside,
  onToggleBadges,
  onOpenDiagram,
  onGoUp,
  onFullscreen,
  onExit,
}: {
  steps: ReturnType<typeof presentationSteps>;
  focused: string | null;
  fullscreen: boolean;
  /** Side cards shown next to the focused object. */
  asides: PresentationAsides;
  /** False on narrow screens, where the side cards are folded away. */
  showAsides: boolean;
  /** Business badges (tags) drawn on the objects. */
  badges: boolean;
  /** Readable diagrams linked to the focused object. */
  diagrams: readonly PresentationLink[];
  /** Parent diagrams reachable from here. */
  parents: readonly ParentLink[];
  /** The parent this diagram was entered from, preferred when going up. */
  cameFrom?: ParentLink | undefined;
  disabled: boolean;
  onFocus: (id: string) => void;
  onOverview: () => void;
  onToggleAside: (side: keyof PresentationAsides) => void;
  onToggleBadges: () => void;
  onOpenDiagram: (link: PresentationLink) => void;
  onGoUp: (parent: ParentLink) => void;
  onFullscreen: () => void;
  onExit: () => void;
}) {
  const { t } = useI18n();
  const fullscreenLabel = fullscreen
    ? t("modeling.presentation.exitFullscreen")
    : t("modeling.presentation.fullscreen");
  const index = steps.findIndex((step) => step.id === focused),
    step = steps[index];
  // The last object of a chain enters its only linked diagram on "Next".
  const endOfChain = step !== undefined && step.next.length === 0;
  const enter = endOfChain && diagrams.length === 1 ? diagrams[0] : undefined;
  const previous = step?.previous[0] ?? step?.fallbackPrevious,
    next = step
      ? (step.next[0] ?? (enter ? null : step.fallbackNext))
      : steps[0]?.id;
  const forward = () => {
    if (next) onFocus(next);
    else if (enter) onOpenDiagram(enter);
  };
  // Up and down between diagrams: one target goes at once, several
  // open a short list whose first entry takes the keyboard focus.
  const [choosing, setChoosing] = useState<"up" | "down" | null>(null);
  const branches = useRef<HTMLDivElement>(null);
  useEffect(() => setChoosing(null), [focused]);
  useEffect(() => {
    if (choosing) branches.current?.querySelector("button")?.focus();
  }, [choosing]);
  const upTarget = cameFrom ?? (parents.length === 1 ? parents[0] : undefined);
  const goDown = () => {
    if (diagrams.length === 1) onOpenDiagram(diagrams[0]!);
    else if (diagrams.length > 1) setChoosing("down");
  };
  const goUp = () => {
    if (upTarget) onGoUp(upTarget);
    else if (parents.length > 1) setChoosing("up");
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest(
          'input,textarea,select,[contenteditable="true"],[role="dialog"]',
        )
      )
        return;
      if (event.key === "Escape" && choosing) {
        event.preventDefault();
        setChoosing(null);
      } else if (event.key === "Escape") {
        event.preventDefault();
        onExit();
      } else if (!disabled && event.key === "ArrowDown" && diagrams.length) {
        event.preventDefault();
        goDown();
      } else if (
        !disabled &&
        event.key === "ArrowUp" &&
        (upTarget || parents.length)
      ) {
        event.preventDefault();
        goUp();
      } else if (!disabled && event.key === "ArrowRight" && (next || enter)) {
        event.preventDefault();
        forward();
      } else if (!disabled && event.key === "ArrowLeft" && previous) {
        event.preventDefault();
        onFocus(previous);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <section
      className="presentation-controls"
      aria-label={t("modeling.toolbar.guided")}
    >
      <div className="presentation-heading">
        <strong>{step?.label ?? t("modeling.presentation.overview")}</strong>
        <span className="muted">
          {index >= 0
            ? `${index + 1} / ${steps.length}`
            : t("modeling.presentation.steps", { count: steps.length })}
        </span>
      </div>
      {step && step.next.length > 1 && (
        <div
          className="presentation-branches"
          aria-label={t("modeling.presentation.nextSteps")}
        >
          {step.next.map((id) => (
            <Button key={id} disabled={disabled} onClick={() => onFocus(id)}>
              {steps.find((s) => s.id === id)?.label ??
                t("modeling.presentation.step")}
            </Button>
          ))}
        </div>
      )}
      {choosing === "up" && (
        <div
          className="presentation-branches"
          ref={branches}
          aria-label={t("modeling.presentation.parents")}
        >
          {parents.map((parent) => (
            <Button
              key={`${parent.source.processId}:${parent.source.elementId}`}
              disabled={disabled}
              aria-label={t("modeling.presentation.goUp", {
                name: parent.source.processName,
              })}
              onClick={() => onGoUp(parent)}
            >
              <CornerLeftUp size={12} aria-hidden="true" />
              {parent.source.processName}
            </Button>
          ))}
        </div>
      )}
      {((endOfChain && diagrams.length > 1) || choosing === "down") && (
        <div
          className="presentation-branches"
          ref={choosing === "down" ? branches : undefined}
          aria-label={t("modeling.presentation.linkedDiagrams")}
        >
          {diagrams.map((link) => (
            <Button
              key={link.targetId}
              disabled={disabled}
              aria-label={t("modeling.presentation.enterDiagram", {
                name: link.label,
              })}
              onClick={() => onOpenDiagram(link)}
            >
              <Link2 size={12} aria-hidden="true" />
              {link.label}
            </Button>
          ))}
        </div>
      )}
      <div className="presentation-buttons">
        <Button
          aria-label={t("modeling.presentation.previous")}
          disabled={disabled || !previous}
          onClick={() => previous && onFocus(previous)}
        >
          <ChevronLeft size={18} />
        </Button>
        <Button
          aria-label={
            enter && !next
              ? t("modeling.presentation.enterDiagram", { name: enter.label })
              : t("modeling.presentation.next")
          }
          title={
            enter && !next
              ? t("modeling.presentation.enterDiagram", { name: enter.label })
              : undefined
          }
          disabled={disabled || (!next && !enter)}
          onClick={forward}
        >
          <ChevronRight size={18} />
        </Button>
        {(upTarget || parents.length > 0) && (
          <Button
            aria-label={
              upTarget
                ? t("modeling.presentation.goUp", {
                    name: upTarget.source.processName,
                  })
                : t("modeling.presentation.goUpAny")
            }
            title={t("modeling.presentation.goUpAny")}
            disabled={disabled}
            onClick={goUp}
          >
            <CornerLeftUp size={18} />
          </Button>
        )}
        {diagrams.length > 0 && (
          <Button
            aria-label={t("modeling.presentation.enterAny")}
            title={t("modeling.presentation.enterAny")}
            disabled={disabled}
            aria-expanded={
              diagrams.length > 1 ? choosing === "down" : undefined
            }
            onClick={goDown}
          >
            <LogIn size={18} />
          </Button>
        )}
        <Button
          aria-label={t("modeling.presentation.overview")}
          title={t("modeling.presentation.overview")}
          disabled={disabled}
          onClick={onOverview}
        >
          <Scan size={18} />
        </Button>
        {showAsides && (
          <>
            <Button
              aria-label={t("modeling.presentation.showDetails")}
              title={t("modeling.presentation.showDetails")}
              aria-pressed={asides.details}
              disabled={disabled}
              onClick={() => onToggleAside("details")}
            >
              <PanelLeft size={18} />
            </Button>
            <Button
              aria-label={t("modeling.presentation.showRelations")}
              title={t("modeling.presentation.showRelations")}
              aria-pressed={asides.relations}
              disabled={disabled}
              onClick={() => onToggleAside("relations")}
            >
              <PanelRight size={18} />
            </Button>
          </>
        )}
        <Button
          aria-label={t("modeling.editor.showBadges")}
          title={t("modeling.editor.badges")}
          aria-pressed={badges}
          disabled={disabled}
          onClick={onToggleBadges}
        >
          <Tags size={18} />
        </Button>
        {/* Diagonal arrows, unlike the corner frame of the overview button;
            they point outwards to enter and inwards to leave full screen. */}
        <Button
          aria-label={fullscreenLabel}
          title={fullscreenLabel}
          onClick={onFullscreen}
        >
          {fullscreen ? (
            <Minimize2 size={18} aria-hidden="true" />
          ) : (
            <Maximize2 size={18} aria-hidden="true" />
          )}
        </Button>
        <Button
          aria-label={t("modeling.presentation.exit")}
          title={t("modeling.presentation.exit")}
          onClick={onExit}
        >
          <X size={18} />
        </Button>
      </div>
    </section>
  );
}
