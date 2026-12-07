import { Maximize, Presentation } from "lucide-react";
import type { ReactNode } from "react";
import { TooltipButton as Button } from "../../shared/TooltipButton.js";
import { useI18n } from "../../shared/i18n/public.js";

/**
 * Reading commands remain owned by Scalengi and use the public viewport request.
 * Reading is the default state, so it has no button of its own: fitting and the
 * guided presentation are the only two actions.
 */
export function ReadingToolbar({
  disabled,
  canPresent,
  onOverview,
  onPresent,
  children,
  embedded = false,
}: {
  disabled: boolean;
  canPresent: boolean;
  onOverview: () => void;
  onPresent: () => void;
  children: ReactNode;
  embedded?: boolean;
}) {
  const { t } = useI18n();
  const content = (
    <>
      <div
        className="modeling-tool-group"
        role="group"
        aria-label={t("modeling.toolbar.reading")}
      >
        <Button
          aria-label={t("modeling.toolbar.present")}
          tooltip={t("modeling.toolbar.guided")}
          disabled={!canPresent}
          onClick={onPresent}
        >
          <Presentation size={16} />
        </Button>
        <Button
          aria-label={t("modeling.toolbar.fit")}
          tooltip={t("modeling.toolbar.fit")}
          disabled={disabled}
          onClick={onOverview}
        >
          <Maximize size={16} />
        </Button>
      </div>
      <div
        className="modeling-tool-group"
        role="group"
        aria-label={t("modeling.toolbar.consultation")}
      >
        {children}
      </div>
    </>
  );
  return embedded ? (
    content
  ) : (
    <div
      className="modeling-drawing-toolbar modeling-reading-toolbar"
      role="toolbar"
      aria-label={t("modeling.toolbar.readingTools")}
    >
      {content}
    </div>
  );
}
