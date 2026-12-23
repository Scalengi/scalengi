import { modelingLocales } from "@scalengi/modeling/react";

/**
 * Language the Modeling package shows for an interface language. The package
 * falls back to French for a language it does not ship; English is clearer for most
 * readers. Nothing to change here once a new package version ships the language.
 */
export function modelingLocale(locale: string): string {
  return modelingLocales.some(({ code }) => code === locale) ? locale : "en";
}
