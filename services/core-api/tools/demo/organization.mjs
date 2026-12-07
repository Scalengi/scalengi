// Business functions of Thermalis Industries, the subjects of the demo RACI.
// Each entry: [key, [fr, en, es], parent key]. Parents come first.
export const functions = [
  ["ceo", ["Direction générale", "General management", "Dirección general"]],
  [
    "committee",
    ["Comité de direction", "Executive committee", "Comité de dirección"],
    "ceo",
  ],
  [
    "cfo",
    ["Direction financière", "Finance department", "Dirección financiera"],
    "ceo",
  ],
  [
    "controller",
    ["Contrôleur de gestion", "Management controller", "Controller de gestión"],
    "cfo",
  ],
  [
    "purchasing-lead",
    ["Responsable achats", "Purchasing manager", "Responsable de compras"],
    "cfo",
  ],
  ["buyer", ["Acheteur", "Buyer", "Comprador"], "purchasing-lead"],
  [
    "hr-director",
    [
      "Direction des ressources humaines",
      "Human resources department",
      "Dirección de recursos humanos",
    ],
    "ceo",
  ],
  [
    "hr-officer",
    ["Chargé RH", "HR officer", "Técnico de recursos humanos"],
    "hr-director",
  ],
  [
    "cio",
    [
      "Direction des systèmes d’information",
      "IT department",
      "Dirección de sistemas de información",
    ],
    "ceo",
  ],
  [
    "mes-owner",
    [
      "Responsable d’application MES",
      "MES application owner",
      "Responsable de la aplicación MES",
    ],
    "cio",
  ],
  [
    "sales-director",
    ["Direction commerciale", "Sales department", "Dirección comercial"],
    "ceo",
  ],
  [
    "customer-service",
    [
      "Chargé de service client",
      "Customer service agent",
      "Agente de atención al cliente",
    ],
    "sales-director",
  ],
  [
    "industrial-director",
    ["Directeur industriel", "Industrial director", "Director industrial"],
    "ceo",
  ],
  [
    "plant-manager",
    ["Directeur d’usine", "Plant manager", "Director de planta"],
    "industrial-director",
  ],
  ["planner", ["Planificateur", "Planner", "Planificador"], "plant-manager"],
  [
    "team-leader",
    ["Chef d’équipe", "Team leader", "Jefe de equipo"],
    "plant-manager",
  ],
  [
    "operator",
    [
      "Opérateur de production",
      "Production operator",
      "Operario de producción",
    ],
    "team-leader",
  ],
  [
    "maintenance-lead",
    [
      "Responsable maintenance",
      "Maintenance manager",
      "Responsable de mantenimiento",
    ],
    "plant-manager",
  ],
  [
    "technician",
    [
      "Technicien de maintenance",
      "Maintenance technician",
      "Técnico de mantenimiento",
    ],
    "maintenance-lead",
  ],
  [
    "storekeeper",
    [
      "Magasinier pièces détachées",
      "Spare parts storekeeper",
      "Almacenero de repuestos",
    ],
    "maintenance-lead",
  ],
  [
    "logistics-lead",
    ["Responsable logistique", "Logistics manager", "Responsable de logística"],
    "plant-manager",
  ],
  [
    "receiving",
    ["Agent de réception", "Receiving clerk", "Agente de recepción"],
    "logistics-lead",
  ],
  [
    "picker",
    ["Préparateur de commandes", "Order picker", "Preparador de pedidos"],
    "logistics-lead",
  ],
  [
    "quality-manager",
    ["Responsable qualité", "Quality manager", "Responsable de calidad"],
    "industrial-director",
  ],
  [
    "inspector",
    ["Contrôleur qualité", "Quality inspector", "Inspector de calidad"],
    "quality-manager",
  ],
  [
    "methods",
    ["Ingénieur méthodes", "Methods engineer", "Ingeniero de métodos"],
    "industrial-director",
  ],
  [
    "hse",
    [
      "Animateur sécurité et environnement",
      "Health, safety and environment coordinator",
      "Coordinador de seguridad y medio ambiente",
    ],
    "industrial-director",
  ],
];
