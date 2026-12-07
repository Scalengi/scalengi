// A whole process map imported at once from a spreadsheet: categories,
// diagrams under their parent and, for the diagrams that have one, their BPMN (or any
// other format the Modeling codecs read). Files are read here, in the browser; the
// server creates everything in one transaction or nothing at all.
import {
  hierarchyImportResultSchema,
  type CatalogDetail,
} from "@scalengi/contracts";
import { useMemo, useState } from "react";
import { FileCheck2, FolderTree, Sheet } from "lucide-react";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice, Field, FilePicker } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  buildPlan,
  columnRoles,
  guessRoles,
  matchFiles,
  parseDelimited,
  requestBody,
  summary,
  type ColumnRole,
} from "../../shared/hierarchy-import.js";
import { readWorkbook } from "../../shared/xlsx.js";
import { levelLabel } from "../../shared/catalog-tree.js";
import { detectCodec } from "./formats.js";
import { registry } from "./registry.js";
import { modelingText, modelingTexts } from "./diagnostics.js";

type Decoded = { document: unknown; warnings: string[] } | { error: string };

/** Rows of the preview tree shown before the import (the rest is counted). */
const previewLimit = 300;

export function ImportHierarchy({
  api,
  detail,
  onClose,
  onSaved,
}: {
  api: ApiClient;
  detail: CatalogDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const [step, setStep] = useState<"source" | "check">("source");
  const [pasted, setPasted] = useState("");
  const [rows, setRows] = useState<string[][]>([]);
  const [header, setHeader] = useState(true);
  const [roles, setRoles] = useState<ColumnRole[]>([]);
  const [files, setFiles] = useState<Map<string, Decoded>>(new Map());
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const canManage = detail.catalog.permission === "manage";
  // The catalog's own level names (Processus, Sous-processus…), else "Niveau n".
  const levelName = (level: number) => {
    const own = levelLabel(detail.catalog.levelLabels, level);
    const generic = t("catalog.hierarchy.roles.level", { level });
    return own ? `${generic} · ${own}` : generic;
  };

  const start = (next: string[][]) => {
    if (!next.length) {
      setUnreadable(true);
      return;
    }
    setUnreadable(false);
    setRows(next);
    setRoles(guessRoles(next[0]!));
    setStep("check");
  };
  const readFile = async (file: File) => {
    setBusy(true);
    try {
      start(
        /\.xlsx$/i.test(file.name)
          ? await readWorkbook(file)
          : parseDelimited(await file.text()),
      );
    } catch {
      setUnreadable(true);
    } finally {
      setBusy(false);
    }
  };
  const readDiagrams = async (chosen: File[]) => {
    setBusy(true);
    const next = new Map(files);
    for (const file of chosen.slice(0, 200)) {
      try {
        if (file.size > 5_000_000)
          throw new Error(t("modeling.canvasImport.tooLarge"));
        const source = await file.text();
        const codec = detectCodec(source, file.name);
        if (!codec?.decode) throw new Error(t("catalog.hierarchy.notDiagram"));
        const result = await codec.decode(source, registry);
        next.set(file.name, {
          document: result.value,
          warnings: modelingTexts(locale, result.warnings),
        });
      } catch (caught) {
        next.set(file.name, {
          error:
            caught instanceof Error
              ? modelingText(locale, caught).slice(0, 300)
              : t("catalog.hierarchy.notDiagram"),
        });
      }
    }
    setFiles(next);
    setAccepted(false);
    setBusy(false);
  };

  const plan = useMemo(
    () => buildPlan(rows, roles, detail, header),
    [rows, roles, detail, header],
  );
  const matches = useMemo(
    () => matchFiles(plan, [...files.keys()]),
    [plan, files],
  );
  const documents = new Map<number, unknown>();
  const failed: string[] = [];
  const adapted: string[] = [];
  for (const [index, name] of matches.byNode) {
    const decoded = files.get(name)!;
    if ("error" in decoded) failed.push(name);
    else {
      documents.set(index, decoded.document);
      if (decoded.warnings.length) adapted.push(name);
    }
  }
  const counts = summary(plan, documents.size);
  const levels = roles.some((r) => r.startsWith("level"));
  const blocked =
    !levels && !roles.includes("category")
      ? "noHierarchy"
      : counts.categories > 0 && !canManage
        ? "categoriesNeedManage"
        : counts.categories + counts.diagrams === 0
          ? "nothingNew"
          : failed.length
            ? "unreadableFiles"
            : null;

  const submit = () => {
    setBusy(true);
    setError(null);
    void api
      .request(
        `/api/v1/catalogs/${detail.catalog.id}/hierarchy/import`,
        hierarchyImportResultSchema,
        { method: "POST", body: requestBody(plan, documents, requestId) },
      )
      .then(() => onSaved())
      .catch(setError)
      .finally(() => setBusy(false));
  };

  const width = Math.max(0, ...rows.slice(0, 50).map((r) => r.length));
  const sample = rows.slice(0, header ? 5 : 4);
  return (
    <div className="hierarchy-import">
      <p className="muted">{t("catalog.hierarchy.description")}</p>
      {step === "source" ? (
        <>
          <figure className="hierarchy-example">
            <figcaption>{t("catalog.hierarchy.exampleCaption")}</figcaption>
            <table>
              <thead>
                <tr>
                  <th>{t("catalog.hierarchy.example.category")}</th>
                  <th>{t("catalog.hierarchy.example.process")}</th>
                  <th>{t("catalog.hierarchy.example.subprocess")}</th>
                  <th>{t("catalog.hierarchy.example.file")}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{t("catalog.hierarchy.example.row1.category")}</td>
                  <td>{t("catalog.hierarchy.example.row1.process")}</td>
                  <td>{t("catalog.hierarchy.example.row1.subprocess")}</td>
                  <td>{t("catalog.hierarchy.example.row1.file")}</td>
                </tr>
                <tr>
                  <td />
                  <td />
                  <td>{t("catalog.hierarchy.example.row2.subprocess")}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </figure>
          <Field
            label={t("catalog.hierarchy.paste")}
            hint={t("catalog.hierarchy.pasteHint")}
          >
            <textarea
              rows={6}
              value={pasted}
              disabled={busy}
              maxLength={2_000_000}
              onChange={(e) => setPasted(e.target.value)}
            />
          </Field>
          <Field label={t("catalog.hierarchy.file")}>
            <FilePicker
              label={t("catalog.hierarchy.file")}
              accept=".xlsx,.csv,.tsv,.txt"
              disabled={busy}
              onFile={(file) => void readFile(file)}
            />
          </Field>
          {unreadable && (
            <p role="alert">{t("catalog.hierarchy.unreadable")}</p>
          )}
          <div className="form-actions">
            <Button onClick={onClose}>{t("common.cancel")}</Button>
            <Button
              className="primary"
              disabled={busy || !pasted.trim()}
              onClick={() => start(parseDelimited(pasted))}
            >
              {t("catalog.hierarchy.next")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <section aria-labelledby="hierarchy-columns">
            <h3 id="hierarchy-columns">
              <Sheet size={16} aria-hidden="true" />
              {t("catalog.hierarchy.columns")}
            </h3>
            <label className="hierarchy-header">
              <input
                type="checkbox"
                checked={header}
                onChange={(e) => setHeader(e.target.checked)}
              />{" "}
              {t("catalog.hierarchy.header")}
            </label>
            <div className="hierarchy-sheet">
              <table>
                <thead>
                  <tr>
                    {Array.from({ length: width }, (_, column) => (
                      <th key={column}>
                        <select
                          aria-label={t("catalog.hierarchy.columnRole", {
                            column: header
                              ? rows[0]?.[column] || column + 1
                              : column + 1,
                          })}
                          value={roles[column] ?? "ignore"}
                          onChange={(e) => {
                            const role = e.target.value as ColumnRole;
                            setRoles(
                              Array.from({ length: width }, (_, i) =>
                                i === column
                                  ? role
                                  : // One column per role, except "ignore".
                                    roles[i] === role && role !== "ignore"
                                    ? "ignore"
                                    : (roles[i] ?? "ignore"),
                              ),
                            );
                          }}
                        >
                          {columnRoles.map((role) => (
                            <option key={role} value={role}>
                              {role.startsWith("level")
                                ? levelName(Number(role.slice(5)))
                                : t(
                                    `catalog.hierarchy.roles.${role as Exclude<ColumnRole, `level${number}`>}`,
                                  )}
                            </option>
                          ))}
                        </select>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sample.map((row, i) => (
                    <tr
                      key={i}
                      className={header && i === 0 ? "is-header" : undefined}
                    >
                      {Array.from({ length: width }, (_, column) => (
                        <td key={column}>{row[column] ?? ""}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">{t("catalog.hierarchy.fillDown")}</p>
          </section>
          <section aria-labelledby="hierarchy-files">
            <h3 id="hierarchy-files">
              <FileCheck2 size={16} aria-hidden="true" />
              {t("catalog.hierarchy.diagrams")}
            </h3>
            <p className="muted small">{t("catalog.hierarchy.diagramsHint")}</p>
            <FilePicker
              label={t("catalog.hierarchy.diagramsFiles")}
              accept=".bpmn,.xml,.json"
              disabled={busy}
              onFiles={(chosen) => void readDiagrams(chosen)}
            />
            {files.size > 0 && (
              <ul className="hierarchy-file-notes">
                <li>
                  {t("catalog.hierarchy.filesMatched", {
                    count: matches.byNode.size,
                  })}
                </li>
                {matches.unmatched.length > 0 && (
                  <li>
                    {t("catalog.hierarchy.filesUnmatched", {
                      names: matches.unmatched.join(", "),
                    })}
                  </li>
                )}
                {matches.onExisting.length > 0 && (
                  <li>
                    {t("catalog.hierarchy.filesOnExisting", {
                      names: matches.onExisting.join(", "),
                    })}
                  </li>
                )}
                {failed.map((name) => {
                  const decoded = files.get(name)!;
                  return (
                    <li key={name} role="alert">
                      {t("catalog.hierarchy.fileUnreadable", {
                        name,
                        reason: "error" in decoded ? decoded.error : "",
                      })}
                    </li>
                  );
                })}
              </ul>
            )}
            {matches.missing.length > 0 && (
              <p className="muted small">
                {t("catalog.hierarchy.filesMissing", {
                  names: matches.missing.slice(0, 10).join(", "),
                })}
              </p>
            )}
          </section>
          <section aria-labelledby="hierarchy-preview">
            <h3 id="hierarchy-preview">
              <FolderTree size={16} aria-hidden="true" />
              {t("catalog.hierarchy.preview")}
            </h3>
            <p>
              {t("catalog.hierarchy.summary", {
                categories: counts.categories,
                diagrams: counts.diagrams,
                existing: counts.existing,
                documents: counts.documents,
              })}
            </p>
            {plan.issues.length > 0 && (
              <ul className="hierarchy-issues">
                {plan.issues.slice(0, 10).map((issue) => (
                  <li key={`${issue.kind}-${issue.row}`}>
                    {t(`catalog.hierarchy.issues.${issue.kind}`, {
                      row: issue.row,
                    })}
                  </li>
                ))}
                {plan.issues.length > 10 && (
                  <li>
                    {t("catalog.hierarchy.moreIssues", {
                      count: plan.issues.length - 10,
                    })}
                  </li>
                )}
              </ul>
            )}
            <HierarchyPreview plan={plan} files={matches.byNode} />
          </section>
          {adapted.length > 0 && (
            <label>
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
              />{" "}
              {t("catalog.hierarchy.acceptAdaptations", {
                names: adapted.slice(0, 5).join(", "),
              })}
            </label>
          )}
          {blocked && (
            <p role="status" className="hierarchy-blocked">
              {t(`catalog.hierarchy.blocked.${blocked}`)}
            </p>
          )}
          {error != null && <ErrorNotice error={error} />}
          <div className="form-actions">
            <Button disabled={busy} onClick={() => setStep("source")}>
              {t("catalog.hierarchy.back")}
            </Button>
            <Button
              className="primary"
              disabled={
                busy || Boolean(blocked) || (adapted.length > 0 && !accepted)
              }
              onClick={submit}
            >
              {busy
                ? t("catalog.hierarchy.busy")
                : t("catalog.hierarchy.import")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function HierarchyPreview({
  plan,
  files,
}: {
  plan: ReturnType<typeof buildPlan>;
  files: ReadonlyMap<number, string>;
}) {
  const { t } = useI18n();
  // Category headings, each followed by its diagrams in depth-first order.
  const children = new Map<number | null, number[]>();
  plan.nodes.forEach((node, index) => {
    const list = children.get(node.parent) ?? [];
    list.push(index);
    children.set(node.parent, list);
  });
  const lines: {
    key: string;
    depth: number;
    index?: number;
    category?: number;
  }[] = [];
  const walk = (index: number) => {
    lines.push({ key: `n${index}`, depth: plan.nodes[index]!.depth, index });
    for (const child of children.get(index) ?? []) walk(child);
  };
  const roots = children.get(null) ?? [];
  const groups: (number | null)[] = [...plan.categories.map((_, i) => i), null];
  for (const group of groups) {
    const inGroup = roots.filter((r) => plan.nodes[r]!.category === group);
    if (group === null && !inGroup.length) continue;
    lines.push({
      key: `c${group}`,
      depth: 0,
      ...(group === null ? {} : { category: group }),
    });
    for (const root of inGroup) walk(root);
  }
  return (
    <ul className="hierarchy-preview">
      {lines.slice(0, previewLimit).map((line) => {
        if (line.index === undefined) {
          const category =
            line.category === undefined
              ? null
              : plan.categories[line.category]!;
          return (
            <li key={line.key} className="hierarchy-category">
              <strong>
                {category?.name ?? t("catalog.rows.uncategorized")}
              </strong>
              {category?.existingId && (
                <span className="badge">{t("catalog.hierarchy.existing")}</span>
              )}
            </li>
          );
        }
        const node = plan.nodes[line.index]!;
        const file = files.get(line.index);
        return (
          <li
            key={line.key}
            style={{ paddingInlineStart: `${line.depth * 18}px` }}
          >
            <span>{node.name}</span>
            {node.existingId && (
              <span className="badge">{t("catalog.hierarchy.existing")}</span>
            )}
            {file && (
              <span className="badge status-active" title={file}>
                {t("catalog.hierarchy.withFile", { name: file })}
              </span>
            )}
          </li>
        );
      })}
      {lines.length > previewLimit && (
        <li className="muted">
          {t("catalog.hierarchy.moreLines", {
            count: lines.length - previewLimit,
          })}
        </li>
      )}
    </ul>
  );
}
