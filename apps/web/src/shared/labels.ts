import type { MessageKey } from "./i18n/catalog.js";

/** Message keys of shared labels: render them with `t(...)` (ADR 0033). */
export const statusLabels = {
  draft: "labels.status.draft",
  active: "labels.status.active",
  review: "labels.status.review",
  archived: "labels.status.archived",
} as const satisfies Record<string, MessageKey>;
export const permissionLabels = {
  view: "labels.permission.view",
  create_process: "labels.permission.create_process",
  manage: "labels.permission.manage",
} as const satisfies Record<string, MessageKey>;

export const libraryLabels = {
  diagram: "labels.library.diagram",
  bpmn: "labels.library.bpmn",
  archimate: "labels.library.archimate",
  organization: "labels.library.organization",
  capabilities: "labels.library.capabilities",
  sipoc: "labels.library.sipoc",
  c4: "labels.library.c4",
  grafcet: "labels.library.grafcet",
  uml: "labels.library.uml",
  pid: "labels.library.pid",
  "code-architecture": "labels.library.codeArchitecture",
  "frontend-structure": "labels.library.frontendStructure",
  display: "labels.library.display",
} as const satisfies Record<string, MessageKey>;
