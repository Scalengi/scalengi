import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { noLiteralUiText } from "../../scripts/eslint/no-literal-ui-text.mjs";

// The rule that keeps visible text in the fr/en/es catalogs (ADR 0033).
const tester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});
const allow = [{ allow: ["Scalengi", "px"] }];
tester.run("no-literal-ui-text", noLiteralUiText, {
  valid: [
    { code: 'const a = <p>{t("home.title")}</p>;' },
    { code: "const a = <p>{count} · {total}</p>;" },
    { code: "const a = <span>— / 12 %</span>;" },
    {
      code: 'const a = <button aria-label={t("common.close")} title={name} />;',
    },
    { code: 'const a = <img alt="" />;' },
    {
      code: 'const a = <div className="Bouton principal" data-kind="Valeur" />;',
    },
    { code: "const a = <span>Scalengi</span>;", options: allow },
    { code: "const a = <span>{radius}px</span>;", options: allow },
    { code: "const a = <input placeholder={`${label}…`} />;" },
  ],
  invalid: [
    { code: "const a = <p>Enregistrer</p>;", errors: [{ messageId: "text" }] },
    {
      code: 'const a = <p>{"Enregistrer"}</p>;',
      errors: [{ messageId: "text" }],
    },
    { code: "const a = <p>{`Bonjour`}</p>;", errors: [{ messageId: "text" }] },
    {
      code: 'const a = <button aria-label="Fermer" />;',
      errors: [{ messageId: "attribute" }],
    },
    {
      code: "const a = <button title={`Fermer ${name}`} />;",
      errors: [{ messageId: "attribute" }],
    },
    {
      code: 'const a = <input placeholder={open ? "Rechercher" : t("x")} />;',
      errors: [{ messageId: "attribute" }],
    },
    {
      code: 'const a = <Field label="Nom" />;',
      errors: [{ messageId: "attribute" }],
    },
    {
      code: 'const a = <img alt="Logo" />;',
      errors: [{ messageId: "attribute" }],
    },
  ],
});
