import { useEffect, useRef, useId, useState } from "react";
import type {
  ReactNode,
  FormEvent,
  ButtonHTMLAttributes,
  ChangeEvent,
} from "react";
import { Inbox, Upload, X } from "lucide-react";
import { ApiError, errorMessage } from "./api.js";
import { useI18n } from "./i18n/public.js";
import { useChangeTracking, useSavableForm } from "./unsaved-changes.js";
export function Button({
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props}>
      {children}
    </button>
  );
}
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p className="muted">{description}</p>
      </div>
      {action}
    </div>
  );
}
export function Panel({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <span aria-hidden="true">
        <Inbox size={24} />
      </span>
      <h3>{title}</h3>
      {children}
    </div>
  );
}
export function ErrorNotice({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  const { t } = useI18n();
  // A page that is not open to the person is no failure to
  // retry; it says so and leads back to the catalogues.
  if (
    retry &&
    error instanceof ApiError &&
    (error.status === 403 || error.status === 404)
  )
    return (
      <div role="alert" className="notice error">
        {t("common.notAccessible")}
        <a className="button" href="#processes">
          {t("common.backToCatalogs")}
        </a>
      </div>
    );
  return (
    <div role="alert" className="notice error">
      {errorMessage(error)}
      {retry && <Button onClick={retry}>{t("common.retry")}</Button>}
    </div>
  );
}
export function Loading() {
  const { t } = useI18n();
  return (
    <p role="status" className="notice">
      {t("common.loading")}
    </p>
  );
}
/**
 * File chooser drawn like the app's buttons, with the chosen file's name. The
 * native input stays (hidden but focusable) so the label, keyboard and screen
 * readers keep working; place it inside a `Field`.
 */
export function FilePicker({
  label,
  accept,
  disabled,
  onFile,
  onFiles,
}: {
  /** Name of the input: the field's label, without the button and file texts. */
  label: string;
  accept?: string;
  disabled?: boolean;
  onFile?: (file: File) => void;
  /** Several files at once (the input then accepts a multiple choice). */
  onFiles?: (files: File[]) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const status = useId();
  return (
    <span className="file-picker" data-disabled={disabled || undefined}>
      <input
        type="file"
        className="file-picker-input"
        aria-label={label}
        // The chosen file is the input's description.
        aria-describedby={status}
        accept={accept}
        disabled={disabled}
        multiple={Boolean(onFiles)}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (!files.length) return;
          setName(
            files.length === 1
              ? files[0]!.name
              : t("common.filesChosen", { count: files.length }),
          );
          if (onFiles) onFiles(files);
          else onFile?.(files[0]!);
        }}
      />
      <span className="button file-picker-button" aria-hidden="true">
        <Upload size={14} />
        {t("common.chooseFile")}
      </span>
      <span
        id={status}
        className="file-picker-name"
        aria-hidden="true"
        title={name || undefined}
      >
        {name || t("common.noFileChosen")}
      </span>
    </span>
  );
}
export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
/**
 * A form with its cancel and save buttons. `guard` (unsaved-changes.ts):
 * the buttons appear only once a field changed (`dirty` when the caller keeps its
 * own draft), leaving asks before dropping the change, and cancel forgets it
 * (`onDiscard` restores a controlled draft) before `onCancel`.
 */
