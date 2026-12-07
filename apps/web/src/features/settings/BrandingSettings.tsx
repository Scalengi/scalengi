import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ImageUp, RotateCcw } from "lucide-react";
import {
  BRANDING_ICON_MAX_BYTES,
  BRANDING_LOGO_MAX_BYTES,
  DEFAULT_TOOL_NAME,
  brandingIconTypes,
  brandingLogoTypes,
  organizationBrandingSchema,
  type OrganizationBranding,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { Button, ErrorNotice, Field, Loading } from "../../shared/ui.js";
import {
  SettingsCard,
  SettingsForm,
} from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  BRANDING_PATH,
  resolveBranding,
  useBranding,
} from "../../shared/branding.js";
type ImageKey = "icon" | "logo";
const limits: Record<
  ImageKey,
  { types: readonly string[]; max: number; accept: string }
> = {
  icon: {
    types: brandingIconTypes,
    max: BRANDING_ICON_MAX_BYTES,
    accept: ".png,.svg,.ico,image/png,image/svg+xml,image/x-icon",
  },
  logo: {
    types: brandingLogoTypes,
    max: BRANDING_LOGO_MAX_BYTES,
    accept:
      ".png,.svg,.jpg,.jpeg,.webp,image/png,image/svg+xml,image/jpeg,image/webp",
  },
};
/** Media type of a chosen file; ICO files are announced under several names. */
function mediaType(file: File) {
  const type = file.type.toLowerCase();
  if (type === "image/vnd.microsoft.icon" || /\.ico$/i.test(file.name))
    return "image/x-icon";
  if (!type && /\.svg$/i.test(file.name)) return "image/svg+xml";
  return type;
}
function readAsDataUrl(file: File, type: string) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = String(reader.result).split(",", 2)[1] ?? "";
      resolve(`data:${type};base64,${base64}`);
    };
    reader.onerror = () => reject(reader.error ?? new Error("read"));
    reader.readAsDataURL(file);
  });
}
/** Tool name, browser icon and menu logo of the organization. */
export function BrandingSettings({
  api,
  isAdmin,
}: {
  api: ApiClient;
  isAdmin: boolean;
}) {
  const { t } = useI18n();
  const branding = useBranding();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(BRANDING_PATH, organizationBrandingSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load, true);
  const [draft, setDraft] = useState<OrganizationBranding | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const mutation = useMutation(() => {
    setDraft(null);
    reload();
    branding.refresh();
  });
  const saved = state.status === "ready" ? state.data : null;
  // A new saved value (after saving or reloading) replaces an untouched draft.
  useEffect(() => setDraft(null), [saved]);
  const card = (children: ReactNode) => (
    <SettingsCard
      id="settings-general-branding"
      title={t("settings.branding.title")}
      description={
        isAdmin
          ? t("settings.branding.description")
          : `${t("settings.branding.description")} ${t("settings.branding.adminOnly")}`
      }
    >
      {children}
    </SettingsCard>
  );
  if (state.status === "loading") return card(<Loading />);
  if (state.status === "error")
    return card(<ErrorNotice error={state.error} retry={reload} />);
  const value = draft ?? state.data;
  const preview = resolveBranding(value);
  const changed =
    draft !== null &&
    (draft.toolName !== state.data.toolName ||
      draft.icon !== state.data.icon ||
      draft.logo !== state.data.logo);
  const update = (next: Partial<OrganizationBranding>) =>
    setDraft({ ...value, ...next });
  async function choose(key: ImageKey, file: File | undefined) {
    setProblem(null);
    if (!file) return;
    const { types, max } = limits[key];
    const type = mediaType(file);
    if (!types.includes(type))
      return setProblem(t(`settings.branding.${key}Type`));
    if (file.size > max)
      return setProblem(
        t("settings.branding.tooLarge", { size: Math.round(max / 1024) }),
      );
    try {
      update({ [key]: await readAsDataUrl(file, type) });
    } catch {
      setProblem(t("settings.branding.unreadable"));
    }
  }
  return card(
    <SettingsForm
      busy={mutation.busy}
      error={mutation.error}
      readOnly={!isAdmin}
      dirty={changed}
      onReset={() => {
        setDraft(null);
        setProblem(null);
      }}
      className="branding-settings"
      onSubmit={(event) => {
        event.preventDefault();
        const toolName = value.toolName?.trim() || null;
        void mutation.run(() =>
          api.request(BRANDING_PATH, organizationBrandingSchema, {
            method: "PUT",
            body: { ...value, toolName },
          }),
        );
      }}
    >
      <Field
        label={t("settings.branding.toolName")}
        hint={t("settings.branding.toolNameHint")}
      >
        <input
          name="toolName"
          value={value.toolName ?? ""}
          placeholder={DEFAULT_TOOL_NAME}
          maxLength={60}
          onChange={(event) => update({ toolName: event.target.value || null })}
        />
      </Field>
      {(["icon", "logo"] as const).map((key) => (
        <ImageChoice
          key={key}
          imageKey={key}
          current={preview[key]}
          custom={value[key] !== null}
          onChoose={(file) => void choose(key, file)}
          onReset={() => update({ [key]: null })}
        />
      ))}
      {problem && (
        <div role="alert" className="notice error">
          {problem}
        </div>
      )}
      <div
        className="branding-preview"
        aria-label={t("settings.branding.preview")}
        role="group"
      >
        <span className="branding-preview-label">
          {t("settings.branding.preview")}
        </span>
        <div className="branding-preview-tab">
          <img src={preview.icon} alt="" />
          <span>{preview.name}</span>
        </div>
        <div className="branding-preview-menu">
          <img src={preview.logo} alt="" />
          <strong>{preview.name}</strong>
        </div>
        {changed && (
          <small className="muted">{t("settings.branding.unsaved")}</small>
        )}
      </div>
    </SettingsForm>,
  );
}
function ImageChoice({
  imageKey,
  current,
  custom,
  onChoose,
  onReset,
}: {
  imageKey: ImageKey;
  current: string;
  custom: boolean;
  onChoose: (file: File | undefined) => void;
  onReset: () => void;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const { accept, max } = limits[imageKey];
  return (
    <div className="branding-image">
      <img
        className={`branding-image-${imageKey}`}
        src={current}
        alt={t(`settings.branding.${imageKey}Current`)}
      />
      <div>
        <strong>{t(`settings.branding.${imageKey}`)}</strong>
        <small className="muted">
          {t(`settings.branding.${imageKey}Hint`, {
            size: Math.round(max / 1024),
          })}
        </small>
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        aria-label={t(`settings.branding.${imageKey}Choose`)}
        data-branding-file={imageKey}
        onChange={(event) => {
          onChoose(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <Button onClick={() => input.current?.click()}>
        <ImageUp size={16} aria-hidden="true" />
        {t("settings.branding.choose")}
      </Button>
      {custom && (
        <Button onClick={onReset}>
          <RotateCcw size={16} aria-hidden="true" />
          {t(`settings.branding.${imageKey}Reset`)}
        </Button>
      )}
    </div>
  );
}
