// Address of the read-only OData feed, with a copy button. Shared by the tool
// settings' OData section (every catalog) and the catalog settings (one catalog).
import { useState } from "react";
import { Copy, Check } from "lucide-react";
import { odataFeedUrl } from "@scalengi/contracts";
import { Button } from "./ui.js";
import { useI18n } from "./i18n/public.js";

export function FeedAddress({
  label,
  hint,
  catalogId,
}: {
  label: string;
  hint?: string;
  catalogId?: string;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const url = odataFeedUrl(location.origin, catalogId);
  return (
    <div className="feed-address">
      <label className="field">
        <span>{label}</span>
        <span className="feed-address-value">
          <input readOnly value={url} onFocus={(e) => e.target.select()} />
          <Button
            onClick={() =>
              void navigator.clipboard
                .writeText(url)
                .then(() => setCopied(true))
                .catch(() => setCopied(false))
            }
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? t("odata.copied") : t("odata.copy")}
          </Button>
        </span>
        {hint && <small>{hint}</small>}
      </label>
    </div>
  );
}
