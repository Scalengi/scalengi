import { pseudoLocaleEnabled, pseudoText } from "./pseudo.js";
/**
 * Text supplied by a module or an extension, which the typed catalogs cannot hold
 * (ADR 0033). French is the source and always present; other languages are optional
 * and fall back to it. A plain string is shown as is, in every language.
 */
export type LocalizedText =
  string | ({ readonly fr: string } & { readonly [locale: string]: string });

export function localize(text: LocalizedText, locale: string): string {
  if (typeof text === "string") return text;
  // Recipe pseudo-language: translated texts are marked, plain ones stay visible as gaps.
  if (pseudoLocaleEnabled) return pseudoText(text["en"] ?? text.fr);
  return text[locale] ?? text.fr;
}
