// Craft slice 2: reads the counter (the left pane) out of the rendered screen, in the words a person sees.
import assert from "node:assert/strict";

const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim();
const pick = (html, re) => { const m = html.match(re); return m ? text(m[1]) : null; };
/** The cue's quiet link, when it has one. */
const alsos = (html) => Object.fromEntries([...html.matchAll(/<button[^>]*ck-cue-also[^>]*>([\s\S]*?)<\/button>/g)].map((m) => ["also", text(m[1])]));
/** The measurement's own row, there while a step is due: its words, "As written" apart, and its buttons in order. */
const measureRow = (html) => { const row = html.match(/<div class="ck-measure"[\s\S]*?<\/div><\/div>/)?.[0]; if (!row) return null;
  return { text: pick(row, /<p>([\s\S]*?)(?:<small>|<\/p>)/), written: pick(row, /<small>([\s\S]*?)<\/small>/), buttons: [...row.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => text(m[1])) }; };

/** The left pane's own HTML. */
export function leftPane(html) { const m = html.match(/<section class="ck-pane ck-left"[\s\S]*?<aside class="ck-pane ck-right"/); assert.ok(m, "the counter pane is missing"); return m[0]; }
/** The right pane's own HTML (the pattern side). */
export function rightPane(html) { const m = html.match(/<aside class="ck-pane ck-right"[\s\S]*?<\/aside>/); assert.ok(m, "the pattern pane is missing"); return m[0]; }

export function counter(html) {
  const left = leftPane(html);
  const cueHtml = left.match(/<div class="ck-cue"[\s\S]*?<div class="ck-actions">/)?.[0] ?? "";
  const actions = left.match(/<div class="ck-actions">([\s\S]*?)<\/div>/)?.[1] ?? "";
  const off = (label) => /disabled=""/.test(actions.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "");
  return {
    project: pick(left, /<button type="button" class="ck-project"[^>]*>([\s\S]*?)<\/button>/),
    part: pick(left, /<div class="ck-section"><button[^>]*>([\s\S]*?)<\/button>/), section: pick(left, /<div class="ck-section">[\s\S]*?<b>([\s\S]*?)<\/b><\/div>/),
    clock: pick(left, /<span role="timer">([\s\S]*?)<\/span>/), timer: left.match(/class="ck-clock"[^>]*aria-label="([^"]*)"/)?.[1] ?? null,
    eyebrow: pick(left, /<p class="ck-eyebrow">([\s\S]*?)<\/p>/), number: pick(left, /<strong aria-hidden="true">([\s\S]*?)<\/strong>/),
    of: pick(left, /<div class="ck-of">([\s\S]*?)(?:<div|<\/div>)/), bar: left.match(/<i style="width:([\d.]+)%"/)?.[1] ?? null,
    instruction: pick(left, /<h1 class="ck-instruction"[^>]*>([\s\S]*?)<\/h1>/), notes: [...left.matchAll(/<ul class="ck-notes"[\s\S]*?<\/ul>/g)].flatMap((m) => [...m[0].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((li) => text(li[1]))),
    meta: [...(left.match(/<div class="ck-meta">[\s\S]*?<\/div>/)?.[0] ?? "").matchAll(/<span[^>]*>([\s\S]*?)<\/span>/g)].map((m) => text(m[1])),
    cue: { kind: cueHtml.match(/data-kind="([^"]*)"/)?.[1] ?? null, title: pick(cueHtml, /<b>([\s\S]*?)<\/b>/), text: pick(cueHtml, /<\/b><span>([\s\S]*?)<\/span>/), button: pick(cueHtml, /<button(?![^>]*ck-cue-also)[^>]*>([\s\S]*?)<\/button>/), ...alsos(cueHtml) },
    ...(measureRow(left) ? { measure: measureRow(left) } : {}),
    primary: pick(actions, /<button type="button" class="ck-primary"[^>]*>([\s\S]*?)<\/button>/), primaryOff: /class="ck-primary"[^>]*disabled=""/.test(actions), minusOff: off("Correct count down"), plusOff: off("Correct count up"),
    footnote: pick(left, /<div class="ck-footnote">([\s\S]*?)(?:<aside|$)/),
  };
}
/** The ⋯ menu's lines, in order, with those that are off marked. */
export function menuLines(html) {
  const menu = html.match(/<div class="craft-menu">[\s\S]*?<\/dialog>/)?.[0] ?? "";
  return [...menu.matchAll(/<(?:button|a)[^>]*class="craft-menu-item ck-line"[^>]*>([\s\S]*?)<\/(?:button|a)>/g)].map((m) => text(m[1].replace(/<small>[\s\S]*?<\/small>/, "")));
}
