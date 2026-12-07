import type { WebExtension } from "./contract.js";
import { inventoryExtension } from "../features/inventory/extension.js";

/**
 * Open source core edition: the platform, Modeling, and Inventory, which
 * belongs to the core (ADR 0034) and keeps its organization switch.
 */
export const installedExtensions: readonly WebExtension[] = [
  inventoryExtension,
];
