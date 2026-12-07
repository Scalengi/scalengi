import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Search } from "lucide-react";
import { DetailPanel } from "../detail-panel/DetailPanel.js";
import { Button, ErrorNotice } from "../ui.js";
import { useI18n } from "../i18n/public.js";
import {
  discardUnsaved,
  saveUnsaved,
  UnsavedScopeProvider,
  useHasUnsavedChanges,
  useNewUnsavedScope,
  useChangeTracking,
  useSavableForm,
  useUnsavedScope,
} from "../unsaved-changes.js";
import "./settings-page.css";

/**
 * Building blocks of the settings and administration pages (* docs/ux/settings-audit.md): one bar per page, the list on the left, the
 * selected or new item edited in the panel on the right, explicit saving and
 * destructive confirmations inline. Saving is on demand — the page bar
 * shows « Enregistrer » and « Annuler » only while a card changed, a panel its own
 * buttons only once its item changed — and the one dialog asks before unsaved
 * changes are lost (unsaved-changes.ts).
 */

/**
 * The page's one line: title and count, then its search and actions. The
 * description stays available to assistive technologies, not on screen. On a
 * settings page, « Annuler » and « Enregistrer » appear last while a card changed.
 */
export function PageBar({
  title,
  count,
  description,
  search,
  children,
}: {
  title: string;
  count?: string | undefined;
  description?: string | undefined;
  search?:
    | {
        readonly label: string;
        readonly value: string;
        readonly onChange: (value: string) => void;
      }
    | undefined;
  /** Filters and actions, the primary one last. */
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <header
      className="page-bar"
      role="toolbar"
      aria-label={title}
      aria-describedby={description ? id : undefined}
    >
      <div className="page-bar-title">
        <h2>{title}</h2>
        {count !== undefined && (
          <span className="muted" role="status">
            {count}
          </span>
        )}
        {description && (
          <p id={id} className="sr-only">
            {description}
          </p>
        )}
      </div>
      {search && (
        <label className="search-control">
          <Search size={16} />
          <input
            type="search"
            aria-label={search.label}
            placeholder={`${search.label}…`}
            maxLength={120}
            value={search.value}
            onChange={(event) => search.onChange(event.target.value)}
          />
        </label>
      )}
      {children}
      <PageChanges />
    </header>
  );
}

/** Cancel and save every changed card of the page, shown only while one changed. */
function PageChanges() {
  const { t } = useI18n();
  const scope = useUnsavedScope();
  const page = scope?.kind === "page" ? scope.id : undefined;
  const dirty = useHasUnsavedChanges(page, true);
  const [saving, setSaving] = useState(false);
  if (!page || (!dirty && !saving)) return null;
  return (
    <span
      className="page-bar-changes"
      role="group"
      aria-label={t("unsaved.pending")}
    >
      <Button disabled={saving} onClick={() => discardUnsaved(page, true)}>
        {t("common.cancel")}
      </Button>
      <Button
        className="primary"
        disabled={saving}
        onClick={() => {
          setSaving(true);
          void saveUnsaved(page, true).finally(() => setSaving(false));
        }}
      >
        {saving ? t("common.saving") : t("common.save")}
      </Button>
    </span>
  );
}

