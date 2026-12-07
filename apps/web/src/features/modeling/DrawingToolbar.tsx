import { useDiagramEditor } from "@scalengi/modeling/react";
import { BookMarked, BookOpen, Maximize } from "lucide-react";
import type { ReactNode } from "react";
import { TooltipButton as Button } from "../../shared/TooltipButton.js";
import { useI18n } from "../../shared/i18n/public.js";
/**
 * Scalengi owns these controls; all drawing behaviour is supplied by Modeling.
 * Since alpha.24 there is a single tool: shapes are linked from their outline,
 * the canvas pans with the trackpad, Space or the middle button.
 */
export function DrawingToolbar({
  children,
  embedded = false,
}: {
  children?: ReactNode;
  embedded?: boolean;
}) {
  const editor = useDiagramEditor();
  const { t } = useI18n();
  const content = (
    <>
      <div
        className="modeling-tool-group"
        role="group"
        aria-label={t("modeling.toolbar.drawing")}
      >
        <Button
          aria-label={t("modeling.toolbar.fit")}
          tooltip={t("modeling.toolbar.fit")}
          onClick={editor.fitView}
        >
          <Maximize size={16} />
        </Button>
        <span className="modeling-tool-separator" />
        <Button
          className="is-toggle"
          aria-label={t("modeling.toolbar.library")}
          tooltip={t("modeling.toolbar.library")}
          aria-expanded={editor.libraryOpen}
          aria-pressed={editor.libraryOpen}
          onClick={() => editor.setLibraryOpen(!editor.libraryOpen)}
        >
          {editor.libraryOpen ? (
            <BookOpen size={16} />
          ) : (
            <BookMarked size={16} />
          )}
        </Button>
      </div>
      {children && (
        <div
          className="modeling-tool-group"
          role="group"
          aria-label={t("modeling.toolbar.consultation")}
        >
          {children}
        </div>
      )}
    </>
  );
  return embedded ? (
    content
  ) : (
    <div
      className="modeling-drawing-toolbar"
      role="toolbar"
      aria-label={t("modeling.toolbar.editorTools")}
    >
      {content}
    </div>
  );
}
