/**
 * Names and texts in several languages (ADR 0057). The server answers a diagram's name and
 * description in the language of the page; the values of an inventory object always are the
 * reference, and the page lays its translation over them. A form edits the reference, and
 * its "Translations" section the other languages.
 */
import { createContext, useContext, useMemo } from "react";
import {
  noContentLanguages,
  type ContentLanguages,
  type InventoryDefinition,
  type InventoryObject,
  type Locale,
  type Process,
} from "@scalengi/contracts";
import { localeNames, useI18n } from "./i18n/public.js";
import { Field } from "./ui.js";
import "./content-languages.css";

export const ContentLanguagesContext =
  createContext<ContentLanguages>(noContentLanguages);

/** The language to ask the server for: the page's, when the organization translates into it. */
export function contentLocale(
  content: ContentLanguages | undefined,
  locale: Locale,
): Locale | null {
  return content?.enabled && content.languages.includes(locale) ? locale : null;
}
/** The option of the organization, and the translated language this page reads, if any. */
export function useContentLanguages() {
  const content = useContext(ContentLanguagesContext);
  const { locale } = useI18n();
  return useMemo(
    () => ({ ...content, locale: contentLocale(content, locale) }),
    [content, locale],
  );
}

type Texts = Readonly<Record<string, string | undefined>>;
export type Translations = Readonly<Partial<Record<Locale, Texts | undefined>>>;

/** Only the texts filled in, as the server keeps them. */
export function filledTranslations(
  translations: Translations | undefined,
): Partial<Record<Locale, Record<string, string>>> {
  return Object.fromEntries(
    Object.entries(translations ?? {})
      .map(
        ([locale, texts]) =>
          [
            locale,
            Object.fromEntries(
              Object.entries(texts ?? {}).filter(([, text]) => text?.trim()),
            ),
          ] as const,
      )
      .filter(([, texts]) => Object.keys(texts).length),
  );
}
export const sameTranslations = (
  a: Translations | undefined,
  b: Translations | undefined,
) => {
  const flat = (value: Translations | undefined) =>
    Object.entries(filledTranslations(value))
      .flatMap(([locale, texts]) =>
        Object.entries(texts).map(([key, text]) => `${locale}.${key}=${text}`),
      )
      .sort()
      .join("\n");
  return flat(a) === flat(b);
};

/** The name and description as entered, for the forms: never the text of the page. */
export const enteredTexts = (
  process: Pick<Process, "name" | "description" | "reference">,
) =>
  process.reference ?? { name: process.name, description: process.description };

/** Whether an attribute holds a text people translate. */
export const translatable = (
  attribute: Pick<InventoryDefinition["attributes"][number], "type">,
) => attribute.type === "text" || attribute.type === "long_text";

/** The object in the language of the page: its translated texts laid over the reference. */
export function localizedItem<
  T extends Pick<InventoryObject, "values" | "translations">,
>(item: T, locale: Locale | null): T {
  const texts = locale && item.translations?.[locale];
  return texts ? { ...item, values: { ...item.values, ...texts } } : item;
}

/**
 * The mark of a text shown in the reference because nobody translated it into the language
 * of the page. Nothing when there is nothing to translate.
 */
export function Untranslated({
  of,
  field,
  text,
}: {
  of: { readonly translations?: Translations | undefined };
  field: string;
  /** The reference text; empty, it needs no translation. */
  text: unknown;
}) {
  const { t } = useI18n();
  const content = useContentLanguages();
  if (
    !content.locale ||
    typeof text !== "string" ||
    !text.trim() ||
    of.translations?.[content.locale]?.[field]
  )
    return null;
  const label = t("content.untranslated", {
    language: localeNames[content.reference],
  });
  return (
    <abbr className="untranslated" title={label} aria-label={label}>
      {content.reference.toUpperCase()}
    </abbr>
  );
}

export type TranslatedField = {
  readonly key: string;
  readonly label: string;
  readonly multiline?: boolean;
  readonly maxLength: number;
  /** The reference, shown as an example in the empty field. */
  readonly source: string;
};
/** One field per language and text. An empty one shows the reference to its readers. */
export function TranslationsSection({
  fields,
  value,
  onChange,
}: {
  fields: readonly TranslatedField[];
  value: Translations | undefined;
  onChange: (value: Translations) => void;
}) {
  const { t } = useI18n();
  const content = useContentLanguages();
  if (!content.enabled || !fields.length) return null;
  const done = content.languages.filter((locale) =>
    fields.every(
      (field) => !field.source.trim() || value?.[locale]?.[field.key]?.trim(),
    ),
  ).length;
  return (
    <details className="translations">
      <summary>
        <span>{t("content.title")}</span>{" "}
        <small>
          {t("content.progress", { done, total: content.languages.length })}
        </small>
      </summary>
      <p className="muted small">
        {t("content.hint", { language: localeNames[content.reference] })}
      </p>
      {content.languages.map((locale) => (
        <fieldset key={locale} className="translations-language">
          <legend lang={locale}>{localeNames[locale]}</legend>
          {fields.map((field) => {
            const common = {
              lang: locale,
              maxLength: field.maxLength,
              placeholder: field.source,
              value: value?.[locale]?.[field.key] ?? "",
              "aria-label": t("content.field", {
                field: field.label,
                language: localeNames[locale],
              }),
              onChange: (event: { target: { value: string } }) =>
                onChange({
                  ...value,
                  [locale]: {
                    ...value?.[locale],
                    [field.key]: event.target.value,
                  },
                }),
            };
            return (
              <Field key={field.key} label={field.label}>
                {field.multiline ? (
                  <textarea {...common} />
                ) : (
                  <input {...common} />
                )}
              </Field>
            );
          })}
        </fieldset>
      ))}
    </details>
  );
}
/** The translated fields of a diagram or a catalog entry. */
export function useProcessTranslations(texts: {
  name: string;
  description: string;
}): TranslatedField[] {
  const { t } = useI18n();
  return [
    {
      key: "name",
      label: t("common.name"),
      maxLength: 120,
      source: texts.name,
    },
    {
      key: "description",
      label: t("catalog.form.descriptionLabel"),
      multiline: true,
      maxLength: 4000,
      source: texts.description,
    },
  ];
}
