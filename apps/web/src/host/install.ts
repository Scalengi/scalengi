import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as scalengi from "./v1.js";

/**
 * Hands the live modules of the shell to `/host/v1/*.js`. Those files are plain static
 * modules on the application origin: no import map and no inline script, so the content
 * security policy stays `script-src 'self'`.
 */
export const HOST_GLOBAL = "__scalengiHostV1";
(globalThis as Record<string, unknown>)[HOST_GLOBAL] = {
  react,
  "react-jsx-runtime": jsxRuntime,
  scalengi,
};
