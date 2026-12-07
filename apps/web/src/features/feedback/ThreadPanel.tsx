import { useCallback, useState, useEffect } from "react";
import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Star,
  Archive,
  Reply,
  Trash2,
  ExternalLink,
} from "lucide-react";
import { idResponseSchema, okSchema } from "@scalengi/contracts";
import {
  feedbackDetailSchema,
  type FeedbackMessage,
} from "@scalengi/contracts/extensions";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource, sameResource } from "../../shared/use-resource.js";
import { Composer } from "./Composer.js";
import { useVisibleRefresh } from "./hooks.js";
import type { MessageKey } from "../../shared/i18n/catalog.js";
/** Message keys of the feedback statuses, rendered with `t(...)`. */
export const statusNames = {
  new: "feedback.analysis.status.new",
  in_review: "feedback.analysis.status.in_review",
  resolved: "feedback.analysis.status.resolved",
} as const satisfies Record<string, MessageKey>;
export function feedbackHref(
  process: string,
  element: string | null,
  id: string,
  org: string | null,
) {
  const q = new URLSearchParams({
    feedbackId: id,
    ...(org ? { organizationId: org } : {}),
    ...(element ? { elementId: element } : {}),
  });
  return `#modeling/${process}?${q}`;
}
export function ThreadPanel({
  api,
  id,
  onChanged,
  onClose,
  embedded = false,
}: {
  api: ApiClient;
  id: string;
  onChanged: () => void;
  onClose: () => void;
  embedded?: boolean;
}) {
  const canComment = useCan()("process.comment");
  const { t: translate, formatDate } = useI18n();
  const date = (value: string) =>
    formatDate(value, { dateStyle: "medium", timeStyle: "short" });
  const [cursor, setCursor] = useState<string>();
  const [previous, setPrevious] = useState<FeedbackMessage[]>([]);
  const [parent, setParent] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirm, setConfirm] = useState<string>();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/feedbacks/${id}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        feedbackDetailSchema,
        { signal },
      ),
    [api, id, cursor],
  );
  const { state, reload } = useResource(load, true, sameResource);
  useVisibleRefresh(reload);
  useEffect(() => {
    setPrevious([]);
    setCursor(undefined);
    setParent(undefined);
  }, [id, api]);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const d = state.data,
    t = d.thread;
  const messages = [...previous, ...d.messages].filter(
    (m, i, all) => all.findIndex((x) => x.id === m.id) === i,
  );
  const refresh = () => {
    setPrevious([]);
    setCursor(undefined);
    reload();
    onChanged();
  };
  async function action(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function treatment(
    patch: Partial<{
      status: typeof t.status;
      highlighted: boolean;
      archived: boolean;
    }>,
  ) {
    await action(() =>
      api.request(`/api/v1/feedbacks/${t.id}/treatment`, okSchema, {
        method: "PUT",
        body: {
          expectedVersion: t.version,
          status: t.status,
          highlighted: t.highlighted,
          archived: t.archived,
          ...patch,
        },
      }),
    );
  }
  const depth = (m: FeedbackMessage) => {
    let n = 0,
      p = m.parentId;
    const seen = new Set<string>();
    while (p && p !== t.id && !seen.has(p) && n < 3) {
      seen.add(p);
      n++;
      p = messages.find((x) => x.id === p)?.parentId ?? null;
    }
    return m.parentId ? n + 1 : 0;
  };
  return (
    <section
      className={`feedback-thread${embedded ? " feedback-thread-embedded" : ""}`}
      aria-label={translate("feedback.thread.label")}
    >
      <header className="panel-heading">
        <div>
          <small>
            {t.catalogName} · {t.processName}
          </small>
          <h2>{t.elementLabel ?? translate("feedback.schemaFeedback")}</h2>
        </div>
        <Button
          onClick={onClose}
          aria-label={translate("feedback.thread.close")}
        >
          <ArrowLeft size={16} />
        </Button>
      </header>
      <div className="feedback-thread-body">
        <div className="feedback-tags">
          <span className="badge">{translate(statusNames[t.status])}</span>
          {t.highlighted && (
            <span className="badge">{translate("feedback.featured")}</span>
          )}
          {t.archived && (
            <span className="badge">{translate("feedback.archived")}</span>
          )}
          <a
            href={feedbackHref(
              t.processId,
              t.elementId,
              t.id,
              api.organizationId,
            )}
          >
            <ExternalLink size={13} />
            {translate("feedback.thread.context")}
          </a>
        </div>
        {!d.targetAvailable && (
          <p className="notice">{translate("feedback.thread.targetGone")}</p>
        )}
        <div className="feedback-treatment">
          <Button
            disabled={busy || !canComment}
            aria-label={translate("feedback.thread.upvote")}
            aria-pressed={t.userVote === "up"}
            onClick={() =>
              void action(() =>
                api.request(`/api/v1/feedbacks/${t.id}/vote`, okSchema, {
                  method: "PUT",
                  body: { vote: t.userVote === "up" ? null : "up" },
                }),
              )
            }
          >
            <ArrowUp size={15} />
            {t.upvotes}
          </Button>
          <Button
            disabled={busy || !canComment}
            aria-label={translate("feedback.thread.downvote")}
            aria-pressed={t.userVote === "down"}
            onClick={() =>
              void action(() =>
                api.request(`/api/v1/feedbacks/${t.id}/vote`, okSchema, {
                  method: "PUT",
                  body: { vote: t.userVote === "down" ? null : "down" },
                }),
              )
            }
          >
            <ArrowDown size={15} />
            {t.downvotes}
          </Button>
          {d.canClassify && (
            <select
              aria-label={translate("feedback.thread.status")}
              value={t.status}
              disabled={busy}
              onChange={(e) =>
                void treatment({ status: e.target.value as typeof t.status })
              }
            >
              {Object.entries(statusNames).map(([v, n]) => (
                <option key={v} value={v}>
                  {translate(n)}
                </option>
              ))}
            </select>
          )}
          {d.canModerate && (
            <>
              <Button
                aria-label={translate("feedback.thread.feature")}
                aria-pressed={t.highlighted}
                disabled={busy}
                onClick={() => void treatment({ highlighted: !t.highlighted })}
              >
                <Star size={15} />
              </Button>
              <Button
                aria-label={
                  t.archived
                    ? translate("feedback.thread.unarchive")
                    : translate("feedback.thread.archive")
                }
                disabled={busy}
                onClick={() => void treatment({ archived: !t.archived })}
              >
                <Archive size={15} />
              </Button>
            </>
          )}
        </div>
        {error != null && <ErrorNotice error={error} />}
        <div className="feedback-messages">
          {messages.map((m) => (
            <article
              key={m.id}
              className="feedback-message"
              style={{ marginLeft: `${Math.min(depth(m), 3) * 10}px` }}
            >
              <p>{m.content}</p>
              <footer>
                <small>
                  {m.authorName} · {date(m.createdAt)}
                </small>
                <Button
                  aria-label={translate("feedback.thread.replyTo")}
                  title={translate("feedback.thread.reply")}
                  onClick={() => setParent(m.id)}
                >
                  <Reply size={14} />
                </Button>
                {m.canDelete &&
                  (confirm === m.id ? (
                    <>
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void action(async () => {
                            await api.request(
                              `/api/v1/feedbacks/${t.id}/messages/${m.id}`,
                              okSchema,
                              { method: "DELETE" },
                            );
                            if (m.id === t.id) onClose();
                            setConfirm(undefined);
                          })
                        }
                      >
                        {translate("feedback.thread.confirm")}
                      </Button>
                      <Button onClick={() => setConfirm(undefined)}>
                        {translate("common.cancel")}
                      </Button>
                    </>
                  ) : (
                    <Button
                      aria-label={translate("feedback.thread.deleteMessage")}
                      title={translate("catalog.settings.delete")}
                      onClick={() => setConfirm(m.id)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  ))}
              </footer>
            </article>
          ))}
        </div>
        {d.nextCursor && (
          <Button
            onClick={() => {
              setPrevious(messages);
              setCursor(d.nextCursor!);
            }}
          >
            {translate("feedback.thread.loadMore")}
          </Button>
        )}
        <p className="muted">
          {translate("feedback.replies", { count: t.replyCount })}
        </p>
        {parent && (
          <div className="feedback-reply-to">
            {translate("feedback.thread.replyingTo", {
              name:
                messages.find((m) => m.id === parent)?.authorName ??
                translate("feedback.thread.aMessage"),
            })}{" "}
            <Button onClick={() => setParent(undefined)}>
              {translate("common.cancel")}
            </Button>
          </div>
        )}
        {!canComment ? (
          <p className="muted" role="note">
            {translate("access.denied.comment")}
          </p>
        ) : (
          <Composer
            key={parent ?? t.id}
            placeholder={translate("feedback.thread.replyPlaceholder")}
            submit={async (messageId, content) => {
              await api.request(
                `/api/v1/feedbacks/${t.id}/replies`,
                idResponseSchema,
                {
                  method: "POST",
                  body: { id: messageId, parentId: parent ?? t.id, content },
                },
              );
              setParent(undefined);
              refresh();
            }}
          />
        )}
      </div>
    </section>
  );
}
