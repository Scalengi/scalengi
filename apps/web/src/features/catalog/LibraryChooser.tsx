import { useState } from "react";
import {
  Box,
  Layers,
  Workflow,
  CircuitBoard,
  Code,
  Layout,
  Monitor,
  Check,
  Info,
  Users,
  Target,
  Network,
  ArrowRightLeft,
  Boxes,
  ListOrdered,
} from "lucide-react";
import { libraryKeys, modelingLibraryFamilies } from "@scalengi/contracts";
import { libraryLabels } from "../../shared/labels.js";
import { Button } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import type { MessageKey } from "../../shared/i18n/catalog.js";
const descriptions = {
  diagram: "catalog.libraries.descriptions.diagram",
  archimate: "catalog.libraries.descriptions.archimate",
  bpmn: "catalog.libraries.descriptions.bpmn",
  organization: "catalog.libraries.descriptions.organization",
  capabilities: "catalog.libraries.descriptions.capabilities",
  sipoc: "catalog.libraries.descriptions.sipoc",
  c4: "catalog.libraries.descriptions.c4",
  grafcet: "catalog.libraries.descriptions.grafcet",
  uml: "catalog.libraries.descriptions.uml",
  pid: "catalog.libraries.descriptions.pid",
  "code-architecture": "catalog.libraries.descriptions.codeArchitecture",
  "frontend-structure": "catalog.libraries.descriptions.frontendStructure",
  display: "catalog.libraries.descriptions.display",
} as const satisfies Record<string, MessageKey>;
const icons = {
  diagram: Box,
  bpmn: Workflow,
  archimate: Layers,
  organization: Users,
  capabilities: Target,
  sipoc: ArrowRightLeft,
  c4: Network,
  grafcet: ListOrdered,
  uml: Boxes,
  pid: CircuitBoard,
  "code-architecture": Code,
  "frontend-structure": Layout,
  display: Monitor,
};
export function LibraryChooser({
  value,
  onChange,
}: {
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const { t } = useI18n();
  const active = libraryKeys.find((key) => key === (hovered ?? value.at(-1)));
  const Icon = active ? icons[active] : Info;
  return (
    <fieldset className="library-selector">
      <legend>{t("catalog.libraries.available")}</legend>
      <div className="library-layout">
        <div className="library-grid">
          {libraryKeys.map((key) => {
            const Icon = icons[key];
            const selected = value.includes(key);
            return (
              <Button
                key={key}
                className="library-tile"
                aria-pressed={selected}
                disabled={
                  !selected && modelingLibraryFamilies[key].length === 0
                }
                onMouseEnter={() => setHovered(key)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(key)}
                onBlur={() => setHovered(null)}
                onClick={() =>
                  onChange(
                    selected ? value.filter((v) => v !== key) : [...value, key],
                  )
                }
              >
                <span className="library-tile-icon">
                  <Icon size={16} />
                </span>
                <span>
                  {t(libraryLabels[key])}
                  {modelingLibraryFamilies[key].length === 0
                    ? ` · ${t("catalog.libraries.upcoming")}`
                    : ""}
                </span>
                {selected && <Check className="library-check" size={14} />}
              </Button>
            );
          })}
        </div>
        <aside className="library-description">
          <div>
            <span className="library-description-icon">
              <Icon size={22} />
            </span>
            <div>
              <h3>
                {active
                  ? t(libraryLabels[active])
                  : t("catalog.settings.libraries")}
              </h3>
              <span className="badge">
                {active
                  ? t("catalog.libraries.library")
                  : t("catalog.libraries.selection")}
              </span>
            </div>
          </div>
          <p>
            {active ? t(descriptions[active]) : t("catalog.libraries.hint")}
          </p>
          <small>{t("catalog.libraries.families")}</small>
        </aside>
      </div>
    </fieldset>
  );
}
