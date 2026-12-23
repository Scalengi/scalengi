// What the second factor screens send and show (ADR 0063).
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  loginInputSchema,
  secondFactorEnrolmentSchema,
} from "@scalengi/contracts";
import {
  ForcedSecondFactor,
  RecoveryCodes,
  SecondFactorSetup,
} from "../src/features/session/public.js";
import { ApiClient } from "../src/shared/api.js";

const api = new ApiClient("csrf", null, "user");

describe("second factor", () => {
  it("asks for the former device only when there is one", () => {
    const first = renderToStaticMarkup(
      <SecondFactorSetup api={api} onDone={() => {}} />,
    );
    expect(first).toContain('name="currentPassword"');
    expect(first).not.toContain('name="code"');
    const replacing = renderToStaticMarkup(
      <SecondFactorSetup api={api} replacing onDone={() => {}} />,
    );
    expect(replacing).toContain('name="code"');
    expect(replacing).toContain('autoComplete="one-time-code"');
  });

  it("shows every recovery code", () => {
    const codes = ["AAAA-BBBB-CCCC-DDDD", "EEEE-FFFF-GGGG-HHHH"];
    const html = renderToStaticMarkup(
      <RecoveryCodes codes={codes} onDone={() => {}} />,
    );
    for (const code of codes) expect(html).toContain(code);
  });

  it("leaves a way out of the required enrolment", () => {
    const html = renderToStaticMarkup(
      <ForcedSecondFactor api={api} onSuccess={() => {}} />,
    );
    expect(html).toContain("login-signout");
  });

  it("signs in without a code, and never draws anything but a path", () => {
    const input = { email: "ada@example.com", password: "x" };
    expect(loginInputSchema.parse(input)).toEqual(input);
    const enrolment = {
      secret: "ABCD EFGH",
      uri: "otpauth://totp/Scalengi",
      qr: { size: 45, path: "M0 0h7v1h-7z" },
    };
    expect(secondFactorEnrolmentSchema.safeParse(enrolment).success).toBe(true);
    enrolment.qr.path = '"/><script>';
    expect(secondFactorEnrolmentSchema.safeParse(enrolment).success).toBe(
      false,
    );
  });
});
