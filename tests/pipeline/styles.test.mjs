import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkStyles,
  hostScope,
  rendererSurfaces,
  styleErrors,
} from "../../scripts/check-styles.mjs";

test("all host styles respect the package boundary", () => {
  assert.deepEqual(checkStyles(), []);
});
test("accepts scoped host controls, nested responsive rules and public HSL tokens", () => {
  assert.deepEqual(
    styleErrors(
      `@scope ${hostScope} { button {padding: 8px} @media(max-width:650px) { input {width:100%} } }`,
    ),
    [],
  );
  assert.deepEqual(
    styleErrors(
      ':root[data-theme="dark"] { --card: 0 0% 11.8%; color-scheme:dark } body {margin:0}',
      "styles/tokens.css",
    ),
    [],
  );
});
test("rejects global controls, wrongly bounded scopes and private package overrides", () => {
  for (const source of [
    "button { min-height:36px }",
    "@scope ([data-scalengi-ui]) { button {padding:12px} }",
    `@scope ${hostScope} { .sd-workbench button {padding:12px} }`,
    `@scope ${hostScope} { .react-flow__controls {width:32px} }`,
    ":root { --sd-card:#fff }",
    ":root { padding:12px }",
    "body { min-height:400px }",
  ])
    assert.ok(styleErrors(source, "styles/tokens.css").length, source);
});
test("rejects escaping imports, malformed CSS and unsupported global at-rules", () => {
  for (const source of [
    '@import "https://example.invalid/override.css";',
    '@import "../private.css";',
    "@keyframes host { to { opacity:0 } }",
    "button {",
  ])
    assert.ok(styleErrors(source).length, source);
});

test("bounds responsive containers and namespaced animations to the host", () => {
  assert.deepEqual(
    styleErrors(
      `@scope ${hostScope} { @container (min-width:320px) { .host {width:100%} } @keyframes scalengi-host-enter { from {opacity:0} to {opacity:1} } }`,
    ),
    [],
  );
  for (const source of [
    "@container (min-width:320px) { .host {width:100%} }",
    "@keyframes scalengi-host-enter { to {opacity:1} }",
    `@scope ${hostScope} { @keyframes package-animation { to {opacity:1} } }`,
  ])
    assert.ok(styleErrors(source).length);
});

test("confines the Views renderer stylesheet to its own surface", () => {
  const [[file, surface]] = rendererSurfaces;
  assert.deepEqual(
    styleErrors(
      `${surface} { --border:#e2e8f0 } @scope (${surface}) { .rf-canvas-area .react-flow__node {cursor:default} @keyframes rf-pulse { to {opacity:1} } }`,
      file,
    ),
    [],
  );
  for (const source of [
    "button { padding:12px }",
    `@scope ${hostScope} { button {padding:12px} }`,
    `@scope (.app-shell, ${surface}) { button {padding:12px} }`,
    "@keyframes rf-pulse { to {opacity:1} }",
    '@import "./other.css";',
    `${surface} { --sd-card:#fff }`,
  ])
    assert.ok(styleErrors(source, file).length, source);
  assert.ok(styleErrors(`${surface} { padding:0 }`, "styles/other.css").length);
});