export function Form({
  children,
  onSubmit,
  busy,
  error,
  label,
  onCancel,
  className,
  readOnly = false,
  guard = false,
  dirty,
  onDiscard,
}: {
  children: ReactNode;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  busy: boolean;
  error: unknown;
  label?: string;
  onCancel?: () => void;
  className?: string;
  readOnly?: boolean;
  guard?: boolean;
  dirty?: boolean | undefined;
  onDiscard?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const form = useRef<HTMLFormElement>(null);
  const changed = useChangeTracking(form, busy, error, guard);
  const pending = guard && !readOnly && (dirty ?? changed.value);
  const unsaved = useSavableForm({
    form,
    busy,
    error,
    dirty: pending,
    discard: () => {
      form.current?.reset();
      changed.clear();
      onDiscard?.();
    },
  });
  const actions = !guard || pending || busy;
  return (
    <form ref={form} onSubmit={onSubmit} className={className}>
      <fieldset disabled={busy || readOnly}>
        {children}
        {error != null && <ErrorNotice error={error} />}
        {actions && (
          <div className="form-actions">
            {(onCancel || guard) && !readOnly && (
              <Button
                disabled={busy}
                onClick={() => {
                  if (guard) unsaved.discard();
                  onCancel?.();
                }}
              >
                {t("common.cancel")}
              </Button>
            )}
            {!readOnly && (
              <Button type="submit" className="primary" disabled={busy}>
                {busy ? t("common.saving") : (label ?? t("common.save"))}
              </Button>
            )}
          </div>
        )}
      </fieldset>
      {readOnly && onCancel && (
        <Button onClick={onCancel}>{t("common.close")}</Button>
      )}
    </form>
  );
}
export function Modal({
  title,
  description,
  children,
  onClose,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="modal-heading">
        <h2 id={id}>{title}</h2>
        <Button onClick={onClose} aria-label={t("common.close")}>
          <X size={16} />
        </Button>
      </div>
      {description && <p className="muted">{description}</p>}
      {children}
    </dialog>
  );
}
export function Confirm({
  title,
  description,
  onClose,
  onConfirm,
  busy,
  error,
  confirmLabel,
  busyLabel,
}: {
  title: string;
  description: string;
  onClose: () => void;
  onConfirm: () => void;
  busy: boolean;
  error: unknown;
  confirmLabel?: string;
  busyLabel?: string;
}) {
  const { t } = useI18n();
  return (
    <Modal title={title} onClose={onClose}>
      <p>{description}</p>
      {error != null && <ErrorNotice error={error} />}
      <div className="form-actions">
        <Button disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button className="danger" disabled={busy} onClick={onConfirm}>
          {busy
            ? (busyLabel ?? t("common.deleting"))
            : (confirmLabel ?? t("common.confirmDeletion"))}
        </Button>
      </div>
    </Modal>
  );
}
/**
 * A destructive confirmation shown in place, inside the panel it concerns, instead of
 * a dialog. Cancel takes the focus, so Enter never deletes.
 */
export function InlineConfirm({
  title,
  description,
  onCancel,
  onConfirm,
  busy,
  error,
  confirmLabel,
}: {
  title: string;
  description: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy: boolean;
  error: unknown;
  /** Defaults to "Confirm the deletion". */
  confirmLabel?: string;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <section className="inline-confirm" role="group" aria-labelledby={id}>
      <strong id={id}>{title}</strong>
      <p>{description}</p>
      {error != null && <ErrorNotice error={error} />}
      <div className="form-actions">
        <Button autoFocus disabled={busy} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button className="danger" disabled={busy} onClick={onConfirm}>
          {busy
            ? t("common.deleting")
            : (confirmLabel ?? t("common.confirmDeletion"))}
        </Button>
      </div>
    </section>
  );
}
export function Navigation<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <nav aria-label={label} className="tabs">
      {items.map((item) => (
        <Button
          key={item.id}
          aria-current={value === item.id ? "page" : undefined}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </Button>
      ))}
    </nav>
  );
}
export function text(form: HTMLFormElement, key: string) {
  return String(new FormData(form).get(key) ?? "").trim();
}

export function SplitDivider({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const pointerY = useRef<number | null>(null);
  const { t } = useI18n();
  const resize = (next: number) => onChange(Math.min(65, Math.max(20, next)));
  return (
    <div
      className="split-handle"
      role="separator"
      tabIndex={0}
      aria-label={t("controls.splitHeight")}
      aria-orientation="horizontal"
      aria-valuemin={20}
      aria-valuemax={65}
      aria-valuenow={Math.round(value)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        pointerY.current = e.clientY;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (pointerY.current === null) return;
        const height =
          e.currentTarget.parentElement?.getBoundingClientRect().height;
        if (height)
          resize(value + ((e.clientY - pointerY.current) * 100) / height);
        pointerY.current = e.clientY;
      }}
      onPointerUp={() => {
        pointerY.current = null;
      }}
      onLostPointerCapture={() => {
        pointerY.current = null;
      }}
      onKeyDown={(e) => {
        const next =
          e.key === "ArrowUp"
            ? value - 2
            : e.key === "ArrowDown"
              ? value + 2
              : e.key === "Home"
                ? 20
                : e.key === "End"
                  ? 65
                  : null;
        if (next !== null) {
          e.preventDefault();
          resize(next);
        }
      }}
    >
      <span aria-hidden="true" />
    </div>
  );
}
