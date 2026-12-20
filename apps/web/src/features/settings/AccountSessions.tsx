import { useCallback, useState } from "react";
import { LogOut, Monitor, Smartphone } from "lucide-react";
import {
  accountSessionsSchema,
  sessionsClosedSchema,
  type AccountSession,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import {
  Button,
  ErrorNotice,
  InlineConfirm,
  Loading,
} from "../../shared/ui.js";
import { SettingsCard } from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";

/** The browser and system a user agent names, when it names a known one. */
export function describeBrowser(agent: string | null): {
  browser: string | null;
  system: string | null;
  mobile: boolean;
} {
  const text = agent ?? "";
  const browser =
    [
      [/Edg\//, "Edge"],
      [/OPR\//, "Opera"],
      [/Firefox\//, "Firefox"],
      [/Chrome\//, "Chrome"],
      [/Safari\//, "Safari"],
    ].find(([pattern]) => (pattern as RegExp).test(text))?.[1] ?? null;
  const system =
    [
      [/iPhone|iPad/, "iOS"],
      [/Android/, "Android"],
      [/Windows/, "Windows"],
      [/Mac OS X|Macintosh/, "macOS"],
      [/CrOS/, "ChromeOS"],
      [/Linux/, "Linux"],
    ].find(([pattern]) => (pattern as RegExp).test(text))?.[1] ?? null;
  return {
    browser: browser as string | null,
    system: system as string | null,
    mobile: /Mobi|iPhone|Android/.test(text),
  };
}

/**
 * Where the account is signed in (backlog #68). Another session closes here; this one
 * signs out with the usual sign-out. Closing is an action with its own button.
 */
export function AccountSessions({ api }: { api: ApiClient }) {
  const { t, formatDate } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/auth/sessions", accountSessionsSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load, true);
  const [asked, setAsked] = useState<"others" | string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mutation = useMutation(() => {
    setAsked(null);
    reload();
  });
  const close = (target: "others" | AccountSession) =>
    void mutation.run(async () => {
      const result =
        target === "others"
          ? await api.request(
              "/api/auth/sessions/close-others",
              sessionsClosedSchema,
              { method: "POST", body: {} },
            )
          : await api.request(
              `/api/auth/sessions/${encodeURIComponent(target.id)}`,
              sessionsClosedSchema,
              { method: "DELETE" },
            );
      setNotice(t("account.sessions.closed", { count: result.closed }));
      return result;
    });
  const name = (session: AccountSession) => {
    const { browser, system } = describeBrowser(session.userAgent);
    if (browser && system)
      return t("account.sessions.browserOn", { browser, system });
    return browser ?? system ?? t("account.sessions.unknownBrowser");
  };
  const when = (value: string | null) =>
    value ? formatDate(value, { dateStyle: "medium", timeStyle: "short" }) : "";
  return (
    <SettingsCard
      id="account-sessions"
      title={t("account.sessions.title")}
      description={t("account.sessions.hint")}
    >
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        <>
          <ul
            className="account-sessions"
            aria-label={t("account.sessions.title")}
          >
            {state.data.sessions.map((session) => {
              const Icon = describeBrowser(session.userAgent).mobile
                ? Smartphone
                : Monitor;
              return (
                <li
                  key={session.id}
                  aria-current={session.current || undefined}
                >
                  <Icon size={18} aria-hidden />
                  <span className="account-session-text">
                    <strong>
                      {name(session)}
                      {session.current && (
                        <span className="badge">
                          {t("account.sessions.current")}
                        </span>
                      )}
                    </strong>
                    <small>
                      {[
                        session.clientAddress,
                        session.lastSeenAt &&
                          t("account.sessions.lastSeen", {
                            date: when(session.lastSeenAt),
                          }),
                        session.signedInAt &&
                          t("account.sessions.signedIn", {
                            date: when(session.signedInAt),
                          }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                  {!session.current &&
                    (asked === session.id ? (
                      <InlineConfirm
                        title={t("account.sessions.closeOneTitle")}
                        description={t("account.sessions.closeOneHint", {
                          name: name(session),
                        })}
                        confirmLabel={t("account.sessions.close")}
                        busy={mutation.busy}
                        error={mutation.error}
                        onCancel={() => setAsked(null)}
                        onConfirm={() => close(session)}
                      />
                    ) : (
                      <Button
                        className="ghost"
                        disabled={mutation.busy}
                        onClick={() => {
                          setNotice(null);
                          setAsked(session.id);
                        }}
                        aria-label={t("account.sessions.closeNamed", {
                          name: name(session),
                        })}
                      >
                        <LogOut size={14} />
                        {t("account.sessions.close")}
                      </Button>
                    ))}
                </li>
              );
            })}
          </ul>
          {notice && (
            <p className="muted" role="status">
              {notice}
            </p>
          )}
          {asked === "others" ? (
            <InlineConfirm
              title={t("account.sessions.closeOthersTitle")}
              description={t("account.sessions.closeOthersHint")}
              confirmLabel={t("account.sessions.closeOthers")}
              busy={mutation.busy}
              error={mutation.error}
              onCancel={() => setAsked(null)}
              onConfirm={() => close("others")}
            />
          ) : (
            <div className="save-bar">
              <Button
                disabled={mutation.busy}
                onClick={() => {
                  setNotice(null);
                  setAsked("others");
                }}
              >
                <LogOut size={14} />
                {t("account.sessions.closeOthers")}
              </Button>
            </div>
          )}
        </>
      )}
    </SettingsCard>
  );
}

/**
 * An instance administrator signs another account out everywhere, for example after a
 * lost laptop. Their own sessions are closed from Mon compte.
 */
export function MemberSessions({
  api,
  member,
}: {
  api: ApiClient;
  member: { id: string; name: string };
}) {
  const { t } = useI18n();
  const [asked, setAsked] = useState(false);
  const [closed, setClosed] = useState<number | null>(null);
  const mutation = useMutation(() => setAsked(false));
  return (
    <section className="edit-panel-section">
      <h3>{t("settings.members.sessions")}</h3>
      {closed !== null && (
        <p role="status" className="muted">
          {t("account.sessions.closed", { count: closed })}
        </p>
      )}
      {asked ? (
        <InlineConfirm
          title={t("settings.members.closeSessionsTitle", {
            name: member.name,
          })}
          description={t("settings.members.closeSessionsHint")}
          confirmLabel={t("settings.members.closeSessions")}
          busy={mutation.busy}
          error={mutation.error}
          onCancel={() => setAsked(false)}
          onConfirm={() =>
            void mutation.run(async () => {
              const result = await api.request(
                `/api/admin/users/${encodeURIComponent(member.id)}/sessions/close`,
                sessionsClosedSchema,
                { method: "POST", body: {} },
              );
              setClosed(result.closed);
              return result;
            })
          }
        />
      ) : (
        <Button
          onClick={() => {
            setClosed(null);
            setAsked(true);
          }}
        >
          <LogOut size={15} /> {t("settings.members.closeSessions")}
        </Button>
      )}
    </section>
  );
}
