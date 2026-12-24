import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  supportedLocales,
  type LanguageSettings,
  type Locale,
  type Preferences,
} from "@scalengi/contracts";
import {
  catalogFor,
  loadedCatalogFor,
  setActiveCatalog,
  sourceCatalog,
  translate,
  type Catalog,
  type MessageKey,
  type MessageParams,
} from "./catalog.js";
import { localize, type LocalizedText } from "./localized.js";
export type { MessageKey, MessageParams, Messages } from "./catalog.js";

/** Native names: a language is always offered in its own words, never translated. */
export const localeNames: Readonly<Record<Locale, string>> = {
  fr: "Français",
  en: "English",
  es: "Español",
  de: "Deutsch",
};

function isLocale(value: string): value is Locale {
  return (supportedLocales as readonly string[]).includes(value);
}
/** Language of the instance (`SCALENGI_DEFAULT_LANGUAGE`): English until the server says otherwise. */
let instanceLocale: Locale = "en";
/** Called once the server's capabilities are known. */
export function setInstanceLocale(locale: Locale) {
  instanceLocale = locale;
}
/**
 * Before sign-in or without organization: the browser's first shipped language, else the
 * instance language (English on a fresh installation).
 */
export function browserLocale(
  languages: readonly string[] = typeof navigator === "undefined"
    ? []
    : navigator.languages,
  fallback: Locale = instanceLocale,
): Locale {
  for (const language of languages) {
    const base = language.toLowerCase().split("-")[0] ?? "";
    if (isLocale(base)) return base;
  }
  return fallback;
}
/** Personal choice when the organization offers it, otherwise the organization's default. */
export function resolveLocale(
  preference: Preferences["locale"],
  languages: LanguageSettings | undefined,
): Locale {
  if (!languages)
    return preference === "organization" ? browserLocale() : preference;
  return preference !== "organization" &&
    languages.available.includes(preference)
    ? preference
    : languages.default;
}

export type I18n = {
  locale: Locale;
  t: (key: MessageKey, params?: MessageParams) => string;
  formatDate: (
    value: Date | string,
    options?: Intl.DateTimeFormatOptions,
  ) => string;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
};
function bind(catalog: Catalog): I18n {
  return {
    locale: catalog.locale,
    t: (key, params) => translate(catalog, key, params),
    formatDate: (value, options) =>
      new Intl.DateTimeFormat(catalog.locale, options).format(
        typeof value === "string" ? new Date(value) : value,
      ),
    formatNumber: (value, options) =>
      new Intl.NumberFormat(catalog.locale, options).format(value),
  };
}
const I18nContext = createContext<I18n>(bind(sourceCatalog));
export function useI18n() {
  return useContext(I18nContext);
}

/**
 * Changing language swaps the catalog in context only: the tree below is never remounted,
 * so an open canvas keeps its camera, selection and revision. Until another language's
 * chunk arrives, the previous catalog stays on screen.
 */
export function I18nProvider({
  locale,
  children,
}: {
  locale: Locale;
  children: ReactNode;
}) {
  const [catalog, setCatalog] = useState<Catalog>(
    () => loadedCatalogFor(locale) ?? sourceCatalog,
  );
  useEffect(() => {
    if (catalog === loadedCatalogFor(locale)) return;
    let live = true;
    catalogFor(locale).then(
      (next) => {
        if (live) setCatalog(next);
      },
      () => {
        /* The chunk is unavailable (offline): the current language stays usable. */
      },
    );
    return () => {
      live = false;
    };
  }, [locale, catalog]);
  // Read during render by API error messages below this provider.
  setActiveCatalog(catalog);
  useLayoutEffect(() => {
    setActiveCatalog(catalog);
    document.documentElement.lang = catalog.locale;
  }, [catalog]);
  const value = useMemo(() => bind(catalog), [catalog]);
  return <I18nContext value={value}>{children}</I18nContext>;
}

export { localize, type LocalizedText };
export { pseudoLocaleEnabled, pseudoText } from "./pseudo.js";
/** Language of the interface, for components that format or choose texts themselves. */
export function useLocale(): Locale {
  return useI18n().locale;
}
/** Resolves a module or extension text in the interface language. */
export function useLocalize(): (text: LocalizedText) => string {
  const { locale } = useI18n();
  return useCallback((text: LocalizedText) => localize(text, locale), [locale]);
}
