import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Check, CheckCheck, ExternalLink } from "lucide-react";
import {
  notificationListSchema,
  releaseNotificationDataSchema,
  reviewNotificationDataSchema,
  type Notification,
  type NotificationList,
} from "@scalengi/contracts";
import type { ApiClient } from "../api.js";
import { AnchoredPopover } from "../AnchoredPopover.js";
import { Button } from "../ui.js";
import { useI18n } from "../i18n/public.js";
import "./style.css";

const path = "/api/v1/notifications";
/** Few notifications are expected: a quiet refresh is enough, no live stream. */
const refreshEvery = 2 * 60 * 1000;

/**
 * Notification center: a bell with the unread count in the navigation and a
 * panel listing the notifications of the open organization. The server decides who
 * receives what (by permission); a failed refresh keeps the bell as it was.
 */
export function NotificationBell({ api }: { api: ApiClient }) {
  const { t } = useI18n();
  const [list, setList] = useState<NotificationList | null>(null);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  // Clicking the bell while the panel is open dismisses it first (light dismiss):
  // that click must not open it again.
  const closedAt = useRef(0);
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setList(
          await api.request(path, notificationListSchema, {
            ...(signal ? { signal } : {}),
          }),
        );
      } catch {
        // The bell is secondary: an unavailable list never interrupts the page.
      }
    },
    [api],
  );
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = setInterval(() => void refresh(), refreshEvery);
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);
  const unread = list?.unread ?? 0;
  const label =
    unread > 0
      ? `${t("notifications.title")}, ${t("notifications.unreadCount", { count: unread })}`
      : t("notifications.title");
  async function mark(target: string) {
    try {
      setList(
        await api.request(target, notificationListSchema, { method: "POST" }),
      );
    } catch {
      void refresh();
    }
  }
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className="notification-bell"
        data-menu-item=""
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          if (Date.now() - closedAt.current > 300) setOpen((value) => !value);
        }}
      >
        <span className="notification-bell-icon">
          <Bell aria-hidden="true" />
          {unread > 0 && (
            <span className="notification-badge" aria-hidden="true">
              {unread}
            </span>
          )}
        </span>
        <span className="notification-bell-label">
          {t("notifications.title")}
        </span>
      </button>
      {open && (
        <AnchoredPopover
          anchor={anchor}
          title={t("notifications.title")}
          side="right-start"
          width={360}
          className="notification-panel"
          onClose={() => {
            closedAt.current = Date.now();
            setOpen(false);
          }}
        >
          {unread > 0 && (
            <div className="notification-panel-actions">
              <Button onClick={() => void mark(`${path}/read`)}>
                <CheckCheck size={16} aria-hidden="true" />
                {t("notifications.markAllRead")}
              </Button>
            </div>
          )}
          {list && list.notifications.length > 0 ? (
            <ul className="notification-list">
              {list.notifications.map((item) => (
                <NotificationItem
                  key={item.id}
                  item={item}
                  onRead={() => void mark(`${path}/${item.id}/read`)}
                />
              ))}
            </ul>
          ) : (
            <p className="notification-empty muted">
              {t("notifications.empty")}
            </p>
          )}
        </AnchoredPopover>
      )}
    </>
  );
}

function NotificationItem({
  item,
  onRead,
}: {
  item: Notification;
  onRead: () => void;
}) {
  const { t, formatDate } = useI18n();
  const release =
    item.kind === "release.available"
      ? releaseNotificationDataSchema.safeParse(item.data)
      : null;
  const review = item.kind.startsWith("review.")
    ? reviewNotificationDataSchema.safeParse(item.data)
    : null;
  const links: { href: string; label: string }[] = [];
  // Review notifications open the diagram in the app.
  let inApp: { href: string; label: string } | null = null;
  let title = item.title;
  let body: string | null = null;
  if (review?.success) {
    const d = review.data;
    const values = {
      number: d.number,
      name: d.name,
      actor: d.actorName ?? "",
      step: d.step ?? "",
      stage: d.stage ?? 1,
    };
    if (item.kind === "review.requested") {
      title = t("notifications.review.requestedTitle", values);
      body = t("notifications.review.requestedBody", values);
    } else if (item.kind === "review.rejected") {
      title = t("notifications.review.rejectedTitle", values);
      body = d.reason
        ? t("notifications.review.rejectedBody", {
            ...values,
            reason: d.reason,
          })
        : null;
    } else {
      title = t("notifications.review.publishedTitle", values);
      body = t("notifications.review.publishedBody", values);
    }
    inApp = {
      href: `#modeling/${d.processId}`,
      label: t("notifications.review.open"),
    };
  } else if (release?.success) {
    title = t("notifications.release.title", {
      version: release.data.version,
    });
    body = t("notifications.release.body");
    links.push({
      href: release.data.releaseUrl,
      label: t("notifications.release.notes"),
    });
    if (release.data.guideUrl)
      links.push({
        href: release.data.guideUrl,
        label: t("notifications.release.guide"),
      });
  } else if (item.link) {
    links.push({ href: item.link, label: item.title });
  }
  return (
    <li className="notification-item" data-read={item.read ? "" : undefined}>
      <div className="notification-item-head">
        {!item.read && (
          <span
            className="notification-dot"
            title={t("notifications.unread")}
            aria-label={t("notifications.unread")}
            role="img"
          />
        )}
        <strong>{title}</strong>
        <time dateTime={item.createdAt}>
          {formatDate(item.createdAt, { dateStyle: "medium" })}
        </time>
      </div>
      {body && <p>{body}</p>}
      {(links.length > 0 || inApp || !item.read) && (
        <div className="notification-item-actions">
          {inApp && (
            <a
              href={inApp.href}
              onClick={() => {
                if (!item.read) onRead();
              }}
            >
              {inApp.label}
            </a>
          )}
          {links.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {link.label}
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          ))}
          {!item.read && (
            <Button className="notification-mark" onClick={onRead}>
              <Check size={14} aria-hidden="true" />
              {t("notifications.markRead")}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
