import {
  createModelingTranslator,
  translateDiagnostic,
} from "@scalengi/modeling/react";
import { modelingLocale } from "./modeling-locale.js";

/**
 * Modeling refusals and converter warnings in the workspace language. They
 * carry a stable code; without a translation, Modeling's French default is
 * shown. Anything else falls back to the given text.
 */
export function modelingText(
  locale: string,
  value: unknown,
  fallback?: string,
): string {
  return translateDiagnostic(
    createModelingTranslator(modelingLocale(locale)),
    value,
    fallback,
  );
}

export function modelingTexts(
  locale: string,
  values: readonly unknown[],
): string[] {
  const t = createModelingTranslator(modelingLocale(locale));
  return values.map((value) => translateDiagnostic(t, value));
}
