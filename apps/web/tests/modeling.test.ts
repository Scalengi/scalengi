import { afterEach, expect, it, vi } from "vitest";
import {
  DiagramSession,
  createDocument,
  addNode,
  createTransaction,
  applyTransaction,
} from "@scalengi/modeling/core";
import { ApiClient } from "../src/shared/api.js";
import { openSession } from "../src/features/modeling/transport.js";
import { ModelingConnection } from "../src/features/modeling/collaboration.js";
import { registry } from "../src/features/modeling/registry.js";
import { bundledLibraries } from "@scalengi/modeling/libraries";
const api = new ApiClient(
  "csrf",
  "00000000-0000-4000-8000-000000000001",
  "user",
);
function fixture() {
  const document = createDocument("Test"),
    session = new DiagramSession({ revision: 0, document }, registry);
  const next = addNode(document, registry, "core:activity", { x: 10, y: 10 });
  const tx = createTransaction(document, next, {
    id: crypto.randomUUID(),
    baseRevision: 0,
  })!;
  return { document, session, tx };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function authority(
  document: ReturnType<typeof createDocument>,
  mode: "lost-ack" | "conflict" | "library-disabled",
) {
  const sessionId = crypto.randomUUID();
  let server = { revision: 0, document },
    posts = 0,
    denied = false;
  const commits: {
    revision: number;
    transaction: ReturnType<typeof createTransaction>;
  }[] = [];
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const state = {
    sessionId,
    editable: true,
    participants: [],
    locks: [],
    blocked: [],
  };
  const frame = () =>
    controller?.enqueue(
      new TextEncoder().encode(
        `event: frame\ndata: ${JSON.stringify({ ...state, commits, revision: server.revision })}\n\n`,
      ),
    );
  const fetchMock = vi.fn(async (path: string, options: RequestInit) => {
    if (denied)
      return new Response(JSON.stringify({ error: "FORBIDDEN" }), {
        status: 403,
      });
    if (options.method === "DELETE")
      return new Response(JSON.stringify({ ok: true }));
    if (path.endsWith("/resume"))
      return new Response(
        JSON.stringify({
          snapshot: {
            ...server,
            editable: true,
            packageVersion: "0.1.0-alpha.2",
            libraries: bundledLibraries.map(({ id, version }) => ({
              id,
              version,
            })),
          },
          resolutions: JSON.parse(options.body as string).ids.map(
            (id: string) => ({
              id,
              status: commits.some((c) => c.transaction?.id === id)
                ? "accepted"
                : "unseen",
            }),
          ),
        }),
      );
    if (path.endsWith("/live/sessions"))
      return new Response(JSON.stringify({ sessionId, editable: true }));
    if (path.includes("/live/") && options.method === "POST")
      return new Response(JSON.stringify(state));
    if (path.includes("/live/"))
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            options.signal?.addEventListener(
              "abort",
              () => {
                if (controller === c) {
                  controller = undefined;
                  c.error(new DOMException("Interrupted", "AbortError"));
                }
              },
              { once: true },
            );
            frame();
          },
          cancel() {
            controller = undefined;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    if (path.endsWith("/transactions")) {
      posts++;
      const raw = JSON.parse(options.body as string).transaction;
      if (mode === "library-disabled")
        return new Response(
          JSON.stringify({ error: "MODELING_LIBRARY_DISABLED" }),
          { status: 403 },
        );
      if (mode === "conflict")
        return new Response(JSON.stringify({ error: "MODELING_CONFLICT" }), {
          status: 409,
        });
      server = applyTransaction(server, raw, registry);
      commits.push({ revision: server.revision, transaction: raw });
      throw new TypeError("ACK lost");
    }
    const after = Number(
      new URL(path, "http://test").searchParams.get("after"),
    );
    return new Response(
      JSON.stringify({
        revision: server.revision,
        commits: commits.filter((c) => c.revision > after),
      }),
    );
  });
  return {
    fetchMock,
    get posts() {
      return posts;
    },
    heartbeat() {
      controller?.enqueue(new TextEncoder().encode(": keepalive\n\n"));
    },
    stale() {
      controller?.enqueue(
        new TextEncoder().encode(
          `event: frame\ndata: ${JSON.stringify({ ...state, commits: [], revision: 0 })}\n\n`,
        ),
      );
    },
    deny() {
      denied = true;
      controller?.enqueue(
        new TextEncoder().encode(
          'event: failure\ndata: {"code":"FORBIDDEN","status":403}\n\n',
        ),
      );
    },
  };
}
it("recovers a lost acknowledgement through the journal without duplicating an accepted multicount edit", async () => {
  vi.useFakeTimers();
  const { document, session, tx } = fixture();
  const server = authority(document, "lost-ack");
  vi.stubGlobal("fetch", server.fetchMock);
  const denied = vi.fn(),
    connection = new ModelingConnection(api, session, () => {}, denied),
    close = connection.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.getSnapshot().connected).toBe(true);
    session.submit(tx);
    await vi.advanceTimersByTimeAsync(0);
    expect(server.posts).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(server.posts).toBe(1);
    expect(session.getSnapshot().revision).toBe(1);
    expect(session.getSnapshot().pending).toHaveLength(0);
    expect(denied).not.toHaveBeenCalled();
    server.stale();
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.getSnapshot().connected).toBe(true);
  } finally {
    close();
  }
});
it("retains conflicts and closes the live transport on access revocation", async () => {
  vi.useFakeTimers();
  const { document, session, tx } = fixture();
  const server = authority(document, "conflict");
  vi.stubGlobal("fetch", server.fetchMock);
  const denied = vi.fn(),
    connection = new ModelingConnection(api, session, () => {}, denied),
    close = connection.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    session.submit(tx);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().conflicts[0]?.transaction.id).toBe(tx.id);
    server.deny();
    await vi.advanceTimersByTimeAsync(0);
    expect(denied).toHaveBeenCalledOnce();
    expect(connection.getSnapshot().connected).toBe(false);
    const count = server.fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(6000);
    expect(server.fetchMock.mock.calls.length).toBe(count);
  } finally {
    close();
  }
});
it("authorizes the server snapshot before reading any browser checkpoint", async () => {
  const getItem = vi.fn();
  vi.stubGlobal("sessionStorage", { getItem });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "FORBIDDEN" }), { status: 403 }),
    ),
  );
  await expect(
    openSession(api, crypto.randomUUID(), new AbortController().signal),
  ).rejects.toThrow();
  expect(getItem).not.toHaveBeenCalled();
});

