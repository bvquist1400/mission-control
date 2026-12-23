// Craft slice 4: views with measured sections, built by the app's own buildCraftView from small descriptions, and a read of
// every string the counter's files can put on the screen (rule 11's retired words).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const { buildCraftView } = await import("../../../src/lib/craft.ts");

export const piece = (name, rows, row_word = "row") => ({ name, rows, row_word });
export const section = (on, name, from, to, extra = {}) => ({ piece: on, name, from, to, extra });

const AT = "2026-12-19T18:00:00Z";

/**
 * pieces/sections as above; `done`: rows ticked on each piece; `active`: the piece on the screen (else the first);
 * `words(row, piece)`; `plain`: steps after a row; `sessions`, `frogs`, `notes` on rows.
 */
export function measuredView({ craft = "knit", pieces, sections, done = {}, active, words, plain = [], sessions = [], frogs = [], notes = [] }) {
  const partId = (name) => `part-${pieces.findIndex((p) => p.name === name)}`;
  const parts = pieces.map((p, i) => ({ id: `part-${i}`, name: p.name, total_rows: p.rows, row_word: p.row_word, sort_order: i, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 40, row_numbering: "straight" }));
  const segmentId = (s) => `seg-${sections.indexOf(s)}`;
  const reachedOn = (name) => sections.find((s) => s.piece === name && s.extra.kind === "measured" && s.extra.reached_at);
  const segments = sections.map((s, i) => ({ id: segmentId(s), part_id: partId(s.piece), task_id: `task-${i}`, name: s.name, from_row: s.from, to_row: s.to, sort_order: i, close_check: false,
    kind: "fixed", reached_at: null, reached_count: null, estimate_repeats: null, repeat_rows: 1, row_word: pieces.find((p) => p.name === s.piece).row_word, measure_text: null,
    ...s.extra, match: undefined, match_segment_id: s.extra.match ? segmentId(reachedOn(s.extra.match)) : null }));
  const items = pieces.flatMap((p) => sections.filter((s) => s.piece === p.name).flatMap((s) => {
    // An open measured section holds only the rows knitted so far.
    const last = s.extra.kind === "measured" ? (s.extra.reached_at ? s.to : Math.min(s.to, done[p.name] ?? 0)) : s.to;
    return Array.from({ length: Math.max(0, last - s.from + 1) }, (_, k) => {
      const row = s.from + k, is_done = row <= (done[p.name] ?? 0);
      return { id: `${partId(p.name)}-r${row}`, task_id: `task-${sections.indexOf(s)}`, craft_part_id: partId(p.name), craft_row: row, text: words ? words(row, p.name) : `${p.row_word === "round" ? "Rnd" : "Row"} ${row} · knit`,
        is_done, completed_at: is_done ? "2026-12-10T23:00:00Z" : null, sort_order: row * 2, unit_count: null, work_type: null };
    });
  }));
  const plain_items = plain.map((p, i) => ({ id: `plain-${i}`, task_id: items.find((item) => item.craft_part_id === partId(p.after[0]) && item.craft_row === p.after[1]).task_id, text: p.text, is_done: false, sort_order: p.after[1] * 2 + 1 }));
  const on = active ?? pieces[0].name;
  const current = sections.find((s) => s.piece === on && (s.extra.kind === "measured" ? !s.extra.reached_at : s.to > (done[on] ?? 0)) && s.from <= (done[on] ?? 0) + 1);
  let facts = null;
  if (current) {
    const rows = (done[on] ?? 0) - current.from + 1, segment = segments[sections.indexOf(current)], rr = segment.repeat_rows;
    const from = segment.match_segment_id ? segments.find((s) => s.id === segment.match_segment_id) : null;
    facts = { part_id: partId(on), position: { section_key: `s:${segment.id}`, done: Math.max(0, rows), current_row: (done[on] ?? 0) + 1, finished: false }, open: segment.kind === "measured",
      sections: [{ section_key: `s:${segment.id}`, segment_id: segment.id, task_id: segment.task_id, name: segment.name, kind: segment.kind, row_word: segment.row_word, flat: false, side: null,
        rows: segment.to_row - segment.from_row + 1, done: rows, repeats: Math.floor(rows / rr), repeat_rows: rr, row_in_repeat: (rows % rr) + 1, line: null, stitches: null, start_stitches: null, shaping: null,
        measure: segment.kind === "measured" ? { text: segment.measure_text, amount: null, unit: null, estimate: segment.estimate_repeats, so_far: null } : null,
        reached_at: null, reached_count: null, open: segment.kind === "measured", past_estimate: false,
        match: from ? { segment_id: from.id, part_id: from.part_id, part_name: parts.find((p) => p.id === from.part_id).name, name: from.name, reached_count: from.reached_count } : null,
        current: true, sort_order: segment.sort_order, from_row: segment.from_row, to_row: segment.to_row, numbering: "counted" }] };
  }
  const linked = sessions.flatMap((s) => s.rows[1].map((row) => ({ session_id: s.id, checklist_item_id: `${partId(s.rows[0])}-r${row}`, in_progress: false })));
  return buildCraftView({
    project: { id: "project", name: "Made-up", tags: [] }, craft_project: { craft, gear: null, active_part_id: partId(on) },
    parts, items, segments, task_titles: segments.map((s) => ({ id: s.task_id, title: s.name })), plain_items,
    sessions: sessions.map((s) => ({ id: s.id, session_date: "2026-12-19", created_at: AT, minutes: 12, note: null, exclude_from_stats: false, started_at: null, ended_at: null, updated_at: AT })),
    session_items: linked, sitting_details: [], timer: null, server_now: AT, sections: facts,
    frogs: frogs.map((f, i) => ({ id: `frog-${i}`, part_id: partId(f.piece), from_row: f.from, to_row: f.to, note: null, session_ids: [], created_at: AT })),
    notes: notes.map((n, i) => ({ id: `note-${i}`, part_id: partId(n.piece), row: n.row, text: n.text, created_at: AT, session_id: null })),
  });
}

