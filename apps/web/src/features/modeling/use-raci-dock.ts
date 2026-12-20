import { useEffect, useRef, useState } from "react";

/**
 * The RACI matrix docked under the canvas: open or closed, its height, and the
 * focus back on its toolbar button when it closes.
 */
export function useRaciDock() {
  const trigger = useRef<HTMLButtonElement>(null);
  const focusOnClose = useRef(false);
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState(() =>
    window.innerWidth < 600 ? 220 : 300,
  );
  useEffect(() => {
    // The reading dock can be replaced by the editing dock when a panel closes.
    if (focusOnClose.current && !open) {
      trigger.current?.focus();
      focusOnClose.current = false;
    }
  }, [open]);
  return {
    trigger,
    open,
    setOpen,
    height,
    setHeight,
    close: () => {
      focusOnClose.current = true;
      setOpen(false);
    },
  };
}
