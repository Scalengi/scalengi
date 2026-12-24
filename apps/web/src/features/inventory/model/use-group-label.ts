import { useCallback } from "react";
import { useI18n } from "../../../shared/i18n/public.js";
import type { LinkGroup } from "./relations.js";

/** The text of a group; the other one, marked as such, while its own is not written. */
export function useGroupLabel() {
  const { t } = useI18n();
  return useCallback(
    (group: Pick<LinkGroup, "label" | "forwardLabel" | "typeName">) =>
      group.label === null
        ? t("inventory.relations.reverseOf", {
            label: group.forwardLabel,
            type: group.typeName,
          })
        : `${group.label} ${group.typeName}`,
    [t],
  );
}
