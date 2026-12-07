import { useState } from "react";
import { Info, X } from "lucide-react";
import { errorMessage } from "../../shared/api.js";
import { Button } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
/** Visible without moving the document; details are requested rather than announced across the header. */
export function CanvasFeedback({
  issue,
  message,
}: {
  issue: unknown;
  message: string;
}) {
  const [dismissed, setDismissed] = useState<unknown>(null);
  const { t } = useI18n();
  if (issue == null || dismissed === issue) return null;
  return (
    <aside
      className="canvas-feedback"
      role="status"
      aria-live="polite"
      aria-label={t("modeling.canvas.status")}
    >
      <Info size={16} aria-hidden="true" />
      <details>
        <summary>{message}</summary>
        <p>{typeof issue === "string" ? issue : errorMessage(issue)}</p>
      </details>
      <Button
        aria-label={t("modeling.canvas.closeMessage")}
        onClick={() => setDismissed(issue)}
      >
        <X size={14} />
      </Button>
    </aside>
  );
}
