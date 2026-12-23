// Craft slice 4, Part 1: the app's screen in Node (the loader stubs test:craft-slice2-app uses) and what a person reads
// on it. Importing this registers the hooks, so it comes before any .tsx import.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { counter, menuLines } from "./counter-html.mjs";

registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (url.startsWith("file:") && url.endsWith("/components/ui/Modal.tsx")) {
    return { format: "module", shortCircuit: true, source: `import { jsx, jsxs } from "react/jsx-runtime";
export function Modal({ open, title, children }) { return open ? jsxs("div", { role: "dialog", "aria-modal": "true", "aria-label": title, children: [jsx("h2", { children: title }), children] }) : null; }` };
  }
  if (url.startsWith("file:") && url.endsWith(".tsx")) {
    const fileName = fileURLToPath(url);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
} });

const { CraftScreen } = await import("../../../src/components/craft/CraftScreen.tsx");

/** The whole craft screen as a reload would draw it (one project: the switcher needs the app router). */
export const screenHtml = (view, props = {}) => renderToStaticMarkup(createElement(CraftScreen, { view: { ...view, projects: [] }, ...props }));
/** The words on a piece of markup, as read (icons dropped). */
export const wordsOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ")
  .replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** The counter pane: project, section, eyebrow, number, "of" line, cue, buttons. */
export const onCounter = (view) => counter(screenHtml(view));
export const menuOf = (view) => menuLines(screenHtml(view));
