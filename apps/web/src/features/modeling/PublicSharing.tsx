import {
  okSchema,
  publicShareCreatedSchema,
  publicSharesSchema,
  processHistorySchema,
} from "@scalengi/contracts";
import { useCallback, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice, Field, Loading } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
/** A public link shows the published version: without one there is nothing to share. */
export function PublicSharing({ api, id }: { api: ApiClient; id: string }) {
  const { t, formatDate } = useI18n();
  const [days, setDays] = useState(7),
    [link, setLink] = useState(""),
    [copied, setCopied] = useState(false);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [shares, versions] = await Promise.all([
        api.request(
          `/api/v1/processes/${id}/public-shares`,
          publicSharesSchema,
          { signal },
        ),
        api.request(
          `/api/v1/processes/${id}/history?page=1&limit=1`,
          processHistorySchema,
          { signal },
        ),
      ]);
      // The newest version that was in force is the current one unless superseded.
      const published = versions.versions[0]?.supersededAt === null;
      return { ...shares, published };
    },
    [api, id],
  );
  const { state, reload } = useResource(load, true);
  const published = state.status === "ready" && state.data.published;
  const mutation = useMutation(reload);
  return (
    <section
      className="public-sharing"
      aria-label={t("modeling.publicShare.title")}
    >
      <h3>{t("modeling.publicShare.title")}</h3>
      <p className="muted">{t("modeling.publicShare.description")}</p>
      <Field label={t("modeling.publicShare.expiration")}>
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          disabled={mutation.busy}
        >
          {[1, 7, 30, 90].map((value) => (
            <option key={value} value={value}>
              {t("modeling.publicShare.days", { count: value })}
            </option>
          ))}
        </select>
      </Field>
      {state.status === "ready" && !published && (
        <p className="notice" role="note">
          {t("modeling.publicShare.needsPublished")}
        </p>
      )}
      <Button
        disabled={mutation.busy || !published}
        onClick={() =>
          void mutation.run(async () => {
            const result = await api.request(
              `/api/v1/processes/${id}/public-shares`,
              publicShareCreatedSchema,
              { method: "POST", body: { expiresInDays: days } },
            );
            setLink(
              new URL(
                `#shared/${result.token}`,
                location.origin + location.pathname,
              ).href,
            );
            setCopied(false);
          })
        }
      >
        {t("modeling.publicShare.create")}
      </Button>
      {link && (
        <>
          <Field
            label={t("modeling.publicShare.new")}
            hint={t("modeling.publicShare.newHint")}
          >
            <input
              aria-label={t("modeling.publicShare.new")}
              readOnly
              value={link}
              onFocus={(e) => e.target.select()}
            />
          </Field>
          <Button
            onClick={() =>
              void navigator.clipboard
                .writeText(link)
                .then(() => setCopied(true))
                .catch(() => setCopied(false))
            }
          >
            {copied
              ? t("modeling.sharing.copied")
              : t("modeling.publicShare.copy")}
          </Button>
        </>
      )}
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        <ul className="modeling-grants">
          {state.data.shares.map((share) => (
            <li key={share.id}>
              <span>
                {t("modeling.publicShare.version", {
                  number: share.versionNumber,
                })}{" "}
                ·{" "}
                {share.revokedAt
                  ? t("modeling.publicShare.revoked")
                  : new Date(share.expiresAt).getTime() <= Date.now()
                    ? t("modeling.publicShare.expired")
                    : t("modeling.publicShare.expires", {
                        date: formatDate(share.expiresAt, {
                          dateStyle: "short",
                          timeStyle: "medium",
                        }),
                      })}
              </span>
              {!share.revokedAt && (
                <Button
                  disabled={mutation.busy}
                  onClick={() =>
                    void mutation.run(async () => {
                      await api.request(
                        `/api/v1/processes/${id}/public-shares/${share.id}`,
                        okSchema,
                        { method: "DELETE" },
                      );
                      setLink("");
                    })
                  }
                >
                  {t("modeling.publicShare.revoke")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mutation.error != null && <ErrorNotice error={mutation.error} />}
    </section>
  );
}
