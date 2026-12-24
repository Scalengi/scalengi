import type { ViewAs } from "@scalengi/contracts";
import type { useI18n } from "../../shared/i18n/public.js";
import type { OpenView } from "./view.js";

type T = ReturnType<typeof useI18n>["t"];
type Role = NonNullable<ViewAs["accessRole"]>;

/** Built-in roles follow the reader's language until someone renames them. */
export const roleName = (
  t: T,
  role: Pick<Role, "name" | "systemKey"> & { renamed?: boolean },
) =>
  role.systemKey && !role.renamed ? t(`roles.${role.systemKey}`) : role.name;

/** The two parts of a view, in words; `own` marks what stays the administrator's. */
export function viewNames(
  t: T,
  view: Pick<OpenView, "accessRoleId" | "functionId" | "names">,
) {
  const { accessRole, functions } = view.names;
  return {
    role: {
      text: accessRole ? roleName(t, accessRole) : "",
      own: view.accessRoleId === null,
    },
    function: {
      text:
        functions?.map((item) => item.name).join(", ") ||
        t("viewAs.noFunction"),
      own: view.functionId === null,
    },
  };
}
