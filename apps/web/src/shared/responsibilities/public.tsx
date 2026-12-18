import { useCallback, useEffect, useRef, useState } from "react";
import {
  PropertyList,
  PropertyRow,
  PropertyAddButton,
  PropertyRemoveButton,
  PropertyCombobox,
  useAnchoredPropertyMenu,
} from "../property-controls/public.js";
import {
  ChevronDown,
  Eye,
  Lock,
  Shield,
  TrendingUp,
  Users,
  X,
  Zap,
} from "lucide-react";
import type {
  ResponsibilityAssignment,
  ResponsibilityItem,
} from "@scalengi/contracts";
import { useWorkspaceModeBlock } from "../workspace-mode/public.js";
import { ErrorNotice } from "../ui.js";
import "./style.css";
import { useI18n } from "../i18n/public.js";
import { ChoiceMenu } from "../overlays/public.js";

export type ResponsibilitySubject = {
  id: string;
  type: "user" | "role";
  label: string;
  caption?: string;
};
export type ResponsibilitySubjectLoader = (
  type: "user" | "role",
  search: string,
  signal: AbortSignal,
) => Promise<ResponsibilitySubject[]>;
/** Icons of the four responsibility types; their names are in the catalogs. */
export const responsibilityRoles = {
  executor: { icon: Zap },
  supervisor: { icon: Shield },
  improver: { icon: TrendingUp },
  viewer: { icon: Eye },
};
/** Subject types offered for new assignments; both unless a mode narrows it. */
export type ResponsibilitySubjectTypes = readonly ("user" | "role")[];
const allSubjectTypes: ResponsibilitySubjectTypes = ["user", "role"];
const key = (item: ResponsibilityAssignment) =>
  `${item.type}:${item.subjectType}:${item.subjectId}`;

