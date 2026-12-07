import { useId, useState } from "react";
import type { ButtonHTMLAttributes, Ref } from "react";

export function TooltipButton({
  tooltip,
  shortcut,
  side = "top",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tooltip: string;
  shortcut?: string;
  side?: "top" | "bottom";
  ref?: Ref<HTMLButtonElement>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span
      className="tooltip-anchor"
      data-side={side}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        {...props}
        aria-describedby={
          [props["aria-describedby"], open ? id : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
      >
        {children}
      </button>
      {open && (
        <span id={id} role="tooltip" className="button-tooltip">
          {tooltip}
          {shortcut && <kbd>{shortcut}</kbd>}
        </span>
      )}
    </span>
  );
}
