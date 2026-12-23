// Drives a component's own handlers without a browser: the real source, transpiled here, with React's hooks made small.
// `drive(file, name, props)` renders the component once; `click(label)` presses a button it returned, `flush()` lets its
// writes finish and renders again. Nested components are not rendered: they are read as elements (`find`).
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const need = createRequire(join(ROOT, "package.json"));
let active = null;
const hooks = {
  useState: (init) => active.state(init),
  useRef: (init) => active.ref(init),
  useEffect: (run, deps) => active.effect(run, deps),
  useLayoutEffect: (run, deps) => active.effect(run, deps),
  useCallback: (fn) => fn,
  useMemo: (make) => make(),
  useId: () => "id",
};
const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
const STUBS = { react: hooks, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" }, "next/link": { default: "a" }, "next/navigation": { useRouter: () => ({ push() {}, refresh() {} }) } };
const cache = new Map();

function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const made = { exports: {} };
  cache.set(file, made);
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const requireHere = (name) => {
    if (name in STUBS) return STUBS[name];
    if (name.endsWith(".css")) return {};
    if (name.endsWith(".json")) return need(resolve(dirname(file), name));
    if (!name.startsWith("@/") && !name.startsWith(".")) return need(name);
    const base = name.startsWith("@/") ? join(ROOT, "src", name.slice(2)) : resolve(dirname(file), name);
    const found = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((path) => /\.tsx?$/.test(path) && existsSync(path));
    if (!found) throw new Error(`drive: ${name} not found from ${file}`);
    return load(found);
  };
  vm.runInThisContext(`(function (exports, require, module) {${code}\n})`, { filename: file })(made.exports, requireHere, made);
  return made.exports;
}

/** Every element of the tree a component returned that `match` picks (nested components' own output is not in it). */
export function find(node, match, out = []) {
  if (Array.isArray(node)) for (const child of node) find(child, match, out);
  else if (node && typeof node === "object" && "props" in node) {
    if (match(node)) out.push(node);
    for (const value of Object.values(node.props)) if (value && typeof value === "object" && (Array.isArray(value) || "props" in value)) find(value, match, out);
  }
  return out;
}
export const textOf = (node) => (node === null || node === undefined || typeof node === "boolean" ? "" : Array.isArray(node) ? node.map(textOf).join("")
  : typeof node !== "object" ? String(node) : textOf(node.props?.children));

export function drive(path, name, props, { effects = true } = {}) {
  const component = load(join(ROOT, path))[name];
  const cells = [];
  let index = 0, pending = [], tree = null;
  const self = {
    state(init) {
      const at = index++;
      if (!(at in cells)) cells[at] = typeof init === "function" ? init() : init;
      return [cells[at], (value) => { cells[at] = typeof value === "function" ? value(cells[at]) : value; }];
    },
    ref(init) { const at = index++; if (!(at in cells)) cells[at] = { current: init }; return cells[at]; },
    effect(run, deps) {
      const at = index++, was = cells[at];
      if (effects && (!was || !deps || deps.some((dep, i) => dep !== was[i]))) pending.push(run);
      cells[at] = deps ?? null;
    },
    paint() {
      active = self; index = 0; tree = component(props);
      for (const run of pending.splice(0)) run();
      return tree;
    },
    async flush() { for (let i = 0; i < 25; i++) { await new Promise((done) => setImmediate(done)); self.paint(); } return tree; },
    get tree() { return tree; },
    get text() { return textOf(tree); },
    find: (match) => find(tree, match),
    button(label) { return find(tree, (node) => node.type === "button" && textOf(node.props.children) === label)[0] ?? null; },
    click(label) {
      const button = self.button(label);
      if (!button) throw new Error(`drive: no button "${label}" in: ${textOf(tree).slice(0, 300)}`);
      if (button.props.disabled) throw new Error(`drive: button "${label}" is disabled`);
      button.props.onClick?.({ preventDefault() {} });
      self.paint();
    },
  };
  self.paint();
  return self;
}
