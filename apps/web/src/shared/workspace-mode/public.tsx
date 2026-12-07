import { Pencil, PlayCircle } from "lucide-react";
import { createContext, useContext, useLayoutEffect } from "react";
import type { ReactNode } from "react";
import "./style.css";
import { useI18n } from "../i18n/public.js";
export type WorkspaceMode = "edit" | "view";
export function workspaceModePolicy(
  requested: WorkspaceMode,
  rights: {
    editable: boolean;
    manageable: boolean;
    connected: boolean;
    denied: boolean;
  },
) {
  const allowed = !rights.denied && rights.editable;
  const mode = allowed ? requested : "view";
  const editing = mode === "edit" && allowed && rights.connected;
  return {
    mode,
    editing,
    canChooseEdit: allowed && rights.connected,
    canManage: editing && rights.manageable,
    canConsult: rights.connected && !rights.denied,
  };
}
export function WorkspaceModeControl({
  mode,
  canChooseEdit,
  disabled,
  reason,
  readOnlyReason,
  onChange,
  children,
}: {
  mode: WorkspaceMode;
  canChooseEdit: boolean;
  disabled?: boolean;
  reason?: string;
  /** Why edit mode is not offered (missing process right or access role). */
  readOnlyReason?: string;
  onChange: (mode: WorkspaceMode) => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div
      className="workspace-mode"
      role="group"
      aria-label={t("modeling.mode.group")}
    >
      {canChooseEdit ? (
        <>
          <button
            type="button"
            aria-label={t("modeling.mode.editLabel")}
            title={disabled ? reason : t("modeling.mode.edit")}
            aria-pressed={mode === "edit"}
            disabled={disabled}
            onClick={() => onChange("edit")}
          >
            <Pencil size={16} />
          </button>
          <button
            type="button"
            aria-label={t("modeling.mode.viewLabel")}
            title={disabled ? reason : t("modeling.mode.view")}
            aria-pressed={mode === "view"}
            disabled={disabled}
            onClick={() => onChange("view")}
          >
            <PlayCircle size={16} />
          </button>
        </>
      ) : (
        <span
          className="workspace-mode-label"
          title={readOnlyReason ?? t("modeling.mode.needsRight")}
        >
          <PlayCircle size={16} />
          {mode === "edit" ? t("modeling.mode.edit") : t("modeling.mode.view")}
        </span>
      )}
      {children}
    </div>
  );
}

const ModeBlockContext = createContext<(() => () => void) | null>(null);
export function WorkspaceModeBoundary({
  block,
  children,
}: {
  block: () => () => void;
  children: ReactNode;
}) {
  return (
    <ModeBlockContext.Provider value={block}>
      {children}
    </ModeBlockContext.Provider>
  );
}
/** A draft or an in-flight business save blocks voluntary mode switches, never server revocations. */
export function useWorkspaceModeBlock(blocked: boolean) {
  const block = useContext(ModeBlockContext);
  useLayoutEffect(() => {
    if (blocked && block) return block();
  }, [blocked, block]);
}
