// Access, publication and inventory settings of the Thermalis demo.
// Rights are given to business functions (organization.mjs), never to people: the demo
// creates no sign-in account. Texts are [fr, en, es, de].

const T = (fr, en, es, de) => [fr, en, es, de];

/** Custom access roles, next to the system roles Administrateur, Membre and Lecteur. */
/** The approval workflow of the reference catalogue: its name and its one step. */
export const approval = {
  workflow: T(
    "Revue qualité",
    "Quality review",
    "Revisión de calidad",
    "Qualitätsprüfung",
  ),
  step: T("Qualité", "Quality", "Calidad", "Qualität"),
};
export const accessRoles = [
  {
    name: T(
      "Contributeur de catégorie",
      "Category contributor",
      "Colaborador de categoría",
      "Bearbeiter einer Kategorie",
    ),
    permissions: [
      "process.read",
      "process.edit",
      "process.export",
      "process.comment",
      "process.versions",
      "catalog.create_process",
      "inventory.read",
      "inventory.browse",
    ],
  },
  {
    name: T(
      "Lecteur métier – objets liés",
      "Business reader – linked objects",
      "Lector de negocio – objetos vinculados",
      "Betrachter aus dem Fachbereich – verknüpfte Objekte",
    ),
    // Reads the inventory objects shown in diagrams without browsing the inventories.
    permissions: [
      "process.read",
      "process.export",
      "process.comment",
      "inventory.read",
    ],
  },
  {
    name: T("Auditeur", "Auditor", "Auditor", "Auditor"),
    permissions: [
      "process.read",
      "process.export",
      "inventory.read",
      "inventory.browse",
      "audit.read",
    ],
  },
  {
    name: T(
      "Administrateur de l’outil",
      "Tool administrator",
      "Administrador de la herramienta",
      "Tool-Administrator",
    ),
    permissions: [
      "process.read",
      "catalog.create",
      "catalog.configure",
      "catalog.import",
      "inventory.read",
      "inventory.browse",
      "inventory.edit",
      "inventory.configure",
      "metamodel.manage",
      "odata.manage",
      "org.settings",
    ],
  },
];

/**
 * Rights on catalogues, categories and single diagrams, keyed by catalogue key.
 * - catalog: [function, "view" | "create_process" | "manage"];
 * - categories: [category key, function, "view" | "edit"];
 * - processes: [French process name, function, "view" | "edit"].
 * The open space keeps no right: it is the catalogue without categories.
 */
export const grants = {
  bpmn: {
    catalog: [
      ["committee", "view"],
      ["quality-manager", "view"],
    ],
    categories: [
      ["operate", "plant-manager", "edit"],
      ["operate", "logistics-lead", "edit"],
      ["support", "purchasing-lead", "edit"],
      ["steer", "controller", "edit"],
      ["steer", "cfo", "view"],
    ],
    processes: [["Recruter un opérateur", "hr-director", "edit"]],
  },
  architecture: {
    catalog: [
      ["cio", "manage"],
      ["mes-owner", "create_process"],
      ["committee", "view"],
    ],
    categories: [["applications", "mes-owner", "edit"]],
    processes: [],
  },
  procedures: {
    catalog: [
      ["methods", "create_process"],
      ["industrial-director", "view"],
    ],
    categories: [
      ["safety", "hse", "edit"],
      ["production", "team-leader", "view"],
      ["inspection", "quality-manager", "edit"],
    ],
    processes: [],
  },
};

/** Inventories a catalogue's diagrams may link to; absent means every inventory. */
export const catalogInventories = {
  procedures: ["applications", "data", "components", "organizations"],
};

/** Inventories open only to some functions. */
export const restrictedInventories = {
  providers: [
    ["purchasing-lead", "edit"],
    ["buyer", "edit"],
    ["cfo", "view"],
  ],
};

/**
 * Attribute groups added to inventory types of the preset, in display order.
 * Each group lists the attribute keys it holds; the other attributes stay ungrouped.
 */
export const attributeGroups = {
  applications: [
    [
      "identity",
      T("Identification", "Identification", "Identificación", "Identifikation"),
      ["name", "description", "alias", "tags", "subtype"],
    ],
    [
      "lifecycle",
      T("Cycle de vie", "Lifecycle", "Ciclo de vida", "Lebenszyklus"),
      [
        "lifecycle",
        "planDate",
        "phaseInDate",
        "activeDate",
        "phaseOutDate",
        "endOfLifeDate",
      ],
    ],
    [
      "assessment",
      T("Évaluation", "Assessment", "Evaluación", "Bewertung"),
      [
        "businessCriticality",
        "functionalFit",
        "functionalFitDescription",
        "technicalFit",
        "technicalFitDescription",
      ],
    ],
    [
      "operations",
      T(
        "Hébergement et coûts",
        "Hosting and costs",
        "Alojamiento y costes",
        "Hosting und Kosten",
      ),
      ["hostingType", "annualCost", "currency"],
    ],
    [
      "relations",
      T("Relations", "Relations", "Relaciones", "Beziehungen"),
      [
        "capabilities",
        "organizations",
        "contexts",
        "dataObjects",
        "components",
        "parent",
        "requires",
      ],
    ],
  ],
};

/**
 * Version history of a few diagrams, played in order once every diagram, RACI and link
 * exists. Steps:
 * - ["publish"]: publish the draft (no circuit: the demo leaves validation off, its
 *   default);
 * - ["describe", text]: change the entry description, so the draft differs from the
 *   version in force.
 * Publishing supersedes the version published before it.
 */
