import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { loadRuntimeExtensions } from "./extensions/runtime.js";
import { activeCatalog } from "./shared/i18n/catalog.js";
import { completeInsecureContext } from "./shared/insecure-context.js";
import "./style.css";
completeInsecureContext(window);
const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
// A public share is read by anonymous visitors: it never loads the code of an extension.
const shared = () => /^#shared\/[0-9a-f]{64}$/.test(location.hash);
const withoutExtensions = shared();
if (withoutExtensions)
  // Leaving the shared page for the application needs the extensions after all.
  window.addEventListener("hashchange", () => {
    if (!shared()) location.reload();
  });
// Extensions are known before the first render and never change afterwards: the
// application module, which composes them, is only evaluated once they are loaded.
void (withoutExtensions ? Promise.resolve() : loadRuntimeExtensions())
  .then(() => import("./App.js"))
  .then(({ App }) =>
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  )
  // The application or an extension could not load. Without React,
  // say so with the source catalog and offer a reload instead of a blank page.
  .catch(() => {
    const { messages } = activeCatalog();
    const notice = document.createElement("div");
    notice.setAttribute("role", "alert");
    notice.className = "notice error";
    notice.textContent = messages.errors.screenUnavailable;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = messages.common.retry;
    retry.addEventListener("click", () => location.reload());
    notice.append(" ", retry);
    root.replaceChildren(notice);
    retry.focus();
  });
