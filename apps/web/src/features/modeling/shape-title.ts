import {
  createModelingTranslator,
  type ModelingTranslator,
} from "@scalengi/modeling/react";
import { modelingLocale } from "./modeling-locale.js";
import { registry } from "./registry.js";

const translators = new Map<string, ModelingTranslator>();

/**
 * The title of a shape type in the interface language. The package keys
 * its library labels by their French text; without this, an English panel or RACI
 * matrix showed « Tâche utilisateur ».
 */
export function shapeTitle(shapeId: string | undefined, locale: string) {
  const title = shapeId ? registry.get(shapeId)?.title : undefined;
  if (!title) return undefined;
  let t = translators.get(locale);
  if (!t) {
    t = createModelingTranslator(modelingLocale(locale));
    translators.set(locale, t);
  }
  return t(title);
}
