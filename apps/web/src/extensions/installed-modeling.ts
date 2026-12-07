import type { ModelingExtension } from "./contract.js";
import { feedbackModeling } from "../features/feedback/modeling.js";

/**
 * Standard edition, loaded with the editor chunk only. Order = order of the
 * toolbar actions, decorations and element sections.
 */
export const installedModelingExtensions: readonly ModelingExtension[] = [
  feedbackModeling,
];
