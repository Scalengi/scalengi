import {
  localizedItem,
  useContentLanguages,
} from "../../shared/content-languages.js";
import { useCallback, useMemo } from "react";
import { inventoryLinksSchema, inventoryPageSchema } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import {
  FieldSection,
  ObjectPickerField,
  type FieldOption,
} from "../../shared/fields/public.js";
import { useI18n } from "../../shared/i18n/public.js";
import { getItemTitle } from "./model/public.js";
import {
  groupKey,
  type LinkedObject,
  type LinkGroup,
} from "./model/relations.js";
import { useGroupLabel } from "./model/use-group-label.js";

/** The relations of an object, or those a new object of the type may have. */
export function useObjectLinks(
  api: ApiClient,
  inventoryId: string,
  objectId: string | null,
) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api
        .request(
          objectId
            ? `/api/v1/inventories/${inventoryId}/objects/${objectId}/links`
            : `/api/v1/inventories/${inventoryId}/relations`,
          inventoryLinksSchema,
          { signal },
        )
        .then((answer) => answer.groups),
    [api, inventoryId, objectId],
  );
  return useResource(load);
}

/**
 * The relations of an object, apart from its attributes: one line per sentence, in both
 * directions, with links to add or remove from either side.
 */
export function ObjectRelations({
  api,
  objectId,
  resource: { state, reload },
  draft,
  onChange,
}: {
  api: ApiClient;
  objectId: string;
  resource: ReturnType<typeof useObjectLinks>;
  /** Links chosen per group; a group left alone is absent. */
  draft: Readonly<Record<string, readonly LinkedObject[]>>;
  onChange: (group: LinkGroup, links: LinkedObject[]) => void;
}) {
  const { t } = useI18n();
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const groups = state.data;
  if (!groups.length) return null;
  return (
    <FieldSection
      title={t("inventory.metamodel.relations")}
      count={groups.length}
    >
      {groups.map((group) => (
        <LinkGroupField
          key={groupKey(group)}
          api={api}
          objectId={objectId}
          group={group}
          links={draft[groupKey(group)] ?? group.links}
          onChange={(links) => onChange(group, links)}
        />
      ))}
    </FieldSection>
  );
}

function LinkGroupField({
  api,
  objectId,
  group,
  links,
  onChange,
}: {
  api: ApiClient;
  objectId: string;
  group: LinkGroup;
  links: readonly LinkedObject[];
  onChange: (links: LinkedObject[]) => void;
}) {
  const { t } = useI18n();
  const label = useGroupLabel()(group);
  const { typeId } = group;
  const { locale: language } = useContentLanguages();
  const search = useCallback(
    async (text: string, signal: AbortSignal): Promise<FieldOption[]> => {
      const page = await api.request(
        `/api/v1/inventories/${typeId}/objects?${new URLSearchParams({
          search: text,
          page: "1",
          limit: "20",
        }).toString()}`,
        inventoryPageSchema,
        { signal },
      );
      return page.items
        .filter((o) => o.id !== objectId)
        .map((o) => ({
          id: o.id,
          label: getItemTitle(localizedItem(o, language), page.inventory),
        }));
    },
    [api, typeId, objectId, language],
  );
  const value = useMemo(
    () => links.map((l) => ({ id: l.id, label: l.name })),
    [links],
  );
  const more = group.total - group.links.length;
  // The other end's own requirement is a reminder: it never blocks this object.
  const expected =
    group.required && group.direction === "reverse" && !links.length;
  if (!group.editable)
    return (
      <div className="object-value">
        <span className="object-value-label">{label}</span>
        {links.length ? (
          <span className="object-value-chips">
            {links.map((l) => (
              <span key={l.id} className="object-value-chip">
                {l.name}
              </span>
            ))}
            {more > 0 && (
              <small className="muted">
                {t("inventory.relations.more", { count: more })}
              </small>
            )}
          </span>
        ) : (
          <span className="object-value-empty">
            {t("inventory.fields.empty")}
          </span>
        )}
      </div>
    );
  return (
    <ObjectPickerField
      label={label}
      multiple={group.multiple}
      required={group.required && group.direction !== "reverse"}
      hint={
        more > 0
          ? t("inventory.relations.more", { count: more })
          : expected
            ? t("inventory.relations.expected")
            : group.description || undefined
      }
      value={value}
      onChange={(next) =>
        onChange(next.map((o) => ({ id: o.id, name: o.label })))
      }
      search={search}
      texts={{
        search: t("inventory.fields.searchObjects"),
        noMatch: t("inventory.fields.noMatch"),
        remove: (name) => t("inventory.fields.remove", { name }),
        failed: t("inventory.fields.searchFailed"),
      }}
    />
  );
}
