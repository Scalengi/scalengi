import { useRef, useState } from "react";
import {
  processTranslationsSchema,
  type ProcessContext,
} from "@scalengi/contracts";
import {
  enteredTexts,
  sameTranslations,
} from "../../shared/content-languages.js";
import { statusLabels } from "../../shared/labels.js";

type Metadata = Pick<
  ProcessContext["process"],
  "name" | "description" | "status" | "version" | "categoryId" | "translations"
>;
export type MetadataDraft = { original: Metadata; values: Metadata };

function isMetadata(value: unknown): value is Metadata {
  if (!value || typeof value !== "object") return false;
  return (
    "name" in value &&
    typeof value.name === "string" &&
    value.name.length <= 120 &&
    "description" in value &&
    typeof value.description === "string" &&
    value.description.length <= 4000 &&
    "status" in value &&
    typeof value.status === "string" &&
    Object.hasOwn(statusLabels, value.status) &&
    "version" in value &&
    typeof value.version === "number" &&
    Number.isSafeInteger(value.version) &&
    value.version > 0 &&
    "categoryId" in value &&
    (value.categoryId === null || typeof value.categoryId === "string") &&
    (!("translations" in value) ||
      processTranslationsSchema.safeParse(value.translations).success)
  );
}

function restoreDraft(key: string): MetadataDraft | null {
  try {
    const raw = sessionStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (
      parsed &&
      typeof parsed === "object" &&
      "original" in parsed &&
      "values" in parsed &&
      isMetadata(parsed.original) &&
      isMetadata(parsed.values)
    )
      return { original: parsed.original, values: parsed.values };
  } catch {
    // A disabled or invalid browser cache never replaces the server's process context.
  }
  return null;
}

export function useMetadataDraft(
  storageKey: string,
  process: ProcessContext["process"],
) {
  const key = `${storageKey}:metadata-draft`;
  const [draft, setDraft] = useState<MetadataDraft | null>(() =>
    restoreDraft(key),
  );
  const [storageFailed, setStorageFailed] = useState(false);
  const current = useRef(draft);
  function replace(next: MetadataDraft | null) {
    current.current = next;
    setDraft(next);
    try {
      if (next) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }
  // The record edits the texts as entered, whatever the language of the page.
  const stored: Metadata = {
    ...enteredTexts(process),
    status: process.status,
    version: process.version,
    categoryId: process.categoryId,
    ...(process.translations ? { translations: process.translations } : {}),
  };
  function update(values: Metadata) {
    const original = draft?.original ?? stored;
    replace(
      values.name === original.name &&
        values.description === original.description &&
        values.status === original.status &&
        (values.categoryId ?? null) === (original.categoryId ?? null) &&
        sameTranslations(values.translations, original.translations)
        ? null
        : { original, values },
    );
  }
  return {
    draft,
    current,
    storageFailed,
    values: draft?.values ?? stored,
    update,
    discard: () => replace(null),
  };
}
