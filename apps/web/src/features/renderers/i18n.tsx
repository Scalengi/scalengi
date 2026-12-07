import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AriaLabelConfig } from "@xyflow/react";
import { spanish } from "./i18n-es.js";
import { pseudoLocaleEnabled, pseudoText } from "../../shared/i18n/public.js";

export const APP_LOCALES = [
  { code: "en", label: "English" },
  { code: "fr", label: "Français" },
  { code: "es", label: "Español" },
] as const;

export type AppLocale = (typeof APP_LOCALES)[number]["code"];

const LOCALE_KEY = "scalengi-views-locale-v1";

const english = {
  "Mes vues": "My views",
  Source: "Source",
  "Mis à jour": "Updated",
  Ouvrir: "Open",
  "Navigation principale": "Main navigation",
  Favoris: "Favorites",
  Structure: "Structure",
  Données: "Data",
  "Supprimer la vue": "Delete view",
  "Enregistrement…": "Saving…",
  OPTIONS: "OPTIONS",
  Oui: "Yes",
  Non: "No",
  "Paramètres généraux": "General settings",
  Supprimer: "Delete",
  Annuler: "Cancel",
  "Suppression…": "Deleting…",
  Fermer: "Close",
  Apparence: "Appearance",
  Thème: "Theme",
  Clair: "Light",
  Sombre: "Dark",
  Local: "Local",
  Actif: "Active",
  Français: "French",
  Interface: "Interface",
  Version: "Version",
  Stable: "Stable",
  Alpha: "Alpha",
  "Release candidate": "Release candidate",
  Exporter: "Export",
  "Image (PNG)": "Image (PNG)",
  "Nouvelle analyse": "New analysis",
  Organisation: "Organization",
  "Nuage de verbatims": "Feedback word cloud",
  Verbatims: "Feedback",
  "Faire émerger les dysfonctionnements, besoins et attentes exprimés par les équipes à partir de leurs propres mots.":
    "Reveal pain points, needs, and expectations expressed by teams in their own words.",
  "Métamodèle SI": "Information system metamodel",
  "Définir la grammaire du référentiel : couches, types d’objets, relations autorisées et cardinalités.":
    "Define the repository grammar: layers, object types, allowed relationships, and cardinalities.",
  "Métamodèle du SI standard": "Standard information system metamodel",
  "Analyse de verbatims standard": "Standard verbatim analysis",
  "Couches du métamodèle": "Metamodel layers",
  "Bandes empilées ou transverses qui organisent les types d’objets.":
    "Stacked or transverse bands that organize object types.",
  couche: "layer",
  Identifiant: "Identifier",
  Libellé: "Label",
  Description: "Description",
  Disposition: "Layout",
  Empilée: "Stacked",
  Niveau: "Level",
  Côté: "Side",
  "À droite": "Right",
  "À gauche": "Left",
  "Colonne transverse (même numéro = empilées)":
    "Transverse column (same number = stacked)",
  Couleur: "Color",
  "Stratégie & organisation": "Strategy & organization",
  "Intentions, acteurs et responsabilités.":
    "Intentions, stakeholders, and responsibilities.",
  Métier: "Business",
  "Capacités, processus et services métier.":
    "Business capabilities, processes, and services.",
  "Concepts et objets d’information structurants.":
    "Core information concepts and objects.",
  Applications: "Applications",
  "Services et composants applicatifs.": "Application services and components.",
  Technologies: "Technologies",
  "Plateformes et composants techniques.":
    "Platforms and technical components.",
  Transformation: "Transformation",
  "Initiatives et risques qui font évoluer le SI.":
    "Initiatives and risks that transform the information system.",
  "Types d’objets": "Object types",
  "Concepts autorisés dans le référentiel. Ce ne sont pas les instances réelles du SI.":
    "Concepts allowed in the repository. These are not actual information system instances.",
  "type d’objet": "object type",
  "Couche (identifiant)": "Layer (identifier)",
  Définition: "Definition",
  "Résultat stratégique recherché.": "Desired strategic outcome.",
  "Unité organisationnelle": "Organizational unit",
  "Entité responsable ou contributrice.": "Accountable or contributing entity.",
  Capacité: "Capability",
  "Aptitude métier durable de l’organisation.":
    "A lasting business capability of the organization.",
  Processus: "Process",
  "Enchaînement d’activités produisant un résultat.":
    "Sequence of activities that produces an outcome.",
  "Objet de données": "Data object",
  "Information métier gérée par le SI.":
    "Business information managed by the information system.",
  Application: "Application",
  "Solution applicative fournissant des services.":
    "Application solution providing services.",
  "Composant technologique": "Technology component",
  "Socle matériel, logiciel ou plateforme.":
    "Hardware, software, or platform foundation.",
  Initiative: "Initiative",
  "Projet ou chantier de transformation.":
    "Transformation project or workstream.",
  Risque: "Risk",
  "Événement susceptible d’affecter un objet du SI.":
    "Event that may affect an information system object.",
  "Grammaire des liens entre types d’objets, avec sens et cardinalités.":
    "Grammar of links between object types, including direction and cardinalities.",
  relation: "relationship",
  "Type source": "Source type",
  "Type cible": "Target type",
  "Cardinalité source": "Source cardinality",
  "Cardinalité cible": "Target cardinality",
  Règle: "Rule",
  oriente: "guides",
  "Un objectif oriente les capacités à développer.":
    "An objective guides the capabilities to develop.",
  porte: "owns",
  "Une unité organisationnelle porte une capacité.":
    "An organizational unit owns a capability.",
  mobilise: "uses",
  "Un processus mobilise une ou plusieurs capacités.":
    "A process uses one or more capabilities.",
  "est réalisée par": "is realized by",
  "Une application contribue à réaliser une capacité.":
    "An application helps realize a capability.",
  gère: "manages",
  "Une application crée, lit ou modifie un objet de données.":
    "An application creates, reads, or updates a data object.",
  "s’exécute sur": "runs on",
  "Une application dépend d’un composant technologique.":
    "An application depends on a technology component.",
  transforme: "transforms",
  "Une initiative modifie ou remplace une application.":
    "An initiative changes or replaces an application.",
  affecte: "affects",
  "Un risque peut affecter une application.":
    "A risk may affect an application.",
  "Nom de la vue": "View name",
  Nuage: "Cloud",
  Rond: "Round",
  Rectangle: "Rectangle",
  "Métamodèle du SI": "Information system metamodel",
  "Rechercher un type…": "Search for a type…",
  "Affichage des relations": "Relation display",
  "Masquer les relations": "Hide relations",
  "Afficher uniquement les relations du type sélectionné":
    "Only show relations for the selected type",
  "Afficher toutes les relations": "Show all relations",
  Quitter: "Exit",
  "Plein écran": "Full screen",
  Couches: "Layers",
  Gauche: "Left",
  Droite: "Right",
  Espacement: "Spacing",
  "Fermer le détail": "Close details",
  "Type d’objet": "Object type",
  "Aucune définition renseignée.": "No definition provided.",
  "Relations autorisées": "Allowed relations",
  "Type inconnu": "Unknown type",
  "Relation autorisée": "Allowed relation",
  "Aucune règle documentée.": "No documented rule.",
  "Couche inconnue": "Unknown layer",
  "Relations masquées": "Relations hidden",
  "Sélectionnez un type pour afficher ses relations":
    "Select a type to show its relations",
  "Sélectionnez au moins une couche contenant des types d’objets.":
    "Select at least one layer containing object types.",
  "Non renseigné": "Not specified",
  "Ouvrir le feedback": "Open feedback",
  "Analyse des verbatims": "Feedback analysis",
  "Rechercher un verbatim": "Search feedback",
  "Filtrer par catégorie": "Filter by category",
  "Toutes les catégories": "All categories",
  "Filtrer par équipe": "Filter by team",
  "Toutes les équipes": "All teams",
  "Forme du nuage de mots": "Word cloud shape",
  "Afficher en plein écran": "View full screen",
  verbatims: "feedback entries",
  équipes: "teams",
  "termes significatifs": "significant terms",
  "Aucun terme à afficher": "No terms to display",
  "Ajoutez des verbatims ou élargissez les filtres.":
    "Add feedback or broaden the filters.",
  "Verbatims associés": "Related feedback",
  "Retours du terrain": "Field feedback",
  "Effacer la sélection": "Clear selection",
  "Sélectionnez un mot pour retrouver immédiatement les commentaires qui l’expliquent.":
    "Select a word to immediately find the comments that explain it.",
  poids: "weight",
  "Rechercher un élément": "Search for an item",
  "Vue d’ensemble": "Overview",
  relations: "relations",
  Statut: "Status",
  Domaine: "Domain",
  Responsable: "Owner",
  Filtres: "Filters",
  "Fermer les filtres": "Close filters",
  Information: "Information",
  Condition: "Condition",
  global: "overall",
  phases: "phases",
  Validée: "Validated",
  "En cours": "In progress",
  "Non définie": "Not specified",
  Transverse: "Cross-cutting",
  Objectif: "Target",
  Cible: "Target",
  Dimensions: "Dimensions",
  "Tout sélectionner": "Select all",
  "relation affichée": "displayed relation",
  "relations affichées": "displayed relations",
  "relation au focus": "focused relation",
  "relations au focus": "focused relations",
  "col.": "col.",
  "retour contient ce terme.": "feedback entry contains this term.",
  "retours contiennent ce terme.": "feedback entries contain this term.",
  "Nuage de mots — forme": "Word cloud — shape",
  "Afficher plus": "Show more",
  Responsabilités: "Responsibilities",
  "Appuyez sur Entrée ou Espace pour sélectionner un élément.":
    "Press Enter or Space to select an item.",
  "Appuyez sur Entrée ou Espace pour sélectionner une relation.":
    "Press Enter or Space to select a relation.",
  "Élément déplacé": "Item moved",
  "Commandes du canevas": "Canvas controls",
  "Zoom avant": "Zoom in",
  "Zoom arrière": "Zoom out",
  "Ajuster à la vue": "Fit to view",
  "Verrouiller l’interactivité": "Toggle interactivity",
  "Mini-carte": "Mini map",
  Poignée: "Handle",
  Positif: "Positive",
  Neutre: "Neutral",
  Négatif: "Negative",
} satisfies Record<string, string>;

