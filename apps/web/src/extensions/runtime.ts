import {
  installedExtensionsSchema,
  type InstalledExtension,
} from "@scalengi/contracts";
import type {
  ModelingExtension,
  RuntimeExtension,
  WebExtension,
} from "./contract.js";

/**
 * Extensions distributed separately from the Core (ADR 0031). Their interface is an ES
 * module served on the application origin, loaded once before the first render: the list
 * never changes afterwards, which keeps the hook order of the contract stable.
 *
 * A missing or failing extension never blocks the application: it starts without it.
 */
const state: {
  described: readonly InstalledExtension[];
  shell: WebExtension[];
  modeling: ModelingExtension[];
  editor: Promise<void>;
} = { described: [], shell: [], modeling: [], editor: Promise.resolve() };

const within = <T>(promise: Promise<T>, milliseconds: number) =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("timeout")), milliseconds),
    ),
  ]);

async function listed(): Promise<readonly InstalledExtension[]> {
  const response = await fetch("/api/v1/extensions", {
    headers: { accept: "application/json" },
  });
  if (!response.ok) return [];
  return installedExtensionsSchema.parse(await response.json()).extensions;
}

async function load(described: InstalledExtension, entry: string) {
  if (described.style) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = described.style;
    document.head.append(link);
  }
  const module = (await import(/* @vite-ignore */ entry)) as {
    default?: RuntimeExtension;
  };
  const runtime = module.default;
  if (!runtime || runtime.id !== described.id)
    throw new Error("Extension module does not match its declaration");
  if (runtime.extension) {
    if (runtime.extension.id !== described.id)
      throw new Error("Extension contributes under another identifier");
    state.shell.push(runtime.extension);
  }
  // Wrapped: awaiting the load must not wait for the editor contributions.
  return { editor: runtime.loadModeling?.() };
}

export async function loadRuntimeExtensions(): Promise<void> {
  try {
    state.described = await within(listed(), 4000);
  } catch {
    return;
  }
  const loadable = state.described.filter((item) => item.entry !== null);
  if (loadable.length === 0) return;
  // The host kit is only paid for by installations that have an extension to load.
  await import("../host/install.js");
  const editors: Promise<void>[] = [];
  for (const described of loadable) {
    try {
      const { editor } = await within(load(described, described.entry!), 8000);
      if (editor)
        editors.push(
          editor.then(
            (extension) => {
              if (extension.id === described.id) state.modeling.push(extension);
            },
            () => report(described.id),
          ),
        );
    } catch {
      report(described.id);
    }
  }
  state.editor = Promise.all(editors).then(() => undefined);
}

function report(id: string) {
  console.error(`Extension ${id} is installed but its interface did not load`);
}

/** Every extension the platform declares, with or without a loaded interface. */
export const runtimeDescriptions = () => state.described;
export const runtimeExtensions = (): readonly WebExtension[] => state.shell;
export const runtimeModelingExtensions = (): readonly ModelingExtension[] =>
  state.modeling;
/** Resolves once the editor contributions of loaded extensions are available. */
export const runtimeModelingReady = () => state.editor;
