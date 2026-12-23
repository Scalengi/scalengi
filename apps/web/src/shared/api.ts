import { activeCatalog, type Messages } from "./i18n/catalog.js";
import { localize, type LocalizedText } from "./i18n/localized.js";
export interface Schema<T> {
  parse(input: unknown): T;
}
export class ApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
  }
}
/**
 * Lets an extension explain its own error codes. A code already known keeps its
 * message: an extension can add wording, never rewrite the Core's.
 */
export function registerMessages(
  extra: Readonly<Record<string, LocalizedText>>,
) {
  for (const [code, message] of Object.entries(extra))
    if (!isCoreCode(code) && !(code in extensionMessages))
      extensionMessages[code] = message;
}
const extensionMessages: Record<string, LocalizedText> = {};
type CoreCode = keyof Messages["errors"]["codes"];
function isCoreCode(code: string): code is CoreCode {
  return Object.hasOwn(activeCatalog().messages.errors.codes, code);
}
/** Wording in the language of the closest i18n provider (ADR 0033). */
export function errorMessage(error: unknown) {
  const errors = activeCatalog().messages.errors;
  if (!(error instanceof ApiError)) return errors.unavailable;
  return isCoreCode(error.code)
    ? errors.codes[error.code]
    : extensionMessages[error.code] !== undefined
      ? localize(extensionMessages[error.code]!, activeCatalog().locale)
      : errors.generic;
}
/** A view as a role or a function, and what to do once the server refuses it. */
export type Viewing = {
  readonly header: string;
  readonly onLost: (error: ApiError) => void;
};
export class ApiClient {
  constructor(
    public readonly csrf = "",
    public readonly organizationId: string | null = null,
    public readonly userId = "",
    private readonly onUnauthorized?: () => void,
    /** The page shows the published version: writers read it too (ADR 0043). */
    public readonly publishedReading = false,
    /** An administrator looks as a role or a function: every request says so (ADR 0054). */
    public readonly viewing?: Viewing,
    /** The translated language names and texts are read in (ADR 0057); none for the reference. */
    public readonly contentLanguage: string | null = null,
  ) {}
  /** The same client for a page that shows the published version. */
  readingPublished() {
    return new ApiClient(
      this.csrf,
      this.organizationId,
      this.userId,
      this.onUnauthorized,
      true,
      this.viewing,
      this.contentLanguage,
    );
  }
  /** The same client reading the draft (writers only; the server checks). */
  readingDraft() {
    return this.publishedReading
      ? new ApiClient(
          this.csrf,
          this.organizationId,
          this.userId,
          this.onUnauthorized,
          false,
          this.viewing,
          this.contentLanguage,
        )
      : this;
  }
  private get readingHeader(): Record<string, string> {
    return {
      ...(this.publishedReading ? { "x-scalengi-reading": "published" } : {}),
      ...(this.viewing ? { "x-scalengi-view-as": this.viewing.header } : {}),
      ...(this.contentLanguage
        ? { "x-scalengi-content-language": this.contentLanguage }
        : {}),
    };
  }
  async stream(path: string, signal: AbortSignal) {
    const response = await fetch(path, {
      credentials: "same-origin",
      signal,
      headers: {
        accept: "text/event-stream",
        ...this.readingHeader,
        ...(this.organizationId
          ? { "x-organization-id": this.organizationId }
          : {}),
      },
    });
    if (!response.ok) {
      if (response.status === 401) this.onUnauthorized?.();
      const value: unknown = await response.json();
      throw new ApiError(
        typeof value === "object" &&
          value !== null &&
          "error" in value &&
          typeof value.error === "string"
          ? value.error
          : "REQUEST_FAILED",
        response.status,
      );
    }
    if (
      !response.body ||
      !response.headers.get("content-type")?.startsWith("text/event-stream")
    )
      throw new Error("Invalid live stream");
    return response.body.getReader();
  }
  async request<T>(
    path: string,
    schema: Schema<T>,
    options: {
      method?: string;
      body?: unknown;
      signal?: AbortSignal;
      keepalive?: boolean;
      timeoutMs?: number;
    } = {},
  ) {
    const response = await fetch(path, {
      method: options.method ?? "GET",
      credentials: "same-origin",
      ...(options.keepalive ? { keepalive: true } : {}),
      signal: options.signal
        ? AbortSignal.any([
            options.signal,
            AbortSignal.timeout(options.timeoutMs ?? 10000),
          ])
        : AbortSignal.timeout(options.timeoutMs ?? 10000),
      headers: {
        ...(options.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...(this.csrf ? { "x-csrf-token": this.csrf } : {}),
        ...this.readingHeader,
        ...(this.organizationId
          ? { "x-organization-id": this.organizationId }
          : {}),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
    const value: unknown =
      response.status === 204 ? null : await response.json();
    if (!response.ok) {
      if (response.status === 401) this.onUnauthorized?.();
      const code =
        typeof value === "object" &&
        value !== null &&
        "error" in value &&
        typeof value.error === "string"
          ? value.error
          : "REQUEST_FAILED";
      if (code === "MODULE_DISABLED") this.onUnauthorized?.();
      if (code === "VIEW_AS_INVALID" || code === "VIEW_AS_FORBIDDEN")
        this.viewing?.onLost(new ApiError(code, response.status));
      throw new ApiError(code, response.status);
    }
    return schema.parse(value);
  }
}
