/** How often an open public share checks that its link still works. */
export const shareCheckInterval = 60_000;

type Page = Pick<
  Document,
  "visibilityState" | "addEventListener" | "removeEventListener"
>;

/**
 * A public share shows one published version, which never changes: the page
 * only checks that the link was not revoked and has not expired. It checks while
 * it is visible, and once more when it comes back into view; a hidden tab asks
 * nothing. Returns the function that stops the checks.
 */
export function watchShare(
  page: Page,
  check: () => void,
  every = shareCheckInterval,
): () => void {
  const visible = () => page.visibilityState === "visible";
  const timer = setInterval(() => {
    if (visible()) check();
  }, every);
  const onVisibility = () => {
    if (visible()) check();
  };
  page.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(timer);
    page.removeEventListener("visibilitychange", onVisibility);
  };
}

type ShareView = {
  readonly name: string;
  readonly description: string;
  readonly versionNumber: number;
  readonly expiresAt: string;
  readonly document: unknown;
};

/** The same share read again: the page keeps what it shows and does not redraw. */
export const sameShare = (previous: ShareView, next: ShareView) =>
  previous.document === next.document &&
  previous.versionNumber === next.versionNumber &&
  previous.name === next.name &&
  previous.description === next.description &&
  previous.expiresAt === next.expiresAt;
