import { Download, Upload } from "lucide-react";
import {
  parseRepositoryText,
  repositoryToYaml,
  MAX_IMPORT_BYTES,
} from "./model/public.js";
import {
  inventoryRepositorySchema,
  inventoryImportResultSchema,
} from "@scalengi/contracts";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
function download(content: string) {
  const url = URL.createObjectURL(
    new Blob([content], { type: "application/yaml" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "referentiel-scalengi.yaml";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function RepositoryTransfer({
  api,
  canEdit,
  onChanged,
}: {
  api: ApiClient;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const transfer = useMutation(onChanged);
  const { t } = useI18n();
  return (
    <>
      <span
        className="metamodel-transfer"
        role="group"
        aria-label={t("inventory.transfer")}
      >
        <Button
          className="icon-button"
          aria-label={t("inventory.export")}
          title={t("inventory.export")}
          disabled={transfer.busy}
          onClick={() =>
            void transfer.run(async () =>
              download(
                repositoryToYaml(
                  await api.request(
                    "/api/v1/inventory/export",
                    inventoryRepositorySchema,
                  ),
                ),
              ),
            )
          }
        >
          <Download size={15} />
        </Button>
        {canEdit && (
          <label
            className="inventory-import icon-button"
            title={t("inventory.import")}
          >
            <Upload size={15} />
            <input
              aria-label={t("inventory.import")}
              type="file"
              accept=".yaml,.yml,.json"
              disabled={transfer.busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file)
                  void transfer.run(async () => {
                    let repository: ReturnType<
                      typeof inventoryRepositorySchema.parse
                    >;
                    try {
                      if (file.size > MAX_IMPORT_BYTES) throw new Error("size");
                      repository = inventoryRepositorySchema.parse(
                        parseRepositoryText(await file.text()),
                      );
                    } catch {
                      throw new ApiError("INVENTORY_IMPORT_INVALID", 400);
                    }
                    await api.request(
                      "/api/v1/inventory/import",
                      inventoryImportResultSchema,
                      { method: "POST", body: { mode: "merge", repository } },
                    );
                  });
              }}
            />
          </label>
        )}
      </span>
      {transfer.error != null && <ErrorNotice error={transfer.error} />}
    </>
  );
}