interface I18nValue {
  locale: AppLocale;
  setLocale: (locale: AppLocale) => void;
  t: (text: string) => string;
}

const I18nContext = createContext<I18nValue | null>(null);
const dictionaries: Partial<Record<AppLocale, Record<string, string>>> = {
  en: english,
  es: spanish,
};
const isAppLocale = (value: string | null): value is AppLocale =>
  APP_LOCALES.some((locale) => locale.code === value);

/** French is the source; Spanish falls back to English for a text it does not have. */
/** "3 relations": the count followed by the singular or plural text of the language. */
export function countText(
  locale: AppLocale,
  t: (text: string) => string,
  count: number,
  one: string,
  other: string,
) {
  const form = new Intl.PluralRules(locale).select(count);
  return `${count} ${t(form === "one" ? one : other)}`;
}

/**
 * Texts React Flow reads out (node and relation help, zoom controls), which it otherwise
 * writes in English in every language. The views graphs are read-only.
 */
export function useFlowAriaLabels(): Partial<AriaLabelConfig> {
  const { t } = useI18n();
  return useMemo(
    () => ({
      "node.a11yDescription.default": t(
        "Appuyez sur Entrée ou Espace pour sélectionner un élément.",
      ),
      "node.a11yDescription.keyboardDisabled": t(
        "Appuyez sur Entrée ou Espace pour sélectionner un élément.",
      ),
      "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) =>
        `${t("Élément déplacé")} : ${direction}, x ${x}, y ${y}`,
      "edge.a11yDescription.default": t(
        "Appuyez sur Entrée ou Espace pour sélectionner une relation.",
      ),
      "controls.ariaLabel": t("Commandes du canevas"),
      "controls.zoomIn.ariaLabel": t("Zoom avant"),
      "controls.zoomOut.ariaLabel": t("Zoom arrière"),
      "controls.fitView.ariaLabel": t("Ajuster à la vue"),
      "controls.interactive.ariaLabel": t("Verrouiller l’interactivité"),
      "minimap.ariaLabel": t("Mini-carte"),
      "handle.ariaLabel": t("Poignée"),
    }),
    [t],
  );
}

