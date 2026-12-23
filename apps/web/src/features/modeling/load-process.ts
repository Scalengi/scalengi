import { processContextSchema } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { openSession } from "./transport.js";
import { prefetch, takePrefetched } from "./transition.js";

/** Everything the editor needs to open a diagram; read-only requests only. */
export async function loadProcess(
  api: ApiClient,
  id: string,
  signal?: AbortSignal,
) {
  const [opened, context] = await Promise.all([
    openSession(api, id, signal ?? new AbortController().signal),
    api.request(
      `/api/v1/processes/${id}/context`,
      processContextSchema,
      signal ? { signal } : {},
    ),
  ]);
  return { ...opened, context };
}
export type LoadedProcess = Awaited<ReturnType<typeof loadProcess>>;
const key = (api: ApiClient, id: string) =>
  `${api.organizationId}:${api.userId}:${id}:${api.publishedReading}:${api.viewing?.header ?? ""}`;
/** Starts loading a linked diagram before navigating to it. */
export const prefetchProcess = (api: ApiClient, id: string) =>
  prefetch(key(api, id), () => loadProcess(api, id));
export const takePrefetchedProcess = (api: ApiClient, id: string) =>
  takePrefetched<LoadedProcess>(key(api, id));
