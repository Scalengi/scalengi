import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PresentationControls } from "../src/features/modeling/PresentationControls.js";

const render = (fullscreen: boolean) =>
  renderToStaticMarkup(
    <PresentationControls
      steps={[]}
      focused={null}
      fullscreen={fullscreen}
      asides={{ details: false, relations: false }}
      showAsides={false}
      badges={false}
      onToggleBadges={() => {}}
      diagrams={[]}
      parents={[]}
      disabled={false}
      onFocus={() => {}}
      onOverview={() => {}}
      onToggleAside={() => {}}
      onOpenDiagram={() => {}}
      onGoUp={() => {}}
      onFullscreen={() => {}}
      onExit={() => {}}
    />,
  );

const button = (html: string, label: string) => {
  const match = new RegExp(
    `<button[^>]*aria-label="${label}"[^>]*>(.*?)</button>`,
  ).exec(html);
  expect(match, label).not.toBeNull();
  return match![0];
};

describe("presentation fullscreen button", () => {
  it("offers to enter full screen with an icon unlike the overview one", () => {
    const html = render(false);
    const overview = button(html, "Vue d’ensemble");
    const enter = button(html, "Plein écran");
    expect(enter).toContain('title="Plein écran"');
    expect(enter).toContain("lucide-maximize-2");
    expect(enter).not.toContain("lucide-scan");
    expect(overview).toContain("lucide-scan");
    expect(html).not.toContain("lucide-maximize ");
  });

  it("switches icon, label and tooltip once in full screen", () => {
    const html = render(true);
    expect(html).not.toContain('aria-label="Plein écran"');
    const exit = button(html, "Quitter le plein écran");
    expect(exit).toContain('title="Quitter le plein écran"');
    expect(exit).toContain("lucide-minimize-2");
    expect(exit).not.toContain("lucide-maximize-2");
    expect(html).not.toContain("lucide-maximize-2");
  });
});

describe("presentation badges toggle", () => {
  it("shows and hides the business badges, folded by default", () => {
    const toggle = button(render(false), "Afficher les badges métier");
    expect(toggle).toContain('aria-pressed="false"');
    expect(toggle).toContain("lucide-tags");
  });
});
