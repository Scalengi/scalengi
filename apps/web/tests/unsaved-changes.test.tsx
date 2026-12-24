// Save on demand and one question before unsaved changes are lost.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  answerQuestion,
  confirmLeave,
  currentQuestion,
  discardUnsaved,
  hasUnsavedChanges,
  installUnsavedGuard,
  registerUnsaved,
  resetUnsavedForTests,
  saveUnsaved,
} from "../src/shared/unsaved-changes.js";
import {
  PageBar,
  SettingsForm,
  SettingsSurface,
} from "../src/shared/settings-page/SettingsPage.js";
import { Form } from "../src/shared/ui.js";

beforeAll(() => {
  // Node has no HashChangeEvent: enough of it for the replayed navigation.
  if (!("HashChangeEvent" in globalThis))
    Object.assign(globalThis, {
      HashChangeEvent: class extends Event {
        readonly oldURL: string;
        readonly newURL: string;
        constructor(
          type: string,
          init: { oldURL?: string; newURL?: string } = {},
        ) {
          super(type);
          this.oldURL = init.oldURL ?? "";
          this.newURL = init.newURL ?? "";
        }
      },
    });
});
afterEach(() => resetUnsavedForTests());

const changes = (dirty = true) => ({
  dirty,
  save: vi.fn(async () => true),
  discard: vi.fn(),
});