export const versions = {
  "bpmn/Traiter une commande client": [
    ["publish"],
    [
      "describe",
      T(
        "De la réception de la commande à l’expédition. Le stock manquant déclenche la fabrication.",
        "From order receipt to shipping. Missing stock triggers manufacturing.",
        "De la recepción del pedido a la expedición. El stock que falta lanza la fabricación.",
        "Vom Auftragseingang bis zum Versand. Fehlender Bestand löst die Fertigung aus.",
      ),
    ],
    ["publish"],
  ],
  "bpmn/Planifier et exécuter la production": [["publish"]],
  "bpmn/Gérer une non-conformité": [
    ["publish"],
    [
      "describe",
      T(
        "De la détection d’un défaut à la clôture de l’action corrective, avec analyse des causes.",
        "From detecting a defect to closing the corrective action, with root cause analysis.",
        "De la detección de un defecto al cierre de la acción correctiva, con análisis de causas.",
        "Von der Fehlererkennung bis zum Abschluss der Korrekturmaßnahme, mit Ursachenanalyse.",
      ),
    ],
  ],
  "bpmn/Acheter des matières premières": [],
  // Waits for approval with a real change: its proposal describes the escalation.
  "bpmn/Traiter une panne machine": [
    ["publish"],
    [
      "describe",
      T(
        "De l’alerte de l’opérateur à la remise en service. Une panne de plus de deux heures est signalée au directeur d’usine.",
        "From the operator’s alert to the restart. A breakdown longer than two hours is reported to the plant manager.",
        "De la alerta del operario a la puesta en marcha. Una avería de más de dos horas se comunica al director de planta.",
        "Von der Meldung des Bedieners bis zum Wiederanlauf. Eine Störung von mehr als zwei Stunden wird der Werksleitung gemeldet.",
      ),
    ],
  ],
  "procedures/Consigner une machine": [["publish"]],
};

/** Diagrams the person who creates the demo finds among their favourites. */
export const favorites = [
  "bpmn/Traiter une commande client",
  "architecture/Vue applicative de l’usine",
  "procedures/Consigner une machine",
];

/**
 * Field feedback on diagram elements (Feedbacks module), written by the person who
 * creates the demo. element: the element key in catalogs.mjs, or null for the whole
 * diagram; replies follow the first message.
 */
export const feedback = [
  {
    process: "bpmn/Traiter une commande client",
    element: "check",
    text: T(
      "Le stock affiché dans l’ERP a souvent un jour de retard : on rappelle l’entrepôt avant de confirmer.",
      "The stock shown in the ERP is often a day late: we call the warehouse before confirming.",
      "El stock que muestra el ERP suele llevar un día de retraso: llamamos al almacén antes de confirmar.",
      "Der im ERP angezeigte Bestand hinkt oft einen Tag hinterher: Wir rufen vor der Bestätigung im Lager an.",
    ),
    replies: [
      T(
        "Piste : afficher dans l’ERP le stock temps réel du WMS. À voir avec la DSI.",
        "Idea: show the WMS real-time stock in the ERP. To discuss with IT.",
        "Idea: mostrar en el ERP el stock en tiempo real del WMS. A ver con Sistemas.",
        "Idee: den Echtzeitbestand des WMS im ERP anzeigen. Mit der IT zu besprechen.",
      ),
    ],
  },
  {
    process: "bpmn/Traiter une commande client",
    element: "ship",
    text: T(
      "Les réservations transporteur faites le vendredi après 14 h partent le lundi : le délai annoncé au client est faux.",
      "Carrier bookings made on Friday after 2 pm leave on Monday: the lead time given to the customer is wrong.",
      "Las reservas de transporte del viernes después de las 14 h salen el lunes: el plazo anunciado al cliente es erróneo.",
      "Speditionsbuchungen am Freitag nach 14 Uhr gehen erst am Montag raus: Die dem Kunden genannte Lieferzeit stimmt nicht.",
    ),
    replies: [],
  },
  {
    process: "bpmn/Planifier et exécuter la production",
    element: "setup",
    text: T(
      "Le mode opératoire de changement de série date de 2022 ; la ligne 3 a reçu un nouvel outillage.",
      "The changeover work instruction dates from 2022; line 3 has new tooling.",
      "El modo operatorio de cambio de serie es de 2022; la línea 3 tiene un utillaje nuevo.",
      "Die Arbeitsanweisung zum Umrüsten stammt von 2022; Linie 3 hat neue Werkzeuge.",
    ),
    replies: [],
  },
  {
    process: "bpmn/Traiter une panne machine",
    element: "diagnose",
    text: T(
      "L’équipe de nuit n’a pas accès à l’historique des pannes dans la GMAO.",
      "The night shift cannot see the breakdown history in the CMMS.",
      "El turno de noche no tiene acceso al historial de averías en el GMAO.",
      "Die Nachtschicht sieht den Störungsverlauf in der Instandhaltungssoftware nicht.",
    ),
    replies: [
      T(
        "Droits de lecture ajoutés pour le profil technicien, à vérifier cette semaine.",
        "Read access added for the technician profile, to check this week.",
        "Permisos de lectura añadidos al perfil técnico, a comprobar esta semana.",
        "Lesezugriff für das Technikerprofil ergänzt, diese Woche zu prüfen.",
      ),
    ],
  },
  {
    process: "bpmn/Acheter des matières premières",
    element: null,
    text: T(
      "Pour les commandes de moins de 500 €, le circuit complet prend trop de temps.",
      "For orders under €500, the full flow takes too long.",
      "Para pedidos de menos de 500 €, el circuito completo tarda demasiado.",
      "Bei Aufträgen unter 500 € dauert der vollständige Ablauf zu lange.",
    ),
    replies: [],
  },
];
