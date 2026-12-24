import type { Locale } from "@scalengi/contracts";
import { fr } from "./messages/fr.js";
import { pseudoLocaleEnabled, pseudoMessages } from "./pseudo.js";

/** Plural forms of `Intl.PluralRules`; `other` is always required. */
export type PluralForms = {
  readonly zero?: string;
  readonly one?: string;
  readonly two?: string;
  readonly few?: string;
  readonly many?: string;
  readonly other: string;
};
type Shape<T> = {
  readonly [K in keyof T]: T[K] extends string
    ? string
    : T[K] extends { readonly other: string }
      ? PluralForms
      : Shape<T[K]>;
};
/** Every language must provide exactly the keys of the French source (ADR 0033). */
export type Messages = Shape<typeof fr>;
type Keys<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string | { readonly other: string }
    ? `${Prefix}${K}`
    : Keys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];
export type MessageKey = Keys<typeof fr>;
export type MessageParams = Readonly<Record<string, string | number>>;

export type Catalog = { readonly locale: Locale; readonly messages: Messages };
export const sourceCatalog: Catalog = { locale: "fr", messages: fr };

function lookup(messages: Messages, key: string): unknown {
  let value: unknown = messages;
  for (const part of key.split(".")) {
    if (typeof value !== "object" || value === null) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}
function interpolate(message: string, params: MessageParams | undefined) {
  if (!params) return message;
  return message.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}
/** Resolves a key in a catalog, falling back to French so a gap never shows a raw key. */
export function translate(
  catalog: Catalog,
  key: MessageKey,
  params?: MessageParams,
): string {
  const found =
    lookup(catalog.messages, key) ?? lookup(sourceCatalog.messages, key);
  if (typeof found === "string") return interpolate(found, params);
  if (typeof found === "object" && found !== null && "other" in found) {
    const forms = found as PluralForms;
    const count = Number(params?.["count"] ?? 0);
    const rule = new Intl.PluralRules(catalog.locale).select(count);
    const form = (count === 0 ? forms.zero : undefined) ?? forms[rule];
    return interpolate(form ?? forms.other, params);
  }
  return key;
}

const loaders: Record<Exclude<Locale, "fr">, () => Promise<Messages>> = {
  en: () => import("./messages/en.js").then((module) => module.en),
  es: () => import("./messages/es.js").then((module) => module.es),
  de: () => import("./messages/de.js").then((module) => module.de),
};
const loaded = new Map<Locale, Catalog>([["fr", sourceCatalog]]);
/** Already loaded catalog, if any: lets a provider render without a loading frame. */
export function loadedCatalog(locale: Locale) {
  return loaded.get(locale);
}
/** Each non-source language is its own lazily loaded chunk. */
export async function loadCatalog(locale: Locale): Promise<Catalog> {
  const cached = loaded.get(locale);
  if (cached) return cached;
  if (locale === "fr") return sourceCatalog;
  const messages = await loaders[locale]();
  const catalog = { locale, messages };
  loaded.set(locale, catalog);
  return catalog;
}
/**
 * Recipe pseudo-language: English texts accented and lengthened, whatever
 * language the organization chose. Dates and numbers keep the English format.
 */
async function loadPseudoCatalog(): Promise<Catalog> {
  const cached = loaded.get(PSEUDO);
  if (cached) return cached;
  const catalog: Catalog = {
    locale: "en",
    messages: pseudoMessages(await loaders.en()),
  };
  loaded.set(PSEUDO, catalog);
  return catalog;
}
const PSEUDO = "xx" as Locale;
/** The catalog a provider shows for a language: the pseudo-language replaces any. */
export function catalogFor(locale: Locale): Promise<Catalog> {
  return pseudoLocaleEnabled ? loadPseudoCatalog() : loadCatalog(locale);
}
/** Already loaded catalog for a provider, if any. */
export function loadedCatalogFor(locale: Locale) {
  return loaded.get(pseudoLocaleEnabled ? PSEUDO : locale);
}

// Code outside React (API error messages) reads the catalog the closest provider renders with.
let active: Catalog = sourceCatalog;
export function activeCatalog() {
  return active;
}
export function setActiveCatalog(catalog: Catalog) {
  active = catalog;
}
