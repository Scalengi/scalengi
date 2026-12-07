import { Star } from "lucide-react";
import { okSchema } from "@scalengi/contracts";
import type { ProcessContext } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { TooltipButton } from "../../shared/TooltipButton.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";

/** Favorite toggle of the open diagram; it left the catalog card. */
export function ProcessFavorite({
  api,
  process,
  onChanged,
}: {
  api: ApiClient;
  process: ProcessContext["process"];
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onChanged);
  const label = t(
    process.favorite
      ? "catalog.explorer.unfavorite"
      : "catalog.explorer.favorite",
    { name: process.name },
  );
  return (
    <TooltipButton
      side="bottom"
      className="modeling-favorite"
      aria-label={label}
      tooltip={label}
      aria-pressed={process.favorite}
      disabled={mutation.busy}
      onClick={() =>
        void mutation.run(() =>
          api.request(
            `/api/v1/catalogs/${process.catalogId}/processes/${process.id}/favorite`,
            okSchema,
            { method: "PUT", body: { enabled: !process.favorite } },
          ),
        )
      }
    >
      <Star size={16} fill={process.favorite ? "currentColor" : "none"} />
    </TooltipButton>
  );
}