/** The files whose words reach the counter and the sheets and messages it opens. */
export const COUNTER_FILES = [
  "components/craft/CraftScreen.tsx", "components/craft/CraftCounter.tsx", "components/craft/CraftSheets.tsx", "components/craft/CraftDetails.tsx", "components/craft/CraftChrome.tsx",
  "components/craft/CraftScreenMenu.tsx", "components/craft/CraftYarnTools.tsx", "components/craft/CraftBreakTime.tsx", "components/craft/CraftAdjustTime.tsx", "components/craft/CraftRavelry.tsx", "components/craft/CraftGear.tsx",
  "lib/craft.ts", "lib/craft/counter-view.ts", "lib/craft/pattern-view.ts", "lib/craft/last-change.ts", "lib/craft/measured.ts", "lib/craft/actions.ts", "lib/craft/write-service.ts", "lib/craft/check-first.ts", "lib/craft/reset.ts", "lib/craft/gear-service.ts", "lib/craft/counter.ts", "lib/craft/adjust-time.ts",
];

/** Kind names and error texts a person never reads: single tokens, class names, request checks. */
const NOT_READ = [/^craft-[\w -]+$/, /must be|is required|cannot contain|can be at most|must list|key was already used|^Craft project or part not found$|^Sitting not found in this project$/];

/** Every sentence (a string with a space, or JSX text) in COUNTER_FILES that matches `re`. */
export function scanStrings(re) {
  const out = [];
  for (const file of COUNTER_FILES) {
    const path = fileURLToPath(new URL(`../../../src/${file}`, import.meta.url));
    const src = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ES2022, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    let inside = null;
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isLiteralTypeNode(node)) return;
      if (ts.isFunctionDeclaration(node) && node.name && node.parent === src) inside = node.name.text;
      const read = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node);
      const text = read ? node.text.trim().replace(/\s+/g, " ") : "";
      if (read && re.test(text) && (/\s/.test(text) || ts.isJsxText(node) || /^[A-Z][a-z]+…?$/.test(text)) && !NOT_READ.some((skip) => skip.test(text))) {
        out.push({ at: `${file}:${src.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, fn: inside, text });
      }
      ts.forEachChild(node, visit);
    };
    visit(src);
  }
  return out;
}