/** A window with a hash, its history and the application's own listener. */
function fakeWindow(hash = "#settings/organization") {
  const target = new EventTarget() as EventTarget & {
    location: { href: string };
    history: {
      state: null;
      replaceState: (state: null, title: string, url: string) => void;
    };
  };
  target.location = { href: `https://scalengi.test/${hash}` };
  target.history = {
    state: null,
    replaceState: (_state, _title, url) => {
      target.location.href = new URL(url, target.location.href).href;
    },
  };
  const seen: string[] = [];
  const cleanup = installUnsavedGuard(target as unknown as Window);
  target.addEventListener("hashchange", () =>
    seen.push(new URL(target.location.href).hash),
  );
  const go = (next: string) => {
    target.location.href = `https://scalengi.test/${next}`;
    target.dispatchEvent(new Event("hashchange"));
  };
  return { target, seen, go, cleanup };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("unsaved changes registry", () => {
  it("knows what changed, by scope", () => {
    registerUnsaved(changes(), ["page", "panel"]);
    registerUnsaved(changes(false), ["page"]);
    expect(hasUnsavedChanges()).toBe(true);
    expect(hasUnsavedChanges("page")).toBe(true);
    expect(hasUnsavedChanges("page", true)).toBe(false);
    expect(hasUnsavedChanges("panel", true)).toBe(true);
    expect(hasUnsavedChanges("other")).toBe(false);
  });

  it("saves every changed entry of a scope and stops at the first failure", async () => {
    const first = changes();
    const failing = { ...changes(), save: vi.fn(async () => false) };
    const last = changes();
    const clean = changes(false);
    registerUnsaved(first, ["page"]);
    registerUnsaved(failing, ["page"]);
    registerUnsaved(last, ["page"]);
    registerUnsaved(clean, ["page"]);
    expect(await saveUnsaved("page")).toBe(false);
    expect(first.save).toHaveBeenCalledOnce();
    expect(last.save).not.toHaveBeenCalled();
    expect(clean.save).not.toHaveBeenCalled();
    // The saved one is clean at once; the failed one keeps its change.
    expect(hasUnsavedChanges("page")).toBe(true);
  });

  it("discards a scope and marks it clean at once", () => {
    const page = changes();
    const panel = changes();
    registerUnsaved(page, ["page"]);
    registerUnsaved(panel, ["page", "panel"]);
    discardUnsaved("page", true);
    expect(page.discard).toHaveBeenCalledOnce();
    expect(panel.discard).not.toHaveBeenCalled();
    expect(hasUnsavedChanges("page", true)).toBe(false);
    expect(hasUnsavedChanges()).toBe(true);
  });

  it("forgets an entry once removed, and an explicit discard of one entry", () => {
    const handle = registerUnsaved(changes());
    handle.discard();
    expect(hasUnsavedChanges()).toBe(false);
    handle.update(changes());
    expect(hasUnsavedChanges()).toBe(true);
    handle.remove();
    expect(hasUnsavedChanges()).toBe(false);
  });
});

describe("leaving with unsaved changes", () => {
  it("leaves at once when nothing changed", async () => {
    registerUnsaved(changes(false));
    expect(await confirmLeave()).toBe(true);
  });

  it("stays without the dialog of the shell: nothing is ever lost silently", async () => {
    registerUnsaved(changes());
    expect(await confirmLeave()).toBe(false);
  });

  it("asks, then saves, discards or stays as answered", async () => {
    const { cleanup } = fakeWindow();
    const entry = changes();
    const handle = registerUnsaved(entry);
    for (const [answer, expected] of [
      ["stay", false],
      ["save", true],
      ["discard", true],
    ] as const) {
      handle.update(entry);
      const leaving = confirmLeave();
      expect(currentQuestion()).toBe(true);
      answerQuestion(answer);
      expect(await leaving).toBe(expected);
      expect(currentQuestion()).toBe(false);
    }
    expect(entry.save).toHaveBeenCalledOnce();
    expect(entry.discard).toHaveBeenCalledOnce();
    cleanup();
  });

  it("asks one question for several leaving attempts", async () => {
    const { cleanup } = fakeWindow();
    registerUnsaved(changes());
    const first = confirmLeave();
    const second = confirmLeave();
    answerQuestion("discard");
    expect(await Promise.all([first, second])).toEqual([true, true]);
    cleanup();
  });

  it("holds a hash change back until the question is answered", async () => {
    const { target, seen, go, cleanup } = fakeWindow();
    const entry = changes();
    registerUnsaved(entry);
    go("#settings/modeling");
    // Put back, and the application did not see it.
    expect(target.location.href).toContain("#settings/organization");
    expect(seen).toEqual([]);
    expect(currentQuestion()).toBe(true);
    answerQuestion("stay");
    await flush();
    expect(target.location.href).toContain("#settings/organization");
    expect(seen).toEqual([]);

    go("#settings/modeling");
    answerQuestion("save");
    await flush();
    expect(entry.save).toHaveBeenCalledOnce();
    expect(target.location.href).toContain("#settings/modeling");
    expect(seen).toEqual(["#settings/modeling"]);
    cleanup();
  });

  it("lets navigation through when nothing changed", () => {
    const { seen, go, cleanup } = fakeWindow();
    registerUnsaved(changes(false));
    go("#admin/members");
    expect(seen).toEqual(["#admin/members"]);
    expect(currentQuestion()).toBe(false);
    cleanup();
  });

  it("asks the browser before unloading with unsaved changes", () => {
    const { target, cleanup } = fakeWindow();
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(false);
    const handle = registerUnsaved(changes());
    expect(unload()).toBe(true);
    handle.remove();
    expect(unload()).toBe(false);
    cleanup();
  });
});

describe("settings pages save on demand", () => {
  const card = (
    <SettingsForm busy={false} error={null} onSubmit={() => {}}>
      <input name="name" defaultValue="Démo" />
    </SettingsForm>
  );

  it("shows no save button on a page until something changed", () => {
    const html = renderToStaticMarkup(
      <SettingsSurface bar={<PageBar title="Général" />}>
        {card}
        {card}
      </SettingsSurface>,
    );
    expect(html).toContain("Général");
    expect(html).not.toContain('type="submit"');
    expect(html).not.toContain("save-bar");
    expect(html).not.toContain("page-bar-changes");
  });

  it("keeps the card's own buttons outside of a settings page", () => {
    expect(renderToStaticMarkup(card)).toContain('type="submit"');
  });

  it("shows a guarded form's buttons only once it changed", () => {
    const form = (dirty: boolean) =>
      renderToStaticMarkup(
        <Form guard dirty={dirty} busy={false} error={null} onSubmit={() => {}}>
          <input name="name" />
        </Form>,
      );
    expect(form(false)).not.toContain('type="submit"');
    expect(form(true)).toContain('type="submit"');
    // Unguarded forms keep their buttons.
    expect(
      renderToStaticMarkup(
        <Form busy={false} error={null} onSubmit={() => {}}>
          <input name="name" />
        </Form>,
      ),
    ).toContain('type="submit"');
  });
});

describe("changes that save themselves", () => {
  /** A diagram: `finish` ends the save under way. */
  const saving = () => {
    let finish: (kept: boolean) => void = () => undefined;
    const settled = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const value = changes();
    const entry = registerUnsaved({ ...value, settle: () => settled });
    return {
      value,
      finish: (saved: boolean, kept = true) => {
        if (saved) entry.update({ ...value, dirty: false });
        finish(kept);
      },
    };
  };

  it("leaves once the save under way ends, without a question", async () => {
    const { target } = fakeWindow();
    const remove = installUnsavedGuard(target as unknown as Window);
    const diagram = saving();
    const leaving = confirmLeave();
    await Promise.resolve();
    expect(currentQuestion()).toBe(false);
    diagram.finish(true);
    expect(await leaving).toBe(true);
    expect(diagram.value.discard).not.toHaveBeenCalled();
    remove();
  });

  it("asks when the save does not end", async () => {
    const { target } = fakeWindow();
    const remove = installUnsavedGuard(target as unknown as Window);
    const diagram = saving();
    const leaving = confirmLeave();
    diagram.finish(false);
    await vi.waitFor(() => expect(currentQuestion()).toBe(true));
    answerQuestion("stay");
    expect(await leaving).toBe(false);
    remove();
  });

  it("stays when the server refused a change", async () => {
    const diagram = saving();
    const leaving = confirmLeave();
    diagram.finish(true, false);
    expect(await leaving).toBe(false);
  });
});