/** A settings page: its bar on top, its content below, on one surface. */
export function SettingsSurface({
  bar,
  children,
  className = "",
}: {
  bar: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  // The cards of the page are saved together from its bar.
  const scope = useNewUnsavedScope("page");
  return (
    <UnsavedScopeProvider value={scope}>
      <section className={`settings-surface ${className}`}>
        {bar}
        {children}
      </section>
    </UnsavedScopeProvider>
  );
}

/**
 * Cancel and save, at the bottom of a form; cancel only when something changed.
 * `whenDirty` shows both only once something changed.
 */
export function SaveBar({
  busy,
  dirty,
  onCancel,
  label,
  start,
  whenDirty = false,
}: {
  busy: boolean;
  /** Nothing to save yet: both buttons stay disabled. */
  dirty?: boolean | undefined;
  onCancel?: (() => void) | undefined;
  label?: string | undefined;
  /** A secondary action on the left, such as deleting. */
  start?: ReactNode;
  whenDirty?: boolean;
}) {
  const { t } = useI18n();
  if (whenDirty && !dirty && !busy)
    return start ? (
      <div className="save-bar">
        <span className="save-bar-start">{start}</span>
      </div>
    ) : null;
  return (
    <div className="save-bar">
      {start && <span className="save-bar-start">{start}</span>}
      {onCancel && (
        <Button disabled={busy || dirty === false} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      )}
      <Button
        type="submit"
        className="primary"
        disabled={busy || dirty === false}
      >
        {busy ? t("common.saving") : (label ?? t("common.save"))}
      </Button>
    </div>
  );
}

/**
 * The item being created or edited, in the panel beside the list: fields, then
 * cancel and save at the bottom. `readOnly` shows the same fields without saving.
 */
export function EditPanel({
  title,
  heading,
  actions,
  onClose,
  onSubmit,
  busy,
  error,
  dirty,
  submitLabel,
  footerStart,
  readOnly = false,
  children,
}: {
  title: string;
  heading?: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  busy: boolean;
  error: unknown;
  dirty?: boolean | undefined;
  submitLabel?: string | undefined;
  footerStart?: ReactNode;
  readOnly?: boolean;
  children: ReactNode;
}) {
  return (
    <DetailPanel
      title={title}
      heading={heading}
      actions={actions}
      onClose={onClose}
      className="edit-panel"
    >
      <EditPanelForm
        onClose={onClose}
        onSubmit={onSubmit}
        busy={busy}
        error={error}
        dirty={dirty}
        submitLabel={submitLabel}
        footerStart={footerStart}
        readOnly={readOnly}
      >
        {children}
      </EditPanelForm>
    </DetailPanel>
  );
}

/** The form of an `EditPanel`, inside the panel's scope of unsaved changes. */
function EditPanelForm({
  onClose,
  onSubmit,
  busy,
  error,
  dirty,
  submitLabel,
  footerStart,
  readOnly,
  children,
}: {
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  busy: boolean;
  error: unknown;
  dirty?: boolean | undefined;
  submitLabel?: string | undefined;
  footerStart?: ReactNode;
  readOnly: boolean;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const changed = useChangeTracking(form, busy, error);
  const pending = !readOnly && (dirty ?? changed.value);
  const unsaved = useSavableForm({
    form,
    busy,
    error,
    dirty: pending,
    discard: () => {
      form.current?.reset();
      changed.clear();
    },
  });
  return (
    <form ref={form} className="edit-panel-form" onSubmit={onSubmit}>
      <fieldset disabled={busy || readOnly}>{children}</fieldset>
      {error != null && <ErrorNotice error={error} />}
      {!readOnly && (
        <SaveBar
          busy={busy}
          dirty={pending}
          whenDirty
          onCancel={() => {
            // Explicitly dropped: closing must not ask about it again.
            unsaved.discard();
            onClose();
          }}
          label={submitLabel}
          start={footerStart}
        />
      )}
    </form>
  );
}

/**
 * Confirmation of a destructive action, where the action was asked: what will
 * happen, then keep or confirm. Never a dialog.
 */
export function InlineConfirm({
  title,
  description,
  confirmLabel,
  busyLabel,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirmLabel?: string | undefined;
  busyLabel?: string | undefined;
  busy: boolean;
  error: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  // Asked from a footer or a toolbar: bring the question into view.
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div ref={box} className="inline-confirm" role="alert" aria-labelledby={id}>
      <strong id={id}>{title}</strong>
      <p>{description}</p>
      {error != null && <ErrorNotice error={error} />}
      <div className="inline-confirm-actions">
        <Button disabled={busy} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button className="danger" disabled={busy} onClick={onConfirm}>
          {busy
            ? (busyLabel ?? t("common.deleting"))
            : (confirmLabel ?? t("common.confirmDeletion"))}
        </Button>
      </div>
    </div>
  );
}

/** A group of settings on a form page: title, one sentence, its fields. */
export function SettingsCard({
  title,
  description,
  id,
  children,
}: {
  title: string;
  description?: string | undefined;
  id?: string | undefined;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <section className="settings-card" id={id} aria-labelledby={heading}>
      <header>
        <h3 id={heading}>{title}</h3>
        {description && <p className="muted">{description}</p>}
      </header>
      {children}
    </section>
  );
}

/** One setting: its name and hint on the left, its control on the right. */
export function SettingRow({
  label,
  hint,
  control,
  status,
}: {
  label: string;
  hint?: string | undefined;
  control: ReactNode;
  status?: string | undefined;
}) {
  return (
    <label className="setting-row">
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      {control}
      {status && <span className="setting-row-status">{status}</span>}
    </label>
  );
}

/**
 * The form of a settings card: its fields, changed once a field changed. Cancel
 * restores the saved values (`onReset` for controlled fields); a successful save
 * clears the change. `dirty` overrides the tracking when the card keeps its own
 * draft. On a settings page the page bar saves and cancels every changed
 * card; elsewhere the card keeps its own cancel and save.
 */
export function SettingsForm({
  busy,
  error,
  readOnly = false,
  dirty,
  onSubmit,
  onReset,
  label,
  className,
  children,
}: {
  busy: boolean;
  error: unknown;
  readOnly?: boolean;
  dirty?: boolean | undefined;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset?: (() => void) | undefined;
  label?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const changed = useChangeTracking(form, busy, error);
  const scope = useUnsavedScope();
  const pending = !readOnly && (dirty ?? changed.value);
  useSavableForm({
    form,
    busy,
    error,
    dirty: pending,
    discard: () => form.current?.reset(),
  });
  return (
    <form
      ref={form}
      className={className}
      onReset={() => {
        changed.clear();
        onReset?.();
      }}
      onSubmit={onSubmit}
    >
      <fieldset disabled={busy || readOnly}>{children}</fieldset>
      {error != null && <ErrorNotice error={error} />}
      {!readOnly && scope?.kind !== "page" && (
        <SaveBar
          busy={busy}
          dirty={pending}
          label={label}
          onCancel={() => form.current?.reset()}
        />
      )}
    </form>
  );
}
