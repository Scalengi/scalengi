import { CatalogIcon, canonicalIcon, iconLabels } from "./icons.js";
import { LibraryChooser } from "./LibraryChooser.js";
import { useState } from "react";
import {
  idResponseSchema,
  catalogIconNames,
  maxDiagramDepth,
} from "@scalengi/contracts";
import {
  levelPresets,
  presetOf,
  type LevelPreset,
} from "../../shared/catalog-tree.js";
import type { Catalog } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation } from "../../shared/use-resource.js";
import { Form, Field, Button } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
type Props = { api: ApiClient; catalog?: Catalog; onSaved: () => void };
/**
 * Fields of a catalog. Without `catalog` it creates one, in the page's panel (no
 * dialog); `onCreated` receives the new catalog so the page can open it.
 */
export function CatalogFields({
  api,
  catalog,
  onSaved,
  mode = "all",
  onCancel,
  onCreated,
}: Props & {
  mode?: "all" | "general" | "libraries" | "levels";
  onCancel?: () => void;
  onCreated?: (id: string) => void;
}) {
  // The saved values, to know whether something changed and to restore them.
  const [initial] = useState(() => ({
    name: catalog?.name ?? "",
    description: catalog?.description ?? "",
    icon: canonicalIcon(catalog?.icon ?? "Book"),
    libraries: catalog?.libraryKeys ?? ["diagram"],
    // Names of levels 1 to 5, numbering and the title of a sub-diagram band.
    levels: Array.from(
      { length: maxDiagramDepth },
      (_, i) => catalog?.levelLabels[i] ?? "",
    ),
    showNumbering: catalog?.showNumbering ?? false,
    childrenTitle: catalog?.childrenTitle ?? "",
  }));
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [icon, setIcon] = useState<Catalog["icon"]>(initial.icon);
  const [libraries, setLibraries] = useState<string[]>(initial.libraries);
  const [levels, setLevels] = useState<string[]>(initial.levels);
  const [showNumbering, setShowNumbering] = useState(initial.showNumbering);
  const [childrenTitle, setChildrenTitle] = useState(initial.childrenTitle);
  const dirty =
    JSON.stringify({
      name,
      description,
      icon,
      libraries,
      levels,
      showNumbering,
      childrenTitle,
    }) !== JSON.stringify(initial);
  const restore = () => {
    setName(initial.name);
    setDescription(initial.description);
    setIcon(initial.icon);
    setLibraries(initial.libraries);
    setLevels(initial.levels);
    setShowNumbering(initial.showNumbering);
    setChildrenTitle(initial.childrenTitle);
    setCustom(false);
  };
  const mutation = useMutation(onSaved);
  const { t } = useI18n();
  const presetNames = (preset: keyof typeof levelPresets) =>
    levelPresets[preset].map((key) => t(key));
  // "Custom" stays chosen once picked, even when the names happen to match a preset.
  const [custom, setCustom] = useState(false);
  const preset: LevelPreset = custom ? "custom" : presetOf(levels, presetNames);
  const choosePreset = (option: LevelPreset) => {
    setCustom(option === "custom");
    if (option === "custom") return;
    const names = presetNames(option);
    setLevels(levels.map((_, i) => names[i] ?? ""));
    // The APQC approach numbers its hierarchy (1.0, 1.1, 1.1.1...).
    if (option === "apqc") setShowNumbering(true);
  };
  // Names are kept up to the last one filled, so "Niveau n" stays for the others.
  const levelLabels = levels.map((l) => l.trim());
  while (levelLabels.length && !levelLabels[levelLabels.length - 1])
    levelLabels.pop();
  return (
    <Form
      busy={mutation.busy}
      error={mutation.error}
      label={catalog ? t("common.save") : t("catalog.form.create")}
      {...(onCancel ? { onCancel } : {})}
      guard
      dirty={dirty}
      onDiscard={restore}
      className={`catalog-fields mode-${mode}`}
      onSubmit={(e) => {
        e.preventDefault();
        void mutation.run(async () => {
          const saved = await api.request(
            `/api/v1/catalogs${catalog ? `/${catalog.id}` : ""}`,
            idResponseSchema,
            {
              method: catalog ? "PUT" : "POST",
              body: {
                name,
                description,
                icon,
                libraryKeys: libraries,
                levelLabels,
                childrenTitle: childrenTitle.trim() || null,
                showNumbering,
                ...(catalog ? { version: catalog.version } : {}),
              },
            },
          );
          if (!catalog) onCreated?.(saved.id);
        });
      }}
    >
      {mode === "levels" && (
        <>
          <p className="muted">{t("catalog.settings.levelsIntro")}</p>
          <fieldset className="level-presets">
            <legend>{t("catalog.levels.preset")}</legend>
            {(["apqc", "macro", "custom"] as const).map((option) => (
              <label key={option} className="level-preset">
                <input
                  type="radio"
                  name="levelPreset"
                  value={option}
                  checked={preset === option}
                  onChange={() => choosePreset(option)}
                />
                <span>
                  <strong>{t(`catalog.levels.presets.${option}`)}</strong>
                  <small>{t(`catalog.levels.presetHints.${option}`)}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset className="level-names">
            <legend>{t("catalog.levels.names")}</legend>
            <ol>
              {levels.map((value, i) => (
                <li key={i}>
                  <span className="level-index" aria-hidden="true">
                    {i + 1}
                  </span>
                  <input
                    name={`level-${i + 1}`}
                    aria-label={t("catalog.settings.levelName", {
                      level: i + 1,
                    })}
                    maxLength={60}
                    value={value}
                    placeholder={t("catalog.rows.level", { level: i + 1 })}
                    onChange={(e) =>
                      setLevels(
                        levels.map((v, j) => (j === i ? e.target.value : v)),
                      )
                    }
                  />
                </li>
              ))}
            </ol>
          </fieldset>
          <label className="level-numbering">
            <input
              type="checkbox"
              name="showNumbering"
              checked={showNumbering}
              onChange={(e) => setShowNumbering(e.target.checked)}
            />
            <span>
              <strong>{t("catalog.levels.numbering")}</strong>
              <small>{t("catalog.levels.numberingHint")}</small>
            </span>
          </label>
          <Field
            label={t("catalog.settings.childrenTitle")}
            hint={t("catalog.settings.childrenTitleHint", {
              token: "{parent}",
            })}
          >
            <input
              name="childrenTitle"
              maxLength={120}
              value={childrenTitle}
              onChange={(e) => setChildrenTitle(e.target.value)}
            />
          </Field>
        </>
      )}
      {(mode === "all" || mode === "general") && (
        <>
          <Field label={t("common.name")}>
            <input
              autoFocus
              required
              maxLength={120}
              placeholder={t("catalog.form.namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label={t("catalog.form.descriptionLabel")}>
            <textarea
              maxLength={4000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              placeholder={t("catalog.form.descriptionPlaceholder")}
            />
          </Field>
          <fieldset className="icon-picker">
            <legend>{t("catalog.form.icon")}</legend>
            <div>
              {catalogIconNames.map((name) => (
                <Button
                  key={name}
                  aria-label={t("catalog.form.iconNamed", {
                    name: t(iconLabels[name]),
                  })}
                  title={t(iconLabels[name])}
                  aria-pressed={icon === name}
                  onClick={() => setIcon(name)}
                >
                  <CatalogIcon name={name} />
                </Button>
              ))}
            </div>
          </fieldset>
        </>
      )}
      {(mode === "all" || mode === "libraries") && (
        <>
          <LibraryChooser value={libraries} onChange={setLibraries} />
        </>
      )}
    </Form>
  );
}
