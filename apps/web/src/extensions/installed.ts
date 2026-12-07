import type { WebExtension } from "./contract.js";
import { inventoryExtension } from "../features/inventory/extension.js";
import { feedbackExtension } from "../features/feedback/extension.js";

/**
 * Standard edition. With `installed.core.ts`, the only file of the web application
 * allowed to import the shell modules of the Core. Navigation order comes from each entry's
 * `order`; editor contributions are composed in `installed-modeling.ts`.
 * Every installed module is listed, even without shell contribution, so
 * that its organization switch is offered.
 */
export const installedExtensions: readonly WebExtension[] = [
  inventoryExtension,
  feedbackExtension,
];
