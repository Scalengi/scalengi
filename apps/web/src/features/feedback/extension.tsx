import { lazy, Suspense } from "react";
import { MessageCircle } from "lucide-react";
import type { WebExtension } from "../../extensions/contract.js";
import { Loading } from "../../shared/ui.js";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";

const Feedbacks = lazy(() =>
  import("./public.js").then((m) => ({ default: m.Feedbacks })),
);
const FeedbackReport = lazy(() =>
  import("./FeedbackReport.js").then((m) => ({ default: m.FeedbackReport })),
);
const RecentFeedbacks = lazy(() =>
  import("./public.js").then((m) => ({ default: m.RecentFeedbacks })),
);

export const feedbackExtension: WebExtension = {
  id: "feedback",
  navigation: [
    {
      page: "feedbacks",
      label: {
        fr: "Remontées terrain",
        en: "Field feedback",
        es: "Comentarios de campo",
        de: "Rückmeldungen",
      },
      icon: MessageCircle,
      order: 40,
      permission: "process.read",
    },
  ],
  pages: [
    {
      page: "feedbacks",
      permission: "process.read",
      render: ({ api, organizationId, hash }) => (
        <Suspense fallback={<Loading />}>
          <Feedbacks
            key={organizationId + hash.split("/")[1]}
            api={api}
            initialId={hash.split("/")[1]}
          />
        </Suspense>
      ),
    },
    {
      // Verbatim analysis of the feedbacks, opened from the feedback list or a process.
      page: "feedback-analysis",
      permission: "process.read",
      render: ({ api, organizationId }) => (
        <Suspense fallback={<Loading />}>
          <FeedbackReport key={organizationId} api={api} />
        </Suspense>
      ),
    },
  ],
  dashboard: [
    {
      id: "recent-feedbacks",
      permission: "process.read",
      render: ({ api }) => <RecentPanel api={api} />,
    },
  ],
};

/** Home panel; a component so that its texts follow the interface language. */
function RecentPanel({ api }: { api: ApiClient }) {
  const { t } = useI18n();
  return (
    <section className="dashboard-panel">
      <header>
        <h2>{t("feedback.recent.title")}</h2>
        <p>{t("feedback.recent.hint")}</p>
      </header>
      <Suspense fallback={<Loading />}>
        <RecentFeedbacks api={api} />
      </Suspense>
    </section>
  );
}
