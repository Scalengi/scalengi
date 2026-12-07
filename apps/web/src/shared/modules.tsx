import { createContext, useContext } from "react";
import { useI18n } from "./i18n/public.js";
import {
  defaultOrganizationModules,
  type OrganizationModules,
} from "@scalengi/contracts";
export const OrganizationModulesContext = createContext<OrganizationModules>(
  defaultOrganizationModules,
);
export const useOrganizationModules = () =>
  useContext(OrganizationModulesContext);
export function ModuleUnavailable() {
  const { t } = useI18n();
  return (
    <div className="settings-page">
      <h1>{t("shell.moduleDisabledTitle")}</h1>
      <p>{t("shell.moduleDisabledBody")}</p>
    </div>
  );
}
