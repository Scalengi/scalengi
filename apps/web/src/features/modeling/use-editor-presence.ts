import { useMemo } from "react";
import type { LiveState } from "./collaboration.js";

/**
 * Presence is for editing: reading shows nobody, and only those editing show.
 * Returns the people editing (this one included) and what the canvas draws of
 * the others: their selection, cursor and gesture in progress.
 */
export function useEditorPresence(live: LiveState, editing: boolean) {
  return useMemo(() => {
    const editors = editing
      ? live.participants.filter(
          (peer) =>
            peer.sessionId === live.sessionId ||
            peer.presence.editing !== false,
        )
      : [];
    const peers = editors.filter((peer) => peer.sessionId !== live.sessionId);
    return {
      editors,
      presence: peers.map((peer) => ({
        sessionId: peer.sessionId,
        name: peer.name,
        color: peer.color,
        selectedElementIds: peer.presence.selectedElementIds,
        ...(peer.presence.cursor ? { cursor: peer.presence.cursor } : {}),
      })),
      interactions: peers.flatMap((peer) =>
        peer.interaction
          ? [
              {
                sessionId: peer.sessionId,
                name: peer.name,
                color: peer.color,
                interaction: peer.interaction,
              },
            ]
          : [],
      ),
    };
  }, [live.participants, live.sessionId, editing]);
}
