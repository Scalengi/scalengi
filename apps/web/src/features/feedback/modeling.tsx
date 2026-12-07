import { useEffect, useRef, useState } from "react";
import { MessageCircle } from "lucide-react";
import type { ModelingExtension } from "../../extensions/contract.js";
import { useOrganizationModules } from "../../shared/modules.js";
import { HostSlot } from "../../shared/package-ui.js";
import { TooltipButton } from "../../shared/TooltipButton.js";
import { CommentPickSurface } from "./CommentPickSurface.js";
import { CommentPopover, type CommentAnchor } from "./CommentPopover.js";
import { ProcessFeedback } from "./public.js";
import { useCanvasFeedback } from "./use-canvas-feedback.js";
import { useI18n } from "../../shared/i18n/public.js";

/**
 * Field feedback on the process and its elements.
 *
 * Reading only: a single "Commenter" tool (the field feedback icon) turns the
 * pointer into a comment bubble, without any prompt. Clicking an element opens
 * a small bubble right there to write the comment; clicking the diagram
 * background comments the diagram itself. Escape leaves the tool. The full
 * discussion still opens in the single right inspector.
 */
export const feedbackModeling: ModelingExtension = {
  id: "feedback",
  useContribution(host) {
    const modules = useOrganizationModules();
    const [link] = useState(
      () => new URLSearchParams(location.hash.split("?")[1]),
    );
    // undefined: closed; null: process thread; string: element thread.
    const [target, setTarget] = useState<string | null | undefined>(() =>
      link.has("feedbackId") ? (link.get("elementId") ?? null) : undefined,
    );
    const [picking, setPicking] = useState(false);
    const [draft, setDraft] = useState<CommentAnchor | null>(null);
    const { t } = useI18n();
    const [initial, setInitial] = useState<string | undefined>(
      () => link.get("feedbackId") ?? undefined,
    );
    const active = host.activity === "feedback";
    const started = useRef(false);
    const pointer = useRef<{ x: number; y: number } | null>(null);
    useEffect(() => {
      if (!started.current) {
        started.current = true;
        // A deep link opens the thread directly.
        if (target !== undefined && modules.feedback)
          host.startActivity("feedback");
        else setTarget(undefined);
        return;
      }
      if (!active) {
        setTarget(undefined);
        setPicking(false);
        setDraft(null);
        setInitial(undefined);
      }
    }, [active]);
    // Comments belong to reading: switching to editing closes them.
    useEffect(() => {
      if (host.editing && active) host.endActivity("feedback");
    }, [host.editing, active]);
    const canvas = host.canvas;
    // Set when the canvas selection answered the last click of the tool.
    const answered = useRef(false);
    const miss = useRef<number | undefined>(undefined);
    useEffect(() => () => window.clearTimeout(miss.current), []);
    const openThread = (elementId: string | null, feedbackId?: string) => {
      window.clearTimeout(miss.current);
      host.startActivity("feedback");
      setTarget(elementId);
      setPicking(false);
      setDraft(null);
      setInitial(feedbackId);
    };
    const end = () => {
      window.clearTimeout(miss.current);
      host.endActivity("feedback");
      setTarget(undefined);
      setPicking(false);
      setDraft(null);
      setInitial(undefined);
    };
    const startPicking = () => {
      host.startActivity("feedback");
      setPicking(true);
      setTarget(undefined);
      setDraft(null);
    };
    const anchorAt = (elementId: string | null) => {
      const box = canvas.current;
      const at = pointer.current ?? {
        x: (box?.clientWidth ?? 600) / 2,
        y: (box?.clientHeight ?? 400) / 2,
      };
      pointer.current = null;
      setDraft({ elementId, ...at });
    };
    // Escape leaves the tool; an open bubble handles Escape itself first.
    useEffect(() => {
      if (!picking || draft) return;
      const leave = (event: KeyboardEvent) => {
        if (event.key === "Escape") end();
      };
      document.addEventListener("keydown", leave);
      return () => document.removeEventListener("keydown", leave);
    }, [picking, draft]);
    // The bubble opens where the user clicked. A click the canvas selection
    // does not answer fell on the background: it comments the diagram, or
    // closes the bubble already open.
    const pick = (point: { x: number; y: number }) => {
      pointer.current = point;
      answered.current = false;
      window.clearTimeout(miss.current);
      miss.current = window.setTimeout(() => {
        if (answered.current) return;
        if (draft) {
          pointer.current = null;
          setDraft(null);
        } else anchorAt(null);
      }, 80);
    };
    const badges = useCanvasFeedback({
      api: host.api,
      processId: host.processId,
      enabled:
        !host.denied &&
        host.badges &&
        modules.feedback &&
        !host.frozen &&
        !host.editing,
      changed: host.changed,
      onOpen: openThread,
    });
    if (!modules.feedback) return {};
    const label = (elementId: string | null) =>
      elementId
        ? (host.nodes.find((node) => node.id === elementId)?.label ??
          t("modeling.raci.element"))
        : t("feedback.schemaFeedback");
    return {
      toolbar: host.editing ? null : (
        <TooltipButton
          className="is-toggle"
          aria-label={t("feedback.modeling.comment")}
          tooltip={t("feedback.modeling.commentTooltip")}
          disabled={host.frozen || host.denied || !host.connected}
          aria-pressed={picking}
          onClick={() => (picking ? end() : startPicking())}
        >
          <MessageCircle size={16} />
        </TooltipButton>
      ),
      decorations: badges.source,
      error: badges.error,
      canvasPopover: picking ? (
        <>
          <CommentPickSurface onPoint={pick} />
          {draft && (
            <CommentPopover
              key={`${draft.elementId ?? "process"}:${draft.x}:${draft.y}`}
              api={host.api}
              processId={host.processId}
              anchor={draft}
              label={label(draft.elementId)}
              onPublished={host.notifyChanged}
              onOpenThread={(feedbackId) =>
                openThread(draft.elementId, feedbackId)
              }
              onClose={() => setDraft(null)}
            />
          )}
        </>
      ) : null,
      ...(active && target !== undefined
        ? {
            inspectorPanel: {
              title: label(target),
              label: t("feedback.panel.label"),
              closeLabel: t("feedback.panel.close"),
              onClose: end,
              content: (
                <HostSlot>
                  <ProcessFeedback
                    embedded
                    key={`${target ?? "global"}:${initial ?? ""}`}
                    api={host.api}
                    processId={host.processId}
                    elementId={target}
                    label={label(target)}
                    initialId={initial}
                    onChanged={host.notifyChanged}
                    onClose={end}
                  />
                </HostSlot>
              ),
            },
          }
        : {}),
      activity: {
        exclusive: false,
        surfaceClass: picking ? "is-commenting" : "",
        onSelect(ids) {
          const selected = ids[0];
          if (picking) {
            if (selected) answered.current = true;
            if (selected && host.nodes.some((node) => node.id === selected)) {
              anchorAt(selected);
              // Free the selection so the next click on the same element counts.
              host.releaseSelection();
            }
            return true;
          }
          // An empty selection keeps the open thread.
          if (target !== undefined && !selected) return true;
          if (selected && target !== undefined) end();
          return false;
        },
      },
    };
  },
};