/** Controlled resource-independent UI; adapters own storage and authorization. */
export function ResponsibilityEditor({
  direct,
  inherited = [],
  readOnly = false,
  busy = false,
  showRoleLabel = false,
  subjectTypes = allSubjectTypes,
  loadSubjects,
  onAdd,
  onRemove,
}: {
  direct: readonly ResponsibilityItem[];
  inherited?: readonly ResponsibilityItem[];
  readOnly?: boolean;
  busy?: boolean;
  showRoleLabel?: boolean;
  /**
   * Subject types the organization's responsibility mode offers.
   * Existing assignments of another type stay listed, marked, removable.
   */
  subjectTypes?: ResponsibilitySubjectTypes;
  loadSubjects: ResponsibilitySubjectLoader;
  onAdd: (assignment: ResponsibilityAssignment) => Promise<void>;
  onRemove: (assignment: ResponsibilityAssignment) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const { t } = useI18n();
  useWorkspaceModeBlock(adding || busy);
  const [type, setType] =
    useState<ResponsibilityAssignment["type"]>("executor");
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const wasAdding = useRef(false);
  useEffect(() => {
    if (wasAdding.current && !adding) addButton.current?.focus();
    wasAdding.current = adding;
  }, [adding]);
  const menuRef = useRef<HTMLDivElement>(null);
  const roleTrigger = useRef<HTMLButtonElement>(null);
  const roleMenu = useRef<HTMLDivElement>(null);
  useAnchoredPropertyMenu(menu, roleTrigger, roleMenu);
  const ActiveIcon = responsibilityRoles[type].icon;
  useEffect(() => {
    if (readOnly) {
      setAdding(false);
      setMenu(false);
    }
  }, [readOnly]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(false);
    };
    if (menu) document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);
  async function mutate(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause);
    }
  }
  return (
    <PropertyList
      className="responsibility-editor"
      aria-label={t("modeling.responsibilities.region")}
    >
      {error != null &&
        (typeof error === "string" ? (
          <p role="alert">{error}</p>
        ) : (
          <ErrorNotice error={error} />
        ))}
      {!direct.length && !inherited.length && readOnly && (
        <p className="responsibility-empty">
          {t("modeling.responsibilities.none")}
        </p>
      )}
      <div className="responsibility-rows">
        {[...inherited, ...direct].map((item) => {
          const isInherited = item.inheritedFrom !== null;
          const config = responsibilityRoles[item.type];
          const Icon = config.icon;
          const roleLabel = t(`modeling.responsibilities.roles.${item.type}`);
          return (
            <PropertyRow
              className={`responsibility-row ${isInherited ? "responsibility-inherited" : ""}`}
              key={`${item.elementId}:${key(item)}`}
            >
              <span
                className={`responsibility-indicator responsibility-${item.type} ${showRoleLabel ? "responsibility-labelled" : ""}`}
                title={roleLabel}
                aria-label={roleLabel}
              >
                <Icon size={12} />
                {showRoleLabel && roleLabel}
              </span>
              <span
                className={`responsibility-avatar ${item.subjectType === "role" ? "responsibility-function" : ""}`}
              >
                {item.subjectType === "role" ? (
                  <Users size={10} />
                ) : (
                  item.label.slice(0, 2).toUpperCase()
                )}
              </span>
              <span className="responsibility-name" title={item.label}>
                {item.label}
              </span>
              {!subjectTypes.includes(item.subjectType) && (
                <span
                  className="responsibility-off-mode"
                  title={t(
                    item.subjectType === "user"
                      ? "modeling.responsibilities.offModeUsers"
                      : "modeling.responsibilities.offModeFunctions",
                  )}
                >
                  {t("modeling.responsibilities.offMode")}
                </span>
              )}
              {isInherited && (
                <Lock
                  size={10}
                  aria-label={t("modeling.raci.inheritedFrom", {
                    name:
                      item.inheritedFrom ||
                      t("modeling.responsibilities.thisContainer"),
                  })}
                >
                  <title>
                    {t("modeling.raci.inheritedFrom", {
                      name:
                        item.inheritedFrom ||
                        t("modeling.responsibilities.thisContainer"),
                    })}
                  </title>
                </Lock>
              )}
              {!readOnly && !isInherited && (
                <PropertyRemoveButton
                  className="responsibility-remove"
                  disabled={busy}
                  aria-label={t("modeling.responsibilities.remove", {
                    role: roleLabel,
                    name: item.label,
                  })}
                  onClick={() => void mutate(() => onRemove(item))}
                />
              )}
            </PropertyRow>
          );
        })}
      </div>
      {!readOnly &&
        (adding ? (
          <div className="responsibility-add-row">
            <div className="responsibility-role-picker" ref={menuRef}>
              <button
                type="button"
                ref={roleTrigger}
                className={`responsibility-role-trigger responsibility-${type}`}
                disabled={busy}
                aria-label={t("modeling.responsibilities.typeOf", {
                  role: t(`modeling.responsibilities.roles.${type}`),
                })}
                aria-expanded={menu}
                onClick={() => setMenu(!menu)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setMenu(false);
                  }
                }}
              >
                <ActiveIcon size={14} />
                <ChevronDown size={12} />
              </button>
              {menu && (
                <div
                  popover="manual"
                  ref={roleMenu}
                  className="responsibility-role-menu"
                  aria-label={t("modeling.responsibilities.type")}
                >
                  <ChoiceMenu
                    label={t("modeling.responsibilities.type")}
                    selectedId={type}
                    onChoose={(id) => setType(id as typeof type)}
                    onClose={() => {
                      setMenu(false);
                      roleTrigger.current?.focus();
                    }}
                    items={Object.entries(responsibilityRoles).map(
                      ([id, role]) => {
                        const Icon = role.icon;
                        const name = t(
                          `modeling.responsibilities.roles.${id as keyof typeof responsibilityRoles}`,
                        );
                        return {
                          id,
                          textValue: name,
                          content: (
                            <>
                              <span
                                className={`responsibility-indicator responsibility-${id}`}
                              >
                                <Icon size={12} />
                              </span>
                              {name}
                            </>
                          ),
                        };
                      },
                    )}
                  />
                </div>
              )}
            </div>
            <UserRoleCombobox
              disabled={busy}
              types={subjectTypes}
              loadSubjects={loadSubjects}
              onSelect={async (subject) => {
                const assignment = {
                  type,
                  subjectType: subject.type,
                  subjectId: subject.id,
                };
                if (direct.some((item) => key(item) === key(assignment))) {
                  setError(t("modeling.responsibilities.duplicate"));
                  return;
                }
                await mutate(async () => {
                  await onAdd(assignment);
                  setAdding(false);
                  addButton.current?.focus();
                });
              }}
            />
            <button
              type="button"
              className="responsibility-close"
              aria-label={t("modeling.responsibilities.cancelAdd")}
              disabled={busy}
              onClick={() => {
                setAdding(false);
                addButton.current?.focus();
              }}
            >
              <X size={16} />
            </button>
          </div>
        ) : (
          <PropertyAddButton
            ref={addButton}
            className="responsibility-add"
            disabled={busy || direct.length >= 32 || !subjectTypes.length}
            onClick={() => setAdding(true)}
          >
            {t("modeling.responsibilities.add")}
          </PropertyAddButton>
        ))}
    </PropertyList>
  );
}

