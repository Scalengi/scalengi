import type {
  DiagramInteraction,
  DiagramSession,
} from "@scalengi/modeling/core";
import {
  parseTransaction,
  transactionElementIds,
} from "@scalengi/modeling/core";
import type { LocalPresence } from "@scalengi/modeling/react";
import type {
  CollaborationFrame,
  CollaborationState,
  CollaborationUpdate,
} from "@scalengi/contracts";
import {
  collaborationFrameSchema,
  collaborationJoinSchema,
  collaborationStateSchema,
  modelingCommitSchema,
  modelingJournalSchema,
  modelingResumeSchema,
  okSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { ApiError, errorMessage } from "../../shared/api.js";
import { activeCatalog, translate } from "../../shared/i18n/catalog.js";
import { snapshotParser } from "./transport.js";
export type LiveState = CollaborationState & { connected: boolean };
const empty: LiveState = {
  sessionId: "00000000-0000-4000-8000-000000000000",
  editable: false,
  connected: false,
  participants: [],
  locks: [],
  blocked: [],
};
/** One editor instance, one authenticated server session; no transport state is shared across accounts. */
export class ModelingConnection {
  private state: LiveState = empty;
  private listeners = new Set<() => void>();
  private stopped = true;
  private generation = 0;
  private sessionId: string | undefined;
  private sequence = 0;
  private presence: LocalPresence = { selectedElementIds: [] };
  private interaction: DiagramInteraction | undefined;
  private dirty = false;
  private editing = true;
  private sending: Promise<CollaborationState> | undefined;
  private pumping = false;
  private fences = new Map<string, Map<string, string>>();
  // Edits begun after our explicit release must not reuse its retired token.
  // Existing intents keep their original fences and still fail on lease loss.
  private retiredFences = new Map<string, string>();
  private controller = new AbortController();
  private streamController: AbortController | undefined;
  private heartbeat: ReturnType<typeof setTimeout> | undefined;
  private pumpRetry: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private messageTimer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: (() => void) | undefined;
  private path: string;
  constructor(
    private api: ApiClient,
    private session: DiagramSession,
    private onError: (error: unknown) => void,
    private onDenied: () => void,
  ) {
    this.path = `/api/v1/processes/${session.getSnapshot().document.id}/document`;
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(value: Partial<LiveState>) {
    this.state = { ...this.state, ...value };
    for (const listener of this.listeners) listener();
  }
  private accept(value: CollaborationState) {
    if (this.stopped) return;
    if (!value.editable) this.interaction = undefined;
    this.publish(value);
  }
  private handleMessageError(error: unknown) {
    if (
      error instanceof ApiError &&
      ((error.status === 409 && error.code === "MODELING_LOCKED") ||
        error.status === 400)
    ) {
      this.interaction = undefined;
      this.onError(error);
      return;
    }
    if (!this.fatal(error)) {
      this.publish({ connected: false });
      this.streamController?.abort();
    }
  }
  private fatal(error: unknown) {
    this.onError(error);
    if (error instanceof ApiError && error.code === "MODELING_LIBRARY_DISABLED")
      return false;
    if (error instanceof ApiError && error.code === "MODELING_READ_ONLY") {
      this.interaction = undefined;
      this.publish({ editable: false });
      return false;
    }
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      this.onDenied();
      this.stop();
      return true;
    }
    return false;
  }
  start = () => {
    this.generation++;
    this.stopped = false;
    this.controller = new AbortController();
    this.unsubscribe = this.session.subscribe(() => {
      const pending = this.session.getSnapshot().pending;
      for (const tx of pending)
        if (!this.fences.has(tx.id))
          this.fences.set(
            tx.id,
            new Map(
              this.state.locks
                .filter(
                  (l) =>
                    l.token && this.retiredFences.get(l.elementId) !== l.token,
                )
                .map((l) => [l.elementId, l.token!]),
            ),
          );
      const retained = new Set(pending.map((tx) => tx.id));
      for (const key of this.fences.keys())
        if (!retained.has(key)) this.fences.delete(key);
      void this.pump();
    });
    if (this.api.viewing) void this.follow();
    else void this.connect();
    return this.stop;
  };
  stop = () => {
    if (this.stopped) return;
    this.stopped = true;
    this.generation++;
    this.controller.abort();
    this.streamController?.abort();
    clearTimeout(this.heartbeat);
    clearTimeout(this.retry);
    clearTimeout(this.pumpRetry);
    clearTimeout(this.messageTimer);
    this.unsubscribe?.();
    this.publish({ connected: false, participants: [], locks: [] });
    const id = this.sessionId;
    this.sessionId = undefined;
    if (id)
      void this.api
        .request(`${this.path}/live/${id}`, okSchema, {
          method: "DELETE",
          keepalive: true,
        })
        .catch(() => {
          /* Lease expiry covers a closed/offline tab. */
        });
  };
  publishPresence = (presence: LocalPresence) => {
    this.presence = presence;
    if (!this.editing) return;
    this.dirty = true;
    this.scheduleMessage();
  };
  setEditing = (editing: boolean) => {
    if (this.editing === editing) return;
    this.editing = editing;
    this.interaction = undefined;
    this.dirty = true;
    this.scheduleMessage();
  };
  publishInteraction = (interaction: DiagramInteraction) => {
    if (!this.editing || !this.state.editable || !this.state.connected) return;
    this.interaction = interaction;
    this.dirty = true;
    this.scheduleMessage();
  };
  private scheduleMessage() {
    if (
      this.stopped ||
      this.messageTimer ||
      !this.sessionId ||
      !this.state.connected
    )
      return;
    const generation = this.generation;
    this.messageTimer = setTimeout(() => {
      this.messageTimer = undefined;
      void this.flush().catch((error) => {
        if (this.stopped || generation !== this.generation) return;
        this.handleMessageError(error);
      });
      // Short enough for a fluid remote cursor; one request at a time still.
    }, 30);
  }
  private async resume(signal: AbortSignal) {
    const resume = await this.api.request(
      `${this.path}/resume`,
      modelingResumeSchema,
      {
        method: "POST",
        body: { ids: this.session.getSnapshot().pending.map((tx) => tx.id) },
        signal,
      },
    );
    if (signal.aborted)
      throw new DOMException("Connection replaced", "AbortError");
    this.session.synchronize(
      snapshotParser.parse(resume.snapshot),
      resume.resolutions,
    );
    this.publish({ editable: resume.snapshot.editable });
  }
  /**
   * Viewing as a role or a function (ADR 0054): no session, no lock, nobody sees this
   * reader. The diagram follows the journal, and an edit is taken back with the reason.
   */
  private async follow() {
    const generation = this.generation;
    const inactive = () => this.stopped || this.generation !== generation;
    try {
      if (!this.state.connected) {
        const snapshot = await this.api.request(this.path, snapshotParser, {
          signal: this.controller.signal,
        });
        if (inactive()) return;
        this.session.synchronize(snapshot, []);
        this.publish({ editable: snapshot.editable, connected: true });
      } else await this.collect();
      if (inactive()) return;
    } catch (error) {
      if (inactive()) return;
      this.publish({ connected: false });
      if (this.fatal(error)) return;
    }
    this.retry = setTimeout(() => void this.follow(), 5000);
  }
  /** Takes back the edits of a view, which saves nothing. */
  private refuse() {
    const pending = this.session.getSnapshot().pending;
    if (this.pumping || !pending.length) return;
    this.pumping = true;
    const error = new ApiError("VIEW_AS_READ_ONLY", 403);
    for (const tx of pending) this.session.reject(tx.id, errorMessage(error));
    this.pumping = false;
    this.onError(error);
    clearTimeout(this.pumpRetry);
    this.pumpRetry = setTimeout(() => {
      if (!this.stopped) this.onError(null);
    }, 6000);
  }
  private async connect() {
    if (this.stopped) return;
    const generation = this.generation,
      lifecycle = this.controller.signal;
    const inactive = () => this.stopped || this.generation !== generation;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const stream = new AbortController();
    this.streamController = stream;
    try {
      await this.resume(lifecycle);
      if (inactive()) return;
      if (!this.sessionId) {
        const joined = await this.api.request(
          `${this.path}/live/sessions`,
          collaborationJoinSchema,
          { method: "POST", body: {}, signal: this.controller.signal },
        );
        if (inactive()) return;
        this.sessionId = joined.sessionId;
        this.publish({ ...joined });
        // Recovered edits cannot reuse leases from an editor instance that no longer exists.
        for (const tx of this.session.getSnapshot().pending)
          if (tx.mutations.some((m) => m.type !== "add"))
            this.session.reject(
              tx.id,
              translate(activeCatalog(), "modeling.sync.lockExpired"),
            );
      }
      this.dirty = true;
      await this.flush();
      clearTimeout(this.heartbeat);
      this.keepAlive();
      const reader = await this.api.stream(
        `${this.path}/live/${this.sessionId}?after=${this.session.getSnapshot().revision}`,
        AbortSignal.any([lifecycle, stream.signal]),
      );
      let buffer = "";
      const decoder = new TextDecoder();
      const arm = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => stream.abort(), 6000);
      };
      arm();
      try {
        while (!inactive()) {
          const chunk = await reader.read();
          if (inactive()) return;
          if (chunk.done) throw new Error("Live connection closed");
          buffer += decoder.decode(chunk.value, { stream: true });
          if (buffer.length > 10000000)
            throw new Error("Live stream too large");
          let end: number;
          while ((end = buffer.indexOf("\n\n")) !== -1) {
            const message = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = message
              .split("\n")
              .find((line) => line.startsWith("data: "))
              ?.slice(6);
            if (!data) {
              // Idle rooms receive SSE comments instead of unchanged full frames.
              if (
                message
                  .split("\n")
                  .every((line) => line.startsWith(":") || line === "")
              )
                arm();
              continue;
            }
            if (message.startsWith("event: failure")) {
              const failed: unknown = JSON.parse(data);
              if (
                typeof failed !== "object" ||
                failed === null ||
                !("status" in failed) ||
                !("code" in failed) ||
                typeof failed.status !== "number" ||
                typeof failed.code !== "string"
              )
                throw new Error("Invalid live failure event");
              throw new ApiError(failed.code, failed.status);
            }
            this.receive(collaborationFrameSchema.parse(JSON.parse(data)));
            arm();
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } catch (error) {
      if (inactive()) return;
      this.publish({ connected: false, participants: [], locks: [] });
      clearTimeout(this.heartbeat);
      if (this.fatal(error)) return;
      if (error instanceof ApiError && error.status === 410)
        this.sessionId = undefined;
      this.retry = setTimeout(() => void this.connect(), 1000);
    } finally {
      clearTimeout(watchdog);
      stream.abort();
    }
  }
  private receive(frame: CollaborationFrame) {
    if (frame.sessionId !== this.sessionId)
      throw new Error("Unexpected live session");
    // A concurrent HTTP receipt can overtake a frame already buffered by the network.
    if (frame.revision < this.session.getSnapshot().revision) return;
    for (const commit of frame.commits)
      this.session.receive({
        revision: commit.revision,
        transaction: parseTransaction(commit.transaction),
      });
    this.accept(frame);
    this.publish({
      connected: this.session.getSnapshot().revision === frame.revision,
    });
    this.onError(null);
    if (this.dirty) this.scheduleMessage();
    void this.pump();
  }
  private keepAlive() {
    const generation = this.generation;
    this.heartbeat = setTimeout(() => {
      if (this.stopped) return;
      this.dirty = true;
      void this.flush()
        .then(() => {
          if (!this.stopped && generation === this.generation) this.keepAlive();
        })
        .catch((error) => {
          if (this.stopped || generation !== this.generation) return;
          this.handleMessageError(error);
          if (!this.stopped && this.state.connected) this.keepAlive();
        });
    }, 2000);
  }
  private async flush(
    extra: readonly string[] = [],
  ): Promise<CollaborationState> {
    if (this.sending) {
      await this.sending;
      return this.flush(extra);
    }
    if (this.stopped || !this.sessionId)
      throw new Error("Live connection unavailable");
    const generation = this.generation;
    const confirmed = this.session.checkpoint().confirmed.document;
    const known = new Set(
      [...confirmed.nodes, ...confirmed.edges].map((e) => e.id),
    );
    // Reading shares nothing: no cursor, no selection, not listed as editing.
    const presence = this.editing
      ? {
          ...this.presence,
          editing: true,
          selectedElementIds: [...this.presence.selectedElementIds].filter(
            (id) => known.has(id),
          ),
        }
      : { selectedElementIds: [], editing: false };
    const interaction = this.interaction;
    const lockIds =
      this.editing && this.state.editable
        ? [
            ...new Set([
              ...presence.selectedElementIds,
              ...extra,
              ...(interaction?.nodes.map((node) => node.id) ?? []),
              ...this.session
                .getSnapshot()
                .pending.flatMap(transactionElementIds),
            ]),
          ].filter((id) => known.has(id))
        : [];
    const input: CollaborationUpdate = {
      sequence: ++this.sequence,
      presence,
      lockIds,
      ...(interaction && interaction.nodes.every((n) => known.has(n.id))
        ? { interaction: { ...interaction, nodes: [...interaction.nodes] } }
        : {}),
    };
    if (!lockIds.length) {
      for (const lock of this.state.locks)
        if (lock.token) this.retiredFences.set(lock.elementId, lock.token);
    }
    this.dirty = false;
    this.interaction = undefined;
    this.sending = this.api.request(
      `${this.path}/live/${this.sessionId}`,
      collaborationStateSchema,
      { method: "POST", body: input, signal: this.controller.signal },
    );
    try {
      const value = await this.sending;
      if (generation !== this.generation)
        throw new DOMException("Connection replaced", "AbortError");
      this.accept(value);
      return value;
    } finally {
      this.sending = undefined;
      if (this.dirty && !this.stopped) this.scheduleMessage();
    }
  }
  private async collect() {
    const journal = await this.api.request(
      `${this.path}/commits?after=${this.session.getSnapshot().revision}`,
      modelingJournalSchema,
      { signal: this.controller.signal },
    );
    for (const commit of journal.commits)
      this.session.receive({
        revision: commit.revision,
        transaction: parseTransaction(commit.transaction),
      });
    return this.session.getSnapshot().revision === journal.revision;
  }
  private async pump() {
    if (this.api.viewing) return this.refuse();
    if (
      this.stopped ||
      this.pumping ||
      !this.state.connected ||
      !this.session.getSnapshot().pending.length
    )
      return;
    this.pumping = true;
    const generation = this.generation;
    let tx = this.session.getSnapshot().pending[0];
    try {
      if (!(await this.collect()) || generation !== this.generation) return;
      tx = this.session.getSnapshot().pending[0];
      if (!tx || !this.sessionId) return;
      const acquired = await this.flush(transactionElementIds(tx));
      if (generation !== this.generation) return;
      if (acquired.blocked.length) throw new ApiError("MODELING_LOCKED", 409);
      const tokens = new Map(
        acquired.locks
          .filter((l) => l.token)
          .map((l) => [l.elementId, l.token!]),
      );
      // Preserve the fence observed when the intent was created, even after reassignment.
      for (const [id, token] of this.fences.get(tx.id) ?? [])
        if (tokens.has(id)) tokens.set(id, token);
      this.fences.set(tx.id, tokens);
      await this.api.request(
        `${this.path}/transactions`,
        modelingCommitSchema,
        {
          method: "POST",
          body: {
            sessionId: this.sessionId,
            locks: [...tokens].map(([elementId, token]) => ({
              elementId,
              token,
            })),
            transaction: tx,
          },
          signal: this.controller.signal,
        },
      );
      await this.collect();
      if (!this.stopped) this.onError(null);
    } catch (error) {
      if (this.stopped || generation !== this.generation) return;
      if (
        error instanceof ApiError &&
        [400, 403, 404, 409].includes(error.status) &&
        tx
      )
        this.session.reject(tx.id, errorMessage(error));
      if (this.fatal(error)) return;
    } finally {
      this.pumping = false;
      if (
        !this.stopped &&
        generation === this.generation &&
        this.session.getSnapshot().pending.length
      )
        this.pumpRetry = setTimeout(() => void this.pump(), 500);
      else if (!this.stopped && generation === this.generation) {
        this.dirty = true;
        this.scheduleMessage();
      }
    }
  }
}
