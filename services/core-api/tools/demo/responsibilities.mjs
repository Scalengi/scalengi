// RACI and links between processes, keyed by "<catalog key>/<French process name>".
// Kept light on purpose: a diagram is read first as a process, so each one carries only a
// few badges (no responsibility on pools, lane functions on a few diagrams only).
// - lanes: function executing each BPMN lane, inherited by the tasks it holds (null: a system lane);
// - pool: responsibilities of the whole process, inherited by every element of the pool;
// - nodes: direct responsibilities on an element, by its key in catalogs.mjs;
// - links: an element opens another process, named the same way;
// - objects: inventory objects an element stands for, "<inventory>/<key>".
//   "pool" and "lane:<i>" name the pool and the lanes of a BPMN diagram.
// Types: executor (R), supervisor (A), improver (C), viewer (I). A value is a function key or a list.
export const responsibilities = {
  "bpmn/Traiter une commande client": {
    nodes: {
      produce: { supervisor: "plant-manager" },
    },
    links: { produce: "bpmn/Planifier et exécuter la production" },
    objects: {
      enter: "applications/erp",
      ship: "applications/tms",
    },
  },
  "bpmn/Planifier et exécuter la production": {
    nodes: {
      validate: { supervisor: "plant-manager" },
    },
    links: {
      setup: "procedures/Redémarrer une ligne après arrêt",
      make: "free/SIPOC – Fabrication d’un échangeur",
    },
    objects: {
      plan: "applications/aps",
      release: "applications/mes",
    },
  },
  "bpmn/Traiter une panne machine": {
    lanes: ["operator", "technician", "storekeeper"],
    nodes: {
      restart: { supervisor: "team-leader" },
    },
    links: {
      repair: "procedures/Consigner une machine",
      restart: "procedures/Redémarrer une ligne après arrêt",
    },
    objects: {
      request: "applications/gmao",
    },
  },
  "bpmn/Gérer une non-conformité": {
    lanes: ["inspector", "quality-manager", "team-leader"],
    nodes: {
      analyse: { executor: "methods", improver: "industrial-director" },
    },
    links: { analyse: "free/Atelier : idées d’amélioration" },
    objects: {
      open: "applications/qms",
    },
  },
  "bpmn/Acheter des matières premières": {
    nodes: {
      choose: { supervisor: "purchasing-lead" },
      inspect: { executor: "inspector" },
    },
    links: { inspect: "procedures/Contrôler une réception matière" },
    objects: {
      order: "applications/erp",
      inspect: "data/certificate",
    },
  },
  "bpmn/Recruter un opérateur": {
    lanes: ["team-leader", "hr-officer"],
    objects: {
      publish: "applications/hris",
    },
  },
  "bpmn/Revue mensuelle de performance": {
    nodes: {
      actions: { supervisor: "ceo", viewer: "plant-manager" },
    },
    objects: {
      extract: "applications/bi",
      actions: "objectives/oee",
    },
  },
  "architecture/Carte des capacités métier": {
    nodes: {
      sell: { supervisor: "sales-director" },
      make: { supervisor: "plant-manager" },
      quality: { supervisor: "quality-manager" },
      maintain: { supervisor: "maintenance-lead" },
      deliver: { supervisor: "logistics-lead" },
    },
    links: {
      orders: "bpmn/Traiter une commande client",
      exec: "bpmn/Planifier et exécuter la production",
      nc: "bpmn/Gérer une non-conformité",
      maintain: "bpmn/Traiter une panne machine",
    },
    objects: {
      design: "capabilities/design",
      sell: "capabilities/sell",
      make: "capabilities/make",
      quality: "capabilities/quality",
      maintain: "capabilities/maintain",
      deliver: "capabilities/deliver",
    },
  },
  "architecture/Feuille de route de transformation": {
    nodes: {
      mes: { supervisor: "cio" },
    },
    objects: {
      mes: "initiatives/mesProgram",
      pdm: "initiatives/predictive",
      carbon: "initiatives/carbon",
    },
  },
  "architecture/Vue applicative de l’usine": {
    nodes: {
      mes: { supervisor: "mes-owner" },
    },
    links: { mes: "architecture/Contexte du MES (C4)" },
    objects: {
      erp: "applications/erp",
      mes: "applications/mes",
      qms: "applications/qms",
      gmao: "applications/gmao",
    },
  },
  "architecture/Contexte du MES (C4)": {
    objects: {
      mes: "applications/mes",
      erp: "applications/erp",
    },
  },
  "free/Organigramme de la direction industrielle": {
    nodes: {
      director: { executor: "industrial-director" },
      lyon: { supervisor: "plant-manager" },
      quality: { supervisor: "quality-manager" },
      maintenance: { supervisor: "maintenance-lead" },
    },
    objects: {
      lyon: "organizations/lyon",
      valenciennes: "organizations/valenciennes",
      porto: "organizations/porto",
    },
  },
  "free/SIPOC – Fabrication d’un échangeur": {
    nodes: {
      build: { executor: "operator" },
    },
    objects: { certificate: "data/certificate" },
  },
  "procedures/Consigner une machine": {
    nodes: {
      permit: { executor: "maintenance-lead" },
      isolate: { executor: "technician", supervisor: "hse" },
      work: { executor: "technician" },
    },
  },
  "procedures/Redémarrer une ligne après arrêt": {
    nodes: {
      first: { executor: "operator" },
      ok: { executor: "inspector" },
      run: { supervisor: "team-leader" },
    },
  },
  "procedures/Contrôler une réception matière": {
    nodes: {
      measure: { executor: "inspector" },
      ok: { supervisor: "quality-manager" },
    },
    objects: { accept: "applications/wms" },
  },
};