it("does not reconnect an aborted lifecycle when React mounts the editor twice in development", async () => {
  vi.useFakeTimers();
  const { document, session } = fixture(),
    server = authority(document, "lost-ack");
  let first = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit) => {
      if (first && path.endsWith("/resume")) {
        first = false;
        await new Promise<void>((_resolve, reject) => {
          options.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Interrupted", "AbortError")),
            { once: true },
          );
        });
      }
      return server.fetchMock(path, options);
    }),
  );
  const errors = vi.fn(),
    connection = new ModelingConnection(api, session, errors, () => {});
  connection.start()();
  const close = connection.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.getSnapshot().connected).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(
      server.fetchMock.mock.calls.filter(([path]) =>
        path.endsWith("/live/sessions"),
      ),
    ).toHaveLength(1);
    expect(errors.mock.calls.every(([error]) => error === null)).toBe(true);
  } finally {
    close();
  }
});

it("keeps an idle collaboration stream alive on SSE comments and reconnects when transport heartbeats stop", async () => {
  vi.useFakeTimers();
  const { document, session } = fixture(),
    server = authority(document, "lost-ack");
  vi.stubGlobal("fetch", server.fetchMock);
  const connection = new ModelingConnection(
      api,
      session,
      () => {},
      () => {},
    ),
    close = connection.start();
  const streams = () =>
    server.fetchMock.mock.calls.filter(
      ([path, options]) =>
        path.includes("/live/") &&
        !path.endsWith("/sessions") &&
        options.method !== "POST" &&
        options.method !== "DELETE",
    ).length;
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.getSnapshot().connected).toBe(true);
    for (let index = 0; index < 6; index++) {
      await vi.advanceTimersByTimeAsync(2000);
      server.heartbeat();
      await vi.advanceTimersByTimeAsync(0);
      expect(connection.getSnapshot().connected).toBe(true);
    }
    expect(streams()).toBe(1);
    await vi.advanceTimersByTimeAsync(6001);
    expect(connection.getSnapshot().connected).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams()).toBe(2);
    expect(connection.getSnapshot().connected).toBe(true);
  } finally {
    close();
  }
});

it("retains a rejected creation as a conflict without disconnecting valid collaboration when a library is disabled", async () => {
  vi.useFakeTimers();
  const { document, session, tx } = fixture(),
    server = authority(document, "library-disabled");
  vi.stubGlobal("fetch", server.fetchMock);
  const denied = vi.fn(),
    connection = new ModelingConnection(api, session, () => {}, denied),
    close = connection.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    session.submit(tx);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().pending).toHaveLength(0);
    expect(session.getSnapshot().conflicts[0]?.transaction.id).toBe(tx.id);
    expect(connection.getSnapshot().connected).toBe(true);
    expect(denied).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

it("releases selected leases in visualization, shares no presence there, and does not reacquire locks after reconnection until editing resumes", async () => {
  vi.useFakeTimers();
  const { document, tx } = fixture();
  const session = new DiagramSession(
    {
      revision: 0,
      document: applyTransaction({ revision: 0, document }, tx, registry)
        .document,
    },
    registry,
  );
  const server = authority(session.getSnapshot().document, "lost-ack");
  vi.stubGlobal("fetch", server.fetchMock);
  const connection = new ModelingConnection(
      api,
      session,
      () => {},
      () => {},
    ),
    close = connection.start();
  const selectedId = session.getSnapshot().document.nodes[0]!.id;
  const updates = () =>
    server.fetchMock.mock.calls
      .filter(
        ([path, options]) =>
          path.includes("/live/") && options.method === "POST",
      )
      .map(([, options]) => JSON.parse(options.body as string));
  try {
    await vi.advanceTimersByTimeAsync(0);
    connection.publishPresence({ selectedElementIds: [selectedId] });
    await vi.advanceTimersByTimeAsync(100);
    expect(updates().at(-1).lockIds).toEqual([selectedId]);
    connection.setEditing(false);
    await vi.advanceTimersByTimeAsync(100);
    // Reading shares nothing: no selection, no cursor, not editing.
    expect(updates().at(-1).presence).toEqual({
      selectedElementIds: [],
      editing: false,
    });
    expect(updates().at(-1).lockIds).toEqual([]);
    const sent = updates().length;
    connection.publishPresence({
      selectedElementIds: [selectedId],
      cursor: { x: 1, y: 2 },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(updates()).toHaveLength(sent);
    expect(updates().at(-1).lockIds).toEqual([]);
    close();
    connection.start();
    await vi.advanceTimersByTimeAsync(2200);
    expect(updates().at(-1).lockIds).toEqual([]);
    connection.setEditing(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(updates().at(-1).lockIds).toEqual([selectedId]);
    expect(updates().at(-1).presence).toMatchObject({
      editing: true,
      cursor: { x: 1, y: 2 },
    });
  } finally {
    connection.stop();
  }
});
