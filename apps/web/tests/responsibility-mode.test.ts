import { expect, it } from "vitest";
import {
  processContextSchema,
  responsibilityModeSchema,
  responsibilitySubjectTypes,
} from "@scalengi/contracts";

// The organization chooses who may be named responsible.
it("offers the subject types of each responsibility mode", () => {
  expect(responsibilitySubjectTypes("functions")).toEqual(["role"]);
  expect(responsibilitySubjectTypes("users")).toEqual(["user"]);
  expect(responsibilitySubjectTypes("both")).toEqual(["user", "role"]);
});

it("accepts only the three modes", () => {
  for (const mode of ["functions", "users", "both"])
    expect(responsibilityModeSchema.parse({ mode })).toEqual({ mode });
  expect(() => responsibilityModeSchema.parse({ mode: "people" })).toThrow();
  expect(() =>
    responsibilityModeSchema.parse({ mode: "both", extra: true }),
  ).toThrow();
});

it("reads both when an older API omits the mode from the process context", () => {
  const shape = processContextSchema.shape.responsibilityMode;
  expect(shape.parse(undefined)).toBe("both");
});
