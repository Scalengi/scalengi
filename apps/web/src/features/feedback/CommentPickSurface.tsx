import { useRef, type MouseEvent, type WheelEvent } from "react";

export type CanvasPoint = { x: number; y: number };

/**
 * Host surface laid over the canvas while the comment tool is on.
 *
 * The diagram package owns the cursors of its canvas (pane, shapes, links) and
 * host styles must not reach inside it (ADR 0012). This transparent host layer
 * therefore carries the comment cursor itself and hands every click and wheel
 * gesture back to the canvas underneath, so the package keeps selecting,
 * zooming and panning as usual; the selection then anchors the comment.
 */
export function CommentPickSurface({
  onPoint,
}: {
  /** Click position relative to the canvas, given before the click is handed over. */
  onPoint: (point: CanvasPoint) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const handOver = (clientX: number, clientY: number, event: Event) => {
    const element = surface.current;
    if (!element) return;
    element.style.pointerEvents = "none";
    const below = document.elementFromPoint(clientX, clientY);
    element.style.pointerEvents = "";
    below?.dispatchEvent(event);
  };
  return (
    <div
      ref={surface}
      className="comment-pick-surface"
      aria-hidden="true"
      data-testid="comment-pick-surface"
      onClick={(event: MouseEvent<HTMLDivElement>) => {
        const parent = surface.current?.offsetParent?.getBoundingClientRect();
        onPoint(canvasPoint(event, parent));
        handOver(
          event.clientX,
          event.clientY,
          new window.MouseEvent("click", mouseInit(event)),
        );
      }}
      onWheel={(event: WheelEvent<HTMLDivElement>) =>
        handOver(
          event.clientX,
          event.clientY,
          new window.WheelEvent("wheel", {
            ...mouseInit(event),
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            deltaZ: event.deltaZ,
            deltaMode: event.deltaMode,
          }),
        )
      }
    />
  );
}

/** Pointer position relative to the canvas box (its top-left corner when unknown). */
export function canvasPoint(
  pointer: { clientX: number; clientY: number },
  box: { left: number; top: number } | undefined,
): CanvasPoint {
  return {
    x: pointer.clientX - (box?.left ?? 0),
    y: pointer.clientY - (box?.top ?? 0),
  };
}

function mouseInit(event: MouseEvent): MouseEventInit {
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    detail: 1,
    clientX: event.clientX,
    clientY: event.clientY,
    screenX: event.screenX,
    screenY: event.screenY,
    button: event.button,
    buttons: event.buttons,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  };
}
