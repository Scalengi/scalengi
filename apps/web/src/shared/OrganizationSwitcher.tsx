import { lazy, Suspense, useRef, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import type { Workspace } from "@scalengi/contracts";
import { AnchoredPopover } from "./AnchoredPopover.js";

// Loaded when the list opens: the component library stays out of the shell's bundle.
const OptionList = lazy(() =>
  import("./overlays/public.js").then((module) => ({
    default: module.OptionList,
  })),
);
import { useI18n } from "./i18n/public.js";
import { useBranding } from "./branding.js";
export function OrganizationSwitcher({
  organizations,
  id,
  rail,
  onChange,
}: {
  organizations: Workspace["organizations"];
  id: string | null;
  rail: boolean;
  onChange: (id: string) => void;
}) {
  const { t } = useI18n();
  const branding = useBranding();
  /**
   * Owner first, then the access role: system roles translated unless renamed
   *, custom ones by name.
   */
  const roleLabel = (item: Workspace["organizations"][number]) =>
    item.role === "owner"
      ? t("roles.owner")
      : item.accessRole?.systemKey && !item.accessRole.renamed
        ? t(`roles.${item.accessRole.systemKey}`)
        : (item.accessRole?.name ?? t(`roles.${item.role}`));
  // No search and no creation here; organizations are created
  // from the instance administration only.
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const organization = organizations.find((item) => item.id === id);
  return (
    <>
      <button
        ref={trigger}
        className="organization-switch"
        type="button"
        aria-label={t("organizations.change")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <img src={branding.logo} alt={branding.name} />
        <div>
          <strong>{organization?.name ?? branding.name}</strong>
          <small>
            {organization
              ? roleLabel(organization)
              : t("organizations.signedIn")}
          </small>
        </div>
        <ChevronsUpDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <AnchoredPopover
          anchor={trigger}
          title={t("organizations.title")}
          width={280}
          side={rail ? "right-start" : "bottom-start"}
          onClose={() => setOpen(false)}
          className="organization-menu"
        >
          <Suspense fallback={null}>
            <OptionList
              label={t("organizations.list")}
              selectedId={id}
              onChoose={(chosen) => {
                setOpen(false);
                onChange(chosen);
              }}
              options={organizations.map((item) => ({
                id: item.id,
                textValue: item.name,
                content: (
                  <>
                    <span className="organization-mark">
                      {item.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span>
                      <strong>{item.name}</strong>
                      <small>{roleLabel(item)}</small>
                    </span>
                    {item.id === id && <Check size={15} />}
                  </>
                ),
              }))}
            />
          </Suspense>
        </AnchoredPopover>
      )}
    </>
  );
}
