import { Untranslated } from "../../shared/content-languages.js";
import type { ProcessContext, ProcessDraft } from "@scalengi/contracts";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import logo from "../../assets/logo-scalengi.png";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { statusLabels } from "../../shared/labels.js";
import { useShellNavigation } from "../../shared/shell-navigation.js";
import { TooltipButton } from "../../shared/TooltipButton.js";
import type { LiveState } from "./collaboration.js";
import { ProcessDeletion } from "./ProcessDeletion.js";
import { ProcessFavorite } from "./ProcessFavorite.js";
import {
  numberIn,
  processPath,
  type useHierarchy,
} from "./ProcessHierarchy.js";
import { Unarchive } from "./Unarchive.js";
import { VersionPicker, type ShownVersion } from "./VersionPicker.js";

type Participant = LiveState["participants"][number];

/**
 * Left of the editor header: the way back, the diagram's place and name, its
 * version, the save indicator and the people editing it.
 */
export function EditorSummary({
  api,
  context,
  hierarchy,
  draft,
  returnTo,
  editing,
  presenting,
  pending,
  revision,
  denied,
  error,
  restoring,
  live,
  editors,
  onShow,
  onChanged,
}: {
  api: ApiClient;
  context: ProcessContext;
  hierarchy: ReturnType<typeof useHierarchy>["hierarchy"];
  draft: ProcessDraft | null;
  returnTo: string;
  editing: boolean;
  presenting: boolean;
  pending: boolean;
  revision: number;
  denied: boolean;
  error: unknown;
  /** A restored version is being applied. */
  restoring: boolean;
  live: LiveState;
  /** People editing, this one included. */
  editors: readonly Participant[];
  /** Reads the published version or the draft, in reading mode. */
  onShow: ((next: ShownVersion) => void) | undefined;
  /** The context changed here (favourite, unarchived). */
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const shellNavigation = useShellNavigation();
  const processNumber = numberIn(hierarchy, context.process.id);
  // One calm indicator: a dot while everything is fine, words only when the
  // user must notice something (lost access, reconnection, failed save). The
  // mode itself is already shown by the mode control.
  const sync: {
    tone: "ok" | "busy" | "idle" | "warning" | "error";
    label: string;
  } = denied
    ? { tone: "error", label: t("modeling.sync.denied") }
    : !live.connected
      ? {
          tone: "warning",
          label: t("modeling.sync.reconnecting"),
        }
      : !editing
        ? restoring
          ? { tone: "busy", label: t("modeling.restore.busy") }
          : {
              tone: "idle",
              label: presenting
                ? t("modeling.toolbar.present")
                : t("modeling.sync.viewing"),
            }
        : error
          ? {
              tone: "error",
              label: t("modeling.sync.interrupted"),
            }
          : pending
            ? {
                tone: "busy",
                label: t("modeling.sync.saving"),
              }
            : { tone: "ok", label: t("modeling.sync.saved") };
  return (
    <div className="modeling-summary">
      <a
        className="modeling-home"
        href={returnTo}
        aria-label={t("modeling.editor.back")}
        title={t("modeling.editor.back")}
      >
        <img src={logo} alt="" />
      </a>
      {shellNavigation.available && (
        <TooltipButton
          side="bottom"
          className="modeling-navigation-toggle"
          data-navigation-control=""
          aria-label={
            shellNavigation.hidden
              ? t("modeling.editor.showNavigation")
              : t("modeling.editor.hideNavigation")
          }
          tooltip={
            shellNavigation.hidden
              ? t("modeling.editor.showNavigation")
              : t("modeling.editor.hideNavigationHint")
          }
          aria-controls="scalengi-navigation"
          aria-expanded={!shellNavigation.hidden}
          onClick={shellNavigation.toggle}
        >
          {shellNavigation.hidden ? (
            <PanelLeftOpen size={16} />
          ) : (
            <PanelLeftClose size={16} />
          )}
        </TooltipButton>
      )}
      <span className="modeling-summary-separator" aria-hidden="true" />
      <h1 title={processPath(context, hierarchy)}>
        {processNumber && (
          <>
            <span className="process-number">{processNumber}</span>{" "}
          </>
        )}
        {context.process.name}
        <Untranslated
          of={context.process}
          field="name"
          text={context.process.name}
        />
      </h1>
      {context.circuit && context.process.status !== "archived" ? (
        <VersionPicker
          shown={
            context.reading === "published" &&
            context.published?.status === "published"
              ? "published"
              : "draft"
          }
          published={
            context.published?.status === "published"
              ? context.published.number
              : null
          }
          inApproval={
            draft?.state === "in_approval" ||
            context.published?.status === "review"
          }
          onShow={
            onShow && context.level !== "view" && !editing && !pending
              ? onShow
              : undefined
          }
        />
      ) : (
        <span className={`badge status-${context.process.status}`}>
          {t(statusLabels[context.process.status])}
        </span>
      )}
      {context.process.status === "archived" && context.level === "manage" && (
        <Unarchive api={api} context={context} onDone={onChanged} />
      )}
      {context.process.status === "archived" && (
        <ProcessDeletion
          compact
          api={api}
          context={context}
          returnTo={returnTo}
          onDeleted={() => undefined}
        />
      )}
      {!denied && (
        <ProcessFavorite
          api={api}
          process={context.process}
          onChanged={onChanged}
        />
      )}
      <span
        role="status"
        className="modeling-sync"
        data-tone={sync.tone}
        title={t("modeling.sync.revision", {
          status: sync.label,
          revision: revision,
        })}
      >
        <span className="modeling-sync-dot" aria-hidden="true" />
        <span className="sr-only">{sync.label}</span>
        <span className="sr-only">
          {" · "}
          {t("modeling.sync.revisionShort", {
            revision: revision,
          })}
        </span>
      </span>
      {editors.length > 1 && (
        <div
          className="modeling-participants"
          aria-label={t("modeling.editor.participants")}
        >
          {editors.slice(0, 4).map((peer) => (
            <span
              key={peer.sessionId}
              title={
                peer.sessionId === live.sessionId
                  ? t("modeling.editor.you", { name: peer.name })
                  : peer.name
              }
              aria-label={
                peer.sessionId === live.sessionId
                  ? t("modeling.editor.you", { name: peer.name })
                  : peer.name
              }
              style={{ backgroundColor: peer.color }}
            >
              {initials(peer.name)}
            </span>
          ))}
          {editors.length > 4 && (
            <span className="modeling-participants-more">
              +{editors.length - 4}
            </span>
          )}
        </div>
      )}
      <span
        className="modeling-connection sr-only"
        aria-label={t("modeling.editor.collaboration")}
      >
        {live.connected
          ? t("modeling.editor.connected", {
              count: Math.max(editors.length, 1),
            })
          : t("modeling.editor.connecting")}
      </span>
    </div>
  );
}

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .slice(0, 2)
    .join("");
}
