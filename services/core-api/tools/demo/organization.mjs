// Business functions of Thermalis Industries, the subjects of the demo RACI.
// Each entry: [key, [fr, en, es, de], parent key]. Parents come first.
export const functions = [
  [
    "ceo",
    [
      "Direction générale",
      "General management",
      "Dirección general",
      "Geschäftsführung",
    ],
  ],
  [
    "committee",
    [
      "Comité de direction",
      "Executive committee",
      "Comité de dirección",
      "Geschäftsleitung",
    ],
    "ceo",
  ],
  [
    "cfo",
    [
      "Direction financière",
      "Finance department",
      "Dirección financiera",
      "Finanzabteilung",
    ],
    "ceo",
  ],
  [
    "controller",
    [
      "Contrôleur de gestion",
      "Management controller",
      "Controller de gestión",
      "Controller",
    ],
    "cfo",
  ],
  [
    "purchasing-lead",
    [
      "Responsable achats",
      "Purchasing manager",
      "Responsable de compras",
      "Einkaufsleitung",
    ],
    "cfo",
  ],
  ["buyer", ["Acheteur", "Buyer", "Comprador", "Einkäufer"], "purchasing-lead"],
  [
    "hr-director",
    [
      "Direction des ressources humaines",
      "Human resources department",
      "Dirección de recursos humanos",
      "Personalabteilung",
    ],
    "ceo",
  ],
  [
    "hr-officer",
    [
      "Chargé RH",
      "HR officer",
      "Técnico de recursos humanos",
      "Personalreferent",
    ],
    "hr-director",
  ],
  [
    "cio",
    [
      "Direction des systèmes d’information",
      "IT department",
      "Dirección de sistemas de información",
      "IT-Abteilung",
    ],
    "ceo",
  ],
  [
    "mes-owner",
    [
      "Responsable d’application MES",
      "MES application owner",
      "Responsable de la aplicación MES",
      "Anwendungsverantwortliche MES",
    ],
    "cio",
  ],
  [
    "sales-director",
    [
      "Direction commerciale",
      "Sales department",
      "Dirección comercial",
      "Vertrieb",
    ],
    "ceo",
  ],
  [
    "customer-service",
    [
      "Chargé de service client",
      "Customer service agent",
      "Agente de atención al cliente",
      "Sachbearbeitung Kundenservice",
    ],
    "sales-director",
  ],
  [
    "industrial-director",
    [
      "Directeur industriel",
      "Industrial director",
      "Director industrial",
      "Industrieleitung",
    ],
    "ceo",
  ],
  [
    "plant-manager",
    [
      "Directeur d’usine",
      "Plant manager",
      "Director de planta",
      "Werksleitung",
    ],
    "industrial-director",
  ],
  [
    "planner",
    ["Planificateur", "Planner", "Planificador", "Planer"],
    "plant-manager",
  ],
  [
    "team-leader",
    ["Chef d’équipe", "Team leader", "Jefe de equipo", "Teamleiter"],
    "plant-manager",
  ],
  [
    "operator",
    [
      "Opérateur de production",
      "Production operator",
      "Operario de producción",
      "Produktionsmitarbeiter",
    ],
    "team-leader",
  ],
  [
    "maintenance-lead",
    [
      "Responsable maintenance",
      "Maintenance manager",
      "Responsable de mantenimiento",
      "Instandhaltungsleitung",
    ],
    "plant-manager",
  ],
  [
    "technician",
    [
      "Technicien de maintenance",
      "Maintenance technician",
      "Técnico de mantenimiento",
      "Instandhaltungstechniker",
    ],
    "maintenance-lead",
  ],
  [
    "storekeeper",
    [
      "Magasinier pièces détachées",
      "Spare parts storekeeper",
      "Almacenero de repuestos",
      "Ersatzteillagerist",
    ],
    "maintenance-lead",
  ],
  [
    "logistics-lead",
    [
      "Responsable logistique",
      "Logistics manager",
      "Responsable de logística",
      "Logistikleitung",
    ],
    "plant-manager",
  ],
  [
    "receiving",
    [
      "Agent de réception",
      "Receiving clerk",
      "Agente de recepción",
      "Mitarbeiter Wareneingang",
    ],
    "logistics-lead",
  ],
  [
    "picker",
    [
      "Préparateur de commandes",
      "Order picker",
      "Preparador de pedidos",
      "Kommissionierer",
    ],
    "logistics-lead",
  ],
  [
    "quality-manager",
    [
      "Responsable qualité",
      "Quality manager",
      "Responsable de calidad",
      "Qualitätsleitung",
    ],
    "industrial-director",
  ],
  [
    "inspector",
    [
      "Contrôleur qualité",
      "Quality inspector",
      "Inspector de calidad",
      "Qualitätsprüfer",
    ],
    "quality-manager",
  ],
  [
    "methods",
    [
      "Ingénieur méthodes",
      "Methods engineer",
      "Ingeniero de métodos",
      "Methodeningenieur",
    ],
    "industrial-director",
  ],
  [
    "hse",
    [
      "Animateur sécurité et environnement",
      "Health, safety and environment coordinator",
      "Coordinador de seguridad y medio ambiente",
      "HSE-Koordination",
    ],
    "industrial-director",
  ],
];
