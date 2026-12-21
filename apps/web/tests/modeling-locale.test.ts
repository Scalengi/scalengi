import { expect, it } from "vitest";
import { supportedLocales } from "@scalengi/contracts";
import { modelingLocales } from "@scalengi/modeling/react";
import { modelingLocale } from "../src/features/modeling/modeling-locale.js";
import { shapeTitle } from "../src/features/modeling/shape-title.js";

it("shows the canvas in the interface language, in English when the package lacks it", () => {
  const shipped = modelingLocales.map(({ code }) => code as string);
  for (const locale of supportedLocales)
    expect(modelingLocale(locale)).toBe(
      shipped.includes(locale) ? locale : "en",
    );
  expect(modelingLocale("it")).toBe("en");
  expect(shapeTitle("bpmn:user-task", "it")).toBe(
    shapeTitle("bpmn:user-task", "en"),
  );
});
