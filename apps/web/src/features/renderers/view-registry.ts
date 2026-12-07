import type { ComponentType } from "react";
import type { ViewConfiguration } from "./configuration.js";
import type { ViewDataset } from "./types.js";

/** Renderers kept in V1: feedback verbatims and the inventory metamodel. */
export type ViewType = "verbatim-cloud" | "si-metamodel";

export interface ViewRendererProps {
  data: ViewDataset;
  configuration?: ViewConfiguration;
  /** Optional navigation to the host's authorized object detail. */
  onOpenItem?: ((id: string) => void) | undefined;
  /** Item the host shows in its own detail panel; the renderer highlights it. */
  selectedItemId?: string | undefined;
}

export interface ViewPreset {
  id: string;
  title: string;
  description: string;
  createConfiguration: () => ViewConfiguration;
}

export interface ViewDefinition {
  id: ViewType;
  title: string;
  shortTitle: string;
  description: string;
  icon: "users" | "cloud" | "boxes" | "network";
  presets?: ViewPreset[];
  component: ComponentType<ViewRendererProps>;
  /** `provided`: the repository must supply the structure of the view. */
  report: { configuration: "automatic" | "provided"; reason?: string };
  createDefaultConfiguration: () => ViewConfiguration;
}

export class ViewRegistry {
  private readonly definitions = new Map<string, ViewDefinition>();

  constructor(definitions: readonly ViewDefinition[]) {
    for (const definition of definitions) {
      if (this.definitions.has(definition.id))
        throw new Error(`La vue "${definition.id}" est déjà enregistrée.`);
      this.definitions.set(definition.id, Object.freeze(definition));
    }
  }

  /** Undefined for a saved report whose view is no longer offered. */
  get(id: string): ViewDefinition | undefined {
    return this.definitions.get(id);
  }

  has(id: string): id is ViewType {
    return this.definitions.has(id);
  }

  list(): ViewDefinition[] {
    return [...this.definitions.values()];
  }
}
