import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { HostSlot, PackageMount } from "../src/shared/package-ui.js";

it("keeps the package outside host styles and reopens a scope only for business extensions", () => {
  const html = renderToStaticMarkup(
    <PackageMount>
      <button>Package control</button>
      <HostSlot>
        <button>Business control</button>
      </HostSlot>
    </PackageMount>,
  );
  expect(html).toBe(
    '<div data-scalengi-package="" style="height:100%"><button>Package control</button><div data-scalengi-ui=""><button>Business control</button></div></div>',
  );
});
