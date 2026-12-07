/**
 * Visible interface text comes from a catalog, never from a literal (ADR 0033).
 *
 * Reports text written directly in JSX and literal values of the attributes a person
 * reads or hears (aria-label, title, placeholder, label, alt…). Text without a letter
 * (symbols, numbers, punctuation) and the names in `allow` (brands, formats, units)
 * are accepted. A justified exception uses an `eslint-disable-next-line` comment.
 */
const LETTER = /\p{L}/u;
const DEFAULT_ATTRIBUTES = [
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "title",
  "placeholder",
  "label",
  "alt",
];

function visible(text, allow) {
  const value = text.replace(/\s+/g, " ").trim();
  if (!LETTER.test(value)) return false;
  return !allow.has(value);
}

/** Literal text of an attribute value: "x", {"x"} or {`x`} without expressions. */
function literalText(node) {
  if (!node) return undefined;
  if (node.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node.type === "JSXExpressionContainer")
    return literalText(node.expression);
  if (node.type === "TemplateLiteral")
    return node.quasis.map((q) => q.value.cooked ?? "").join(" ");
  if (node.type === "ConditionalExpression") {
    const parts = [literalText(node.consequent), literalText(node.alternate)];
    return parts.filter((p) => p !== undefined).join(" ") || undefined;
  }
  if (node.type === "LogicalExpression") return literalText(node.right);
  return undefined;
}

export const noLiteralUiText = {
  meta: {
    type: "problem",
    docs: {
      description: "Visible interface text must come from a message catalog",
    },
    schema: [
      {
        type: "object",
        properties: {
          allow: { type: "array", items: { type: "string" } },
          attributes: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      text: "Texte visible en dur « {{text}} » : utiliser t() et une clé des catalogues fr/en/es.",
      attribute:
        "Attribut {{name}} en dur « {{text}} » : utiliser t() et une clé des catalogues fr/en/es.",
    },
  },
  create(context) {
    const options = context.options[0] ?? {};
    const allow = new Set(options.allow ?? []);
    const attributes = new Set(options.attributes ?? DEFAULT_ATTRIBUTES);
    const short = (text) => {
      const value = text.replace(/\s+/g, " ").trim();
      return value.length > 40 ? `${value.slice(0, 40)}…` : value;
    };
    const checkChild = (node) => {
      const text = literalText(node);
      if (text !== undefined && visible(text, allow))
        context.report({
          node,
          messageId: "text",
          data: { text: short(text) },
        });
    };
    return {
      JSXText(node) {
        if (visible(node.value, allow))
          context.report({
            node,
            messageId: "text",
            data: { text: short(node.value) },
          });
      },
      JSXExpressionContainer(node) {
        if (
          node.parent?.type === "JSXElement" ||
          node.parent?.type === "JSXFragment"
        )
          if (
            node.expression.type === "Literal" ||
            node.expression.type === "TemplateLiteral"
          )
            checkChild(node.expression);
      },
      JSXAttribute(node) {
        const name =
          node.name.type === "JSXNamespacedName"
            ? `${node.name.namespace.name}:${node.name.name.name}`
            : node.name.name;
        if (!attributes.has(name)) return;
        const text = literalText(node.value);
        if (text !== undefined && visible(text, allow))
          context.report({
            node,
            messageId: "attribute",
            data: { name, text: short(text) },
          });
      },
    };
  },
};

export default { rules: { "no-literal-ui-text": noLiteralUiText } };