export function UserRoleCombobox({
  loadSubjects,
  onSelect,
  disabled = false,
  types = allSubjectTypes,
}: {
  loadSubjects: ResponsibilitySubjectLoader;
  onSelect: (subject: ResponsibilitySubject) => Promise<void>;
  disabled?: boolean;
  /** Subject types offered; tabs appear only when there are two. */
  types?: ResponsibilitySubjectTypes;
}) {
  const [chosen, setType] = useState<"user" | "role">(types[0] ?? "user");
  const type = types.includes(chosen) ? chosen : (types[0] ?? "user");
  const { t } = useI18n();
  const single = types.length === 1;
  const load = useCallback(
    async (query: string, _page: number, signal: AbortSignal) => ({
      items: await loadSubjects(type, query, signal),
    }),
    [type, loadSubjects],
  );
  return (
    <PropertyCombobox
      className="responsibility-combobox"
      label={
        single
          ? t(
              type === "user"
                ? "modeling.responsibilities.chooseUser"
                : "modeling.responsibilities.chooseFunction",
            )
          : t("modeling.responsibilities.choose")
      }
      searchLabel={
        single
          ? t(
              type === "user"
                ? "modeling.responsibilities.searchUser"
                : "modeling.responsibilities.searchFunction",
            )
          : t("modeling.responsibilities.search")
      }
      listLabel={
        type === "user"
          ? t("modeling.responsibilities.users")
          : t("modeling.responsibilities.functions")
      }
      resetKey={type}
      disabled={disabled}
      loadOptions={load}
      onSelect={onSelect}
      renderIcon={(option) => (
        <span className="responsibility-avatar">
          {option.type === "user" ? (
            option.label.slice(0, 2).toUpperCase()
          ) : (
            <Shield size={14} />
          )}
        </span>
      )}
      before={
        !single && (
          <div
            className="responsibility-subject-tabs"
            role="group"
            aria-label={t("modeling.responsibilities.subject")}
          >
            {types.map((kind) => {
              const Icon = kind === "user" ? Users : Shield;
              const label =
                kind === "user"
                  ? t("modeling.responsibilities.users")
                  : t("modeling.responsibilities.functions");
              return (
                <button
                  type="button"
                  key={kind}
                  disabled={disabled}
                  aria-label={label}
                  aria-pressed={type === kind}
                  title={label}
                  onClick={() => setType(kind)}
                >
                  <Icon size={16} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        )
      }
    />
  );
}