/** Regional format for dates written by the views. */
export function dateLocale(locale: AppLocale) {
  return locale === "fr" ? "fr-FR" : locale === "es" ? "es-ES" : "en-GB";
}

export function translate(locale: AppLocale, text: string) {
  if (pseudoLocaleEnabled)
    return pseudoText((english as Record<string, string>)[text] ?? text);
  return (
    dictionaries[locale]?.[text] ??
    (locale === "es" ? (english as Record<string, string>)[text] : undefined) ??
    text
  );
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<AppLocale>("en");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const saved = localStorage.getItem(LOCALE_KEY);
      setLocaleState(isAppLocale(saved) ? saved : "en");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const setLocale = useCallback((next: AppLocale) => {
    setLocaleState(next);
    localStorage.setItem(LOCALE_KEY, next);
  }, []);
  const t = useCallback((text: string) => translate(locale, text), [locale]);
  const value = useMemo(
    () => ({ locale, setLocale, t }),
    [locale, setLocale, t],
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside I18nProvider.");
  return value;
}

/** Host-owned locale, with no preference storage or document mutation. */
export function ControlledI18nProvider({
  children,
  locale,
}: {
  children: ReactNode;
  locale: AppLocale;
}) {
  const t = useCallback((text: string) => translate(locale, text), [locale]);
  const value = useMemo(
    () => ({ locale, setLocale: () => {}, t }),
    [locale, t],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
