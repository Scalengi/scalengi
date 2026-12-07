import { useDiagramEditor } from "@scalengi/modeling/react";
import { BookOpen } from "lucide-react";
import { useI18n } from "../../shared/i18n/public.js";

/**
 * First-use guidance on an empty diagram. It disappears as soon as the
 * library is open or the first element exists; it never blocks drops, since
 * only the card itself receives pointer events.
 */
export function EmptyCanvasHint({ canAdd }: { canAdd: boolean }) {
  const editor = useDiagramEditor();
  const { t } = useI18n();
  if (editor.document.nodes.length > 0 || editor.libraryOpen) return null;
  const editable = !editor.readOnly && canAdd;
  return (
    <div className="modeling-empty" role="note">
      <p className="modeling-empty-title">{t("modeling.empty.title")}</p>
      {editable ? (
        <>
          <p>{t("modeling.empty.hint")}</p>
          <button type="button" onClick={() => editor.setLibraryOpen(true)}>
            <BookOpen size={16} aria-hidden="true" />
            {t("modeling.empty.openLibrary")}
          </button>
        </>
      ) : (
        <p>{t("modeling.empty.nothing")}</p>
      )}
    </div>
  );
}
