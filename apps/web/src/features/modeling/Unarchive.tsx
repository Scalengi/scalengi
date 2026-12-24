import { enteredTexts } from "../../shared/content-languages.js";
import type { ProcessContext } from "@scalengi/contracts";
import { idResponseSchema } from "@scalengi/contracts";
import { ArchiveRestore } from "lucide-react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { ErrorNotice } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import { TooltipButton } from "../../shared/TooltipButton.js";

/**
 * An archived diagram is read only; its managers bring it back to Publié
 * (owner review 2026-12-11). The server checks the same right.
 */
export function Unarchive({
  api,
  context,
  onDone,
}: {
  api: ApiClient;
  context: ProcessContext;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onDone);
  const process = context.process;
  const label = t("modeling.archived.restore");
  return (
    <>
      <TooltipButton
        aria-label={label}
        tooltip={label}
        disabled={mutation.busy}
        onClick={() =>
          void mutation.run(() =>
            api.request(
              `/api/v1/catalogs/${process.catalogId}/processes/${process.id}`,
              idResponseSchema,
              {
                method: "PUT",
                body: {
                  version: process.version,
                  ...enteredTexts(process),
                  status: "active",
                  categoryId: process.categoryId,
                },
              },
            ),
          )
        }
      >
        <ArchiveRestore size={16} />
      </TooltipButton>
      {mutation.error != null && <ErrorNotice error={mutation.error} />}
    </>
  );
}
