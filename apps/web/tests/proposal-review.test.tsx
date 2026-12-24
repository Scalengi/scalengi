// A validator decides on the proposal they read, not on the one that replaced it.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProcessDraft } from "@scalengi/contracts";
import { ProposalReview } from "../src/features/modeling/ProposalReview.js";
import { ApiClient } from "../src/shared/api.js";
import { activeCatalog, translate } from "../src/shared/i18n/catalog.js";

const read = "11111111-1111-4111-8111-111111111111";
const revised = "22222222-2222-4222-8222-222222222222";
const draft = {
  proposal: {
    id: revised,
    number: 3,
    stateVersion: 1,
    createdAt: "2026-12-24T02:49:00.000Z",
  },
  progress: { stage: 0, decidingStage: 0, steps: [], canDecide: true },
} as unknown as ProcessDraft;

const review = (shown?: { id: string | undefined; onRefresh: () => void }) =>
  renderToStaticMarkup(
    <ProposalReview
      api={new ApiClient("csrf", null, "user")}
      id="33333333-3333-4333-8333-333333333333"
      draft={draft}
      onDecided={() => {}}
      onStale={() => {}}
      {...(shown ? { shown } : {})}
    />,
  );
/** The button that approves: the last one of the review. */
const approve = (html: string) => html.match(/<button[^>]*>/g)!.at(-1)!;
const notice = translate(activeCatalog(), "modeling.compare.proposalStale");
const onRefresh = () => {};

describe("decision on a proposal", () => {
  it("is open on the proposal shown", () => {
    const html = review({ id: revised, onRefresh });
    expect(html).not.toContain(notice);
    expect(approve(html)).not.toContain("disabled");
  });

  it("waits when a writer replaced the proposal shown", () => {
    const html = review({ id: read, onRefresh });
    expect(html).toContain(notice);
    expect(approve(html)).toContain("disabled");
  });

  it("waits while the comparison loads", () => {
    expect(approve(review({ id: undefined, onRefresh }))).toContain("disabled");
  });

  it("does not depend on a comparison that is not open", () => {
    expect(approve(review())).not.toContain("disabled");
  });
});
