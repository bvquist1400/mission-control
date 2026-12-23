#!/usr/bin/env node
// Craft slice 1 (migration 084) on a disposable LOCAL stack: structure, measurement and safe counting. The draft's
// "Tests that would prove it" plus the slice 1 prompt's additions, as named tests. Fake data only (no live ids).
// Each test fails on 8e8e878 (no 084 functions or columns) and passes with 084.
import { put087Back, take087Off } from "./fixtures/craft/slice4-087.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  psql, lit, test, finish, user, dropUsers, rpc, rpcError, age, tapKey, pos, next, nexts, correct, convert, seedMittens, seedPiece,
  snapshot, shown, sittings, numbersOf, textsOf, doneIn, sitting, CHECK,
} from "./fixtures/craft/slice1.mjs";

const root = new URL("../", import.meta.url);
const sections = (who, partId) => rpc(who, "craft_sections", { p_part_id: partId });
const facts = (who, segId, done = null) => rpc(who, "craft_section_facts", { p_segment_id: segId, p_done: done });
const segOf = (s, segId) => s.sections.find((x) => x.segment_id === segId);
const placeOf = async (who, partId) => {
  const s = await sections(who, partId);
  const cur = s.sections.find((x) => x.current);
  return { name: cur?.name, n: s.position.done + 1, of: cur?.kind === "measured" ? null : cur?.rows, done: s.position.done, kind: s.position.kind, position: s.position };
};

let a;
try {
  a = await user();

  // ── The README acceptance test ───────────────────────────────────────────
  await test("README acceptance: Hand 20 → Mark reached (count stays 20, Top decreases Round 1 of 6, no words or sittings change); Undo → 20; past the estimate → 27; Fix count 35 changes only the hand; Match is reference only; a fixed hat shows no measured fields; a flat scarf shows the side; each project resumes at its own place", async () => {
    const m = seedMittens(a.id);
    sitting(a.id, m.projectId, m.m1, m.handRows.slice(0, 15), { fromRow: 27, toRow: 42 });
    await convert(a, m.projectId, [m.segs.hand]);
    await nexts(a, m.projectId, m.m1, 5);
    assert.deepEqual(await placeOf(a, m.m1).then((p) => [p.name, p.n, p.done]), ["Hand", 21, 20]);
    const before = shown(m.projectId, `i.id <> '${m.items.check}'`), sit = sittings(m.projectId);
    const r = await rpc(a, "craft_mark_reached", { p_part_id: m.m1, p_segment_id: m.segs.hand });
    assert.equal(r.status, "ok", JSON.stringify(r));
    assert.equal(r.reached_count, 20, "the count stays 20");
    const p = await placeOf(a, m.m1);
    assert.deepEqual([p.name, p.n, p.of], ["Top decreases", 1, 6], "Top decreases Round 1 of 6");
    assert.equal(shown(m.projectId, `i.id <> '${m.items.check}'`), before, "no row's words, tick or order changed (the Check step aside)");
    assert.equal(psql(`SELECT is_done FROM task_checklist_items WHERE id='${m.items.check}';`), "t", "the measuring step is ticked");
    assert.equal(sittings(m.projectId), sit, "no sitting changed");
    const u = await rpc(a, "craft_unreach", { p_change_id: r.change_id });
    assert.equal(u.status, "ok", JSON.stringify(u));
    assert.deepEqual(await placeOf(a, m.m1).then((x) => [x.name, x.done]), ["Hand", 20], "Undo → back to 20");
    assert.equal(psql(`SELECT is_done FROM task_checklist_items WHERE id='${m.items.check}';`), "f");
    await nexts(a, m.projectId, m.m1, 7);
    const f27 = await facts(a, m.segs.hand);
    assert.deepEqual([f27.done, f27.open, f27.past_estimate], [27, true, true], "past the estimate → 27, still open");
    const otherSections = shown(m.projectId, `NOT (i.task_id = '${m.tasks.hand}')`);
    const fix = await correct(a, m.m1, 35);
    assert.equal(fix.status, "ok", JSON.stringify(fix));
    assert.equal(doneIn(m.m1, m.segs.hand), 35, "Fix count 35");
    assert.equal(shown(m.projectId, `NOT (i.task_id = '${m.tasks.hand}')`), otherSections, "Fix count changed only the hand");
    const m2 = snapshot(m.projectId, `i.craft_part_id = '${m.m2}'`);
    const match = await rpc(a, "craft_match", { p_segment_id: m.segs.hand2, p_match_segment_id: m.segs.hand });
    assert.equal(match.status, "ok", JSON.stringify(match));
    assert.equal(match.match.name, "Hand");
    assert.equal(snapshot(m.projectId, `i.craft_part_id = '${m.m2}'`), m2, "Match: Mitten 2 byte-identical");
    assert.equal(doneIn(m.m2, m.segs.hand2), 0, "Match never records knitting");
    // A fixed hat, a flat scarf, each project at its own place.
    const hat = seedPiece(a.id, { name: "Fake Hat", sections: [{ name: "Brim", word: "round", rows: Array.from({ length: 8 }, (_, i) => `Rnd ${i + 1} · k2, p2`), ticked: 3 }] });
    const hs = await sections(a, hat.part);
    assert.deepEqual([hs.sections[0].kind, hs.sections[0].measure, hs.sections[0].shaping, hs.sections[0].line, hs.sections[0].side], ["fixed", null, null, null, null], "a fixed hat: no measured fields");
    const scarf = seedPiece(a.id, { name: "Fake Scarf", sections: [{ name: "Body", word: "row", rows: Array.from({ length: 10 }, (_, i) => `Row ${i + 1} · k1, p1`), ticked: 3 }] });
    const ss = await sections(a, scarf.part);
    assert.equal(ss.sections[0].flat, true);
    assert.equal(ss.sections[0].side, "ws", "the flat scarf's 4th row is a wrong-side row");
    assert.deepEqual([(await pos(a, m.m1)).done, (await pos(a, hat.part)).done, (await pos(a, scarf.part)).done], [35, 3, 3], "each project resumes at its own place");
  });

  // ── Whole stretch (Astra 2) ──────────────────────────────────────────────
  await test("Whole stretch: 16 plain + 5 est. + Check, 15 knitted: the preview lists exactly rounds 16–21 (1 plain, 5 est.); after commit the hand shows 15 open, Top decreases unchanged, no sitting changed", async () => {
    const m = seedMittens(a.id);
    sitting(a.id, m.projectId, m.m1, m.handRows.slice(0, 15), { fromRow: 27, toRow: 42 });
    const plan = await rpc(a, "craft_convert_preview", { p_project_id: m.projectId });
    const hand = plan.sections.find((x) => x.segment_id === m.segs.hand);
    assert.deepEqual(hand.removed.map((r) => r.n), [16, 17, 18, 19, 20, 21]);
    assert.deepEqual([hand.removed_plain, hand.removed_est, hand.knitted, hand.estimate], [1, 5, 15, 21]);
    assert.equal(hand.summary, `Mitten 1 · Hand: 15 rounds knitted become 15 repeats completed. Rounds 16–21 (1 plain, 5 marked est.) are no longer listed; their words are kept. '${CHECK}' becomes the measurement.`);
    assert.deepEqual(plan.sections.filter((x) => x.offered).map((x) => `${x.part_name}/${x.name}`).sort(), ["Mitten 1/Hand", "Mitten 2/Hand", "Mitten 3/Hand"]);
    const top = shown(m.projectId, `i.task_id = '${m.tasks.top}'`), sit = sittings(m.projectId), topNums = numbersOf(m.m1, m.segs.top);
    const out = await rpc(a, "craft_convert", { p_project_id: m.projectId, p_choices: [{ part_id: m.m1, key: hand.key, fingerprint: hand.fingerprint }] });
    assert.equal(out.status, "ok", JSON.stringify(out).slice(0, 400));
    const s = await sections(a, m.m1);
    const h = segOf(s, m.segs.hand);
    assert.deepEqual([h.kind, h.done, h.open, h.measure.text, h.measure.amount, h.measure.unit, h.measure.estimate], ["measured", 15, true, "hand 3 in above the thumb gap?", 3, "in", 21]);
    assert.deepEqual(h.lines.map((l) => l.words), ["knit"], "one repeat line with the stretch's words");
    assert.deepEqual([s.position.section_key, s.position.done, s.position.virtual], [`s:${m.segs.hand}`, 15, true], "the hand shows 15, open");
    assert.equal(shown(m.projectId, `i.task_id = '${m.tasks.top}'`), top, "Top decreases unchanged");
    assert.equal(numbersOf(m.m1, m.segs.top), topNums, "Top decreases still reads 1–6");
    assert.equal(sittings(m.projectId), sit, "no sitting changed");
    assert.equal(psql(`SELECT count(*) FROM task_checklist_items WHERE id IN ('${m.handRows.slice(15).join("','")}');`), "0", "rounds 16–21 no longer listed");
    assert.equal(psql(`SELECT jsonb_array_length(removed_rows) FROM craft_conversions WHERE segment_id='${m.segs.hand}';`), "6", "their words are kept");
    assert.equal(psql(`SELECT is_done FROM task_checklist_items WHERE id='${m.items.check}';`), "f", "the measuring step stays, unticked");
  });

  await test("Whole stretch: a round with different words stops the stretch and is named; the interim Reached it here still passes and its Undo restores all six", async () => {
    const m = seedMittens(a.id, { oddWordsAt: 10 });
    const plan = await rpc(a, "craft_convert_preview", { p_project_id: m.projectId });
    const hand = plan.sections.find((x) => x.segment_id === m.segs.hand);
    assert.deepEqual([hand.stop.reason, hand.stop.n, hand.stop.text], ["words", 10, "Rnd 10 · knit, place marker"]);
    assert.equal(hand.first_row, 38, "the stretch starts after the odd round");
    assert.equal(hand.split, true);
    // 083's Mark reached (the interim), unchanged by 084.
    const m2 = seedMittens(a.id);
    const p = await rpc(a, "craft_reach_preview", { p_part_id: m2.m1 });
    assert.deepEqual(p.rows.map((r) => r.n), [16, 17, 18, 19, 20, 21]);
    const r = await rpc(a, "craft_reach", { p_part_id: m2.m1, p_fingerprint: p.fingerprint });
    assert.equal(r.status, "ok", JSON.stringify(r).slice(0, 300));
    const u = await rpc(a, "craft_reach_undo", { p_change_id: r.change_id });
    assert.equal(u.status, "ok", JSON.stringify(u).slice(0, 300));
    assert.equal(psql(`SELECT count(*) FROM task_checklist_items WHERE id IN ('${m2.handRows.slice(15).join("','")}');`), "6", "Undo restores all six");
  });

  await test("Whole stretch: narrowing splits the section (the rows before keep its id); widening stops at a row finished in a sitting; a commit after another screen's change is refused whole (stale) and nothing is half-applied", async () => {
    const m = seedMittens(a.id);
    const narrow = await convert(a, m.projectId, [m.segs.hand], { [`s:${m.segs.hand}`]: 40 });
    const conv = narrow.out.converted[0];
    assert.notEqual(conv.segment_id, m.segs.hand, "the measured part is a new section");
    assert.equal(psql(`SELECT kind || '/' || from_row || '-' || to_row FROM craft_segments WHERE id='${m.segs.hand}';`), "fixed/28-39", "the rows before keep the section's id");
    assert.equal(psql(`SELECT kind FROM craft_segments WHERE id='${conv.segment_id}';`), "measured");
    // Stale: two sections chosen, one changed after the preview → neither converts.
    const m2 = seedMittens(a.id);
    const plan = await rpc(a, "craft_convert_preview", { p_project_id: m2.projectId });
    const pick = (seg) => { const s = plan.sections.find((x) => x.segment_id === seg); return { part_id: s.part_id, key: s.key, fingerprint: s.fingerprint }; };
    psql(`UPDATE task_checklist_items SET text = 'Rnd 3 · knit' || chr(32) WHERE id = '${m2.items["m2:3"]}';`);
    const before = snapshot(m2.projectId);
    const out = await rpc(a, "craft_convert", { p_project_id: m2.projectId, p_choices: [pick(m2.segs.hand), pick(m2.segs.hand2)] });
    assert.equal(out.status, "stale");
    assert.equal(snapshot(m2.projectId), before, "nothing half-applied");
    assert.equal(psql(`SELECT count(*) FROM craft_segments WHERE part_id IN ('${m2.m1}','${m2.m2}') AND kind = 'measured';`), "0");
    // A row finished in a sitting but unticked can't be moved: the stretch stops there.
    const m3 = seedMittens(a.id);
    sitting(a.id, m3.projectId, m3.m1, [m3.handRows[17]]);
    const p3 = await rpc(a, "craft_convert_preview", { p_project_id: m3.projectId });
    const h3 = p3.sections.find((x) => x.segment_id === m3.segs.hand);
    assert.deepEqual([h3.stop.reason, h3.stop.n], ["in_sitting", 18]);
  });

  // ── Switch back (Astra 1, r2) ────────────────────────────────────────────
  await test("Switch back: convert at 20 (estimate 26), knit to 24, a note on 23, a rip-back of 22–23 re-knit; Switch back keeps rounds 1–24 ticked with the same sittings, note and rip-back, lists 25–26 (est.), then the Check; past the estimate (30) lists nothing and the Check comes after 30", async () => {
    const m = seedMittens(a.id, { handRows: 26, handPlain: 20, handTicked: 20 });
    sitting(a.id, m.projectId, m.m1, m.handRows.slice(0, 20), { fromRow: 27, toRow: 47 });
    await convert(a, m.projectId, [m.segs.hand]);
    assert.equal(psql(`SELECT estimate_repeats FROM craft_segments WHERE id='${m.segs.hand}';`), "26");
    await nexts(a, m.projectId, m.m1, 4);
    const rowOf = (n) => psql(`SELECT craft_row FROM craft_counter_rows('${a.id}', '${m.m1}') WHERE section_key = 's:${m.segs.hand}' AND n = ${n};`);
    psql(`INSERT INTO craft_notes (user_id, project_id, part_id, row, text) VALUES ('${a.id}','${m.projectId}','${m.m1}',${rowOf(23)},'tight round');
INSERT INTO craft_frogs (user_id, part_id, from_row, to_row, session_ids) VALUES ('${a.id}','${m.m1}',${rowOf(22)},${rowOf(23)},'{}');`);
    assert.equal((await correct(a, m.m1, 21)).status, "ok");
    age(m.projectId);
    await nexts(a, m.projectId, m.m1, 3);
    const knitted = psql(`SELECT string_agg(id || ':' || text || ':' || is_done, ',' ORDER BY craft_row) FROM task_checklist_items WHERE task_id='${m.tasks.hand}' AND craft_part_id IS NOT NULL;`);
    const sit = sittings(m.projectId), notes = psql(`SELECT md5(string_agg(to_jsonb(n)::text, ',')) FROM craft_notes n WHERE project_id='${m.projectId}';`), frogs = psql(`SELECT md5(string_agg(to_jsonb(f)::text, ',')) FROM craft_frogs f WHERE part_id='${m.m1}';`);
    const plan = await rpc(a, "craft_switch_back_preview", { p_project_id: m.projectId });
    assert.equal(plan.offered, true);
    assert.deepEqual(plan.sections[0].add.map((x) => x.text), ["Rnd 25 (est.) · knit", "Rnd 26 (est.) · knit"]);
    const out = await rpc(a, "craft_switch_back", { p_project_id: m.projectId, p_fingerprint: plan.fingerprint });
    assert.equal(out.status, "ok", JSON.stringify(out).slice(0, 300));
    const rows = psql(`SELECT string_agg(text || ':' || is_done, ',' ORDER BY craft_row) FROM task_checklist_items WHERE task_id='${m.tasks.hand}' AND craft_part_id IS NOT NULL;`).split(",");
    assert.equal(rows.length, 26);
    assert.deepEqual(rows.slice(0, 24).every((r) => r.endsWith(":true")), true, "rounds 1–24 ticked");
    assert.deepEqual(rows.slice(24), ["Rnd 25 (est.) · knit:false", "Rnd 26 (est.) · knit:false"]);
    assert.equal(psql(`SELECT string_agg(id || ':' || text || ':' || is_done, ',' ORDER BY craft_row) FROM task_checklist_items WHERE task_id='${m.tasks.hand}' AND craft_part_id IS NOT NULL AND is_done;`), knitted, "every knitted round exactly as it was");
    assert.equal(sittings(m.projectId), sit, "the same sittings");
    assert.equal(psql(`SELECT md5(string_agg(to_jsonb(n)::text, ',')) FROM craft_notes n WHERE project_id='${m.projectId}';`), notes, "the note");
    assert.equal(psql(`SELECT md5(string_agg(to_jsonb(f)::text, ',')) FROM craft_frogs f WHERE part_id='${m.m1}';`), frogs, "the rip-back record");
    const order = psql(`SELECT string_agg(CASE WHEN id = '${m.items.check}' THEN 'CHECK' ELSE coalesce(craft_row::text, 'x') END, ',' ORDER BY sort_order, id) FROM task_checklist_items WHERE task_id='${m.tasks.hand}';`).split(",");
    assert.ok(order.indexOf("CHECK") > order.indexOf(String(psql(`SELECT max(craft_row) FROM task_checklist_items WHERE task_id='${m.tasks.hand}' AND craft_part_id IS NOT NULL;`))), "then the Check step");
    assert.equal(psql(`SELECT kind FROM craft_segments WHERE id='${m.segs.hand}';`), "fixed");
    // Past the estimate.
    const p = seedMittens(a.id, { handRows: 26, handPlain: 20, handTicked: 20 });
    await convert(a, p.projectId, [p.segs.hand]);
    await nexts(a, p.projectId, p.m1, 10);
    const plan2 = await rpc(a, "craft_switch_back_preview", { p_project_id: p.projectId });
    assert.deepEqual(plan2.sections[0].add, [], "no guessed rounds past the estimate");
    await rpc(a, "craft_switch_back", { p_project_id: p.projectId, p_fingerprint: plan2.fingerprint });
    const ord = psql(`SELECT string_agg(CASE WHEN id = '${p.items.check}' THEN 'CHECK' WHEN craft_part_id IS NULL THEN 'step' ELSE 'r' END, ',' ORDER BY sort_order, id) FROM task_checklist_items WHERE task_id='${p.tasks.hand}';`);
    assert.equal(ord, `${Array(30).fill("r").join(",")},CHECK,step`, "30 rounds, then the Check");
  });

  await test("Switch back after Mark reached: hand reached at 20, 2 Top decreases knitted; Switch back lists no hand rounds, the hand's Check stays ticked, the place is Top decreases Round 3 of 6 and nothing changes; with every converted section completed it isn't offered", async () => {
    const m = seedMittens(a.id);
    await convert(a, m.projectId, [m.segs.hand, m.segs.hand2]);
    await nexts(a, m.projectId, m.m1, 5);
    assert.equal((await rpc(a, "craft_mark_reached", { p_part_id: m.m1, p_segment_id: m.segs.hand })).status, "ok");
    await nexts(a, m.projectId, m.m1, 2);
    const m1 = snapshot(m.projectId, `i.craft_part_id = '${m.m1}' OR i.id = '${m.items.check}'`), sit = sittings(m.projectId);
    const plan = await rpc(a, "craft_switch_back_preview", { p_project_id: m.projectId });
    assert.deepEqual(plan.sections.map((x) => x.part_name), ["Mitten 2"], "only the open section");
    assert.deepEqual(plan.completed.map((x) => [x.part_name, x.reached_count]), [["Mitten 1", 20]]);
    const out = await rpc(a, "craft_switch_back", { p_project_id: m.projectId, p_fingerprint: plan.fingerprint });
    assert.equal(out.status, "ok");
    assert.equal(snapshot(m.projectId, `i.craft_part_id = '${m.m1}' OR i.id = '${m.items.check}'`), m1, "every Mitten 1 row and tick unchanged; its Check ticked");
    assert.equal(sittings(m.projectId), sit);
    const p = await placeOf(a, m.m1);
    assert.deepEqual([p.name, p.n, p.of], ["Top decreases", 3, 6]);
    const solo = seedMittens(a.id);
    await convert(a, solo.projectId, [solo.segs.hand]);
    await nexts(a, solo.projectId, solo.m1, 5);
    await rpc(a, "craft_mark_reached", { p_part_id: solo.m1, p_segment_id: solo.segs.hand });
    const none = await rpc(a, "craft_switch_back_preview", { p_project_id: solo.projectId });
    assert.deepEqual([none.offered, none.reason], [false, "all_completed"]);
    assert.equal((await rpc(a, "craft_switch_back", { p_project_id: solo.projectId, p_fingerprint: none.fingerprint })).status, "refused");
  });

  await test("Switch back: Undo only while the listed rounds are untouched", async () => {
    const m = seedMittens(a.id, { handRows: 26, handPlain: 20, handTicked: 20 });
    await convert(a, m.projectId, [m.segs.hand]);
    const plan = await rpc(a, "craft_switch_back_preview", { p_project_id: m.projectId });
    const out = await rpc(a, "craft_switch_back", { p_project_id: m.projectId, p_fingerprint: plan.fingerprint });
    const change = out.switched[0].change_id;
    const listed = psql(`SELECT id FROM task_checklist_items WHERE task_id='${m.tasks.hand}' AND text = 'Rnd 21 (est.) · knit';`);
    psql(`UPDATE task_checklist_items SET is_done = true WHERE id = '${listed}';`);
    assert.deepEqual([(await rpc(a, "craft_switch_back_undo", { p_change_id: change })).reason], ["rows_touched"]);
    psql(`UPDATE task_checklist_items SET is_done = false WHERE id = '${listed}';`);
    const u = await rpc(a, "craft_switch_back_undo", { p_change_id: change });
    assert.equal(u.status, "ok", JSON.stringify(u));
    assert.equal(psql(`SELECT kind FROM craft_segments WHERE id='${m.segs.hand}';`), "measured");
    assert.equal(doneIn(m.m1, m.segs.hand), 20);
  });

  // ── Numbering (Astra 3) and follow-up 1 ──────────────────────────────────
  await test("Numbering: a 'straight' piece with damaged Top decreases \"Rnd 50–55\" shows 1–6; the label check lists exactly 6 changes, commit changes words only, Undo restores; a 'label' piece keeps its pattern numbers through conversion; pattern numbers on a section with gaps are refused", async () => {
    const m = seedMittens(a.id);
    assert.equal(numbersOf(m.m1, m.segs.top), "1,2,3,4,5,6");
    const plan = await rpc(a, "craft_relabel_preview", { p_project_id: m.projectId });
    const top = plan.sections.find((x) => x.segment_id === m.segs.top);
    assert.equal(top.fix.changes.length, 6, "exactly 6 changes");
    const ticks = psql(`SELECT string_agg(id || ':' || is_done || ':' || craft_row || ':' || sort_order, ',' ORDER BY id) FROM task_checklist_items WHERE task_id='${m.tasks.top}';`);
    const fix = await rpc(a, "craft_relabel", { p_project_id: m.projectId, p_choices: [{ part_id: m.m1, key: top.key, action: "fix", fingerprint: top.fingerprint }] });
    assert.equal(fix.status, "ok", JSON.stringify(fix).slice(0, 300));
    assert.equal(textsOf(m.topRows), "Rnd 1 · k2tog around the markers|Rnd 2 · k2tog around the markers|Rnd 3 · k2tog around the markers|Rnd 4 · k2tog around the markers|Rnd 5 · k2tog around the markers|Rnd 6 · k2tog around the markers");
    assert.equal(psql(`SELECT string_agg(id || ':' || is_done || ':' || craft_row || ':' || sort_order, ',' ORDER BY id) FROM task_checklist_items WHERE task_id='${m.tasks.top}';`), ticks, "words only");
    assert.equal((await rpc(a, "craft_relabel_undo", { p_change_id: fix.changes[0].change_id })).status, "ok");
    assert.equal(textsOf(m.topRows).split("|")[0], "Rnd 50 · k2tog around the markers", "Undo restores");
    // A 'label' piece keeps pattern numbers through conversion and Next.
    const before = numbersOf(m.m3, m.segs.gus3);
    await convert(a, m.projectId, [m.segs.hand3]);
    assert.equal(numbersOf(m.m3, m.segs.gus3), before);
    assert.equal(numbersOf(m.m3, m.segs.hand3), "18,19");
    await next(a, m.projectId, m.m3);
    assert.equal(numbersOf(m.m3, m.segs.hand3), "18,19,20");
    assert.equal(psql(`SELECT text FROM task_checklist_items WHERE craft_part_id='${m.m3}' ORDER BY craft_row DESC LIMIT 1;`), "Rnd 20 · knit", "the new round carries its pattern number");
    // Gaps: a 'label' piece whose other section skips a number can't be converted with its numbers kept.
    const g = seedMittens(a.id);
    psql(`DELETE FROM task_checklist_items WHERE id = '${g.items["m3:10"]}';`);
    const gp = await rpc(a, "craft_convert_preview", { p_project_id: g.projectId });
    const gh = gp.sections.find((x) => x.segment_id === g.segs.hand3);
    assert.deepEqual([gh.offered, gh.reason], [false, "pattern_gaps"]);
  });

  await test("Follow-up 1: new rows are numbered by the section: a counted section after 6 rows adds \"Rnd 7\", \"Rnd 8\"; a section kept at pattern start 50 (\"Rnd 50–55\") adds \"Rnd 56\", \"Rnd 57\"", async () => {
    const m = seedMittens(a.id);
    const r = await rpc(a, "craft_set_total", { p_part_id: m.m1, p_total: 56, p_expected_total: 54, p_text: "k2tog around the markers" });
    assert.equal(r.status, "ok", JSON.stringify(r).slice(0, 300));
    assert.equal(psql(`SELECT string_agg(text, '|' ORDER BY craft_row) FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND craft_row > 54;`), "Rnd 7 · k2tog around the markers|Rnd 8 · k2tog around the markers");
    const p = seedMittens(a.id);
    const plan = await rpc(a, "craft_relabel_preview", { p_project_id: p.projectId });
    const top = plan.sections.find((x) => x.segment_id === p.segs.top);
    assert.equal((await rpc(a, "craft_relabel", { p_project_id: p.projectId, p_choices: [{ part_id: p.m1, key: top.key, action: "keep", fingerprint: top.fingerprint }] })).status, "ok");
    assert.equal(numbersOf(p.m1, p.segs.top), "50,51,52,53,54,55");
    const r2 = await rpc(a, "craft_set_total", { p_part_id: p.m1, p_total: 56, p_expected_total: 54, p_text: "k2tog around the markers" });
    assert.equal(r2.status, "ok");
    assert.equal(psql(`SELECT string_agg(text, '|' ORDER BY craft_row) FROM task_checklist_items WHERE craft_part_id='${p.m1}' AND craft_row > 54;`), "Rnd 56 · k2tog around the markers|Rnd 57 · k2tog around the markers");
    assert.equal(numbersOf(p.m1, p.segs.top), "50,51,52,53,54,55,56,57");
    assert.equal((await rpc(a, "craft_set_total", { p_part_id: p.m1, p_total: 50, p_expected_total: 56 })).reason, "lowering_retired", "still never lowers");
  });

  await test("Follow-up 2: Undo of a raise takes back exactly its rows; refused once a new row is ticked, sat or edited, refused stale from a second screen, and refused after a later change", async () => {
    const raise = async () => {
      const m = seedMittens(a.id);
      const r = await rpc(a, "craft_set_total", { p_part_id: m.m1, p_total: 56, p_expected_total: 54 });
      return { m, change: r.change_id, added: psql(`SELECT string_agg(id::text, ',' ORDER BY craft_row) FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND craft_row > 54;`).split(",") };
    };
    const ok = await raise();
    const before = snapshot(ok.m.projectId, `NOT (i.id IN ('${ok.added.join("','")}'))`);
    const pv = await rpc(a, "craft_raise_undo_preview", { p_change_id: ok.change });
    assert.equal(pv.offered, true);
    const u = await rpc(a, "craft_raise_undo", { p_change_id: ok.change, p_fingerprint: pv.fingerprint });
    assert.equal(u.status, "ok", JSON.stringify(u));
    assert.equal(psql(`SELECT total_rows FROM craft_parts WHERE id='${ok.m.m1}';`), "54");
    assert.equal(snapshot(ok.m.projectId), before, "exactly its rows go");
    assert.equal((await rpc(a, "craft_raise_undo_preview", { p_change_id: ok.change })).reason, "already_undone");
    for (const [why, touch] of [
      ["ticked", (x) => psql(`UPDATE task_checklist_items SET is_done = true WHERE id='${x.added[0]}';`)],
      ["sat", (x) => sitting(a.id, x.m.projectId, x.m.m1, [x.added[1]])],
      ["edited", (x) => psql(`UPDATE task_checklist_items SET text = 'Rnd 8 · k2tog, then k' WHERE id='${x.added[1]}';`)],
    ]) {
      const x = await raise();
      touch(x);
      const p = await rpc(a, "craft_raise_undo_preview", { p_change_id: x.change });
      assert.deepEqual([p.offered, p.reason], [false, why]);
      assert.equal((await rpc(a, "craft_raise_undo", { p_change_id: x.change, p_fingerprint: p.fingerprint })).reason, why);
    }
    const second = await raise();
    const sp = await rpc(a, "craft_raise_undo_preview", { p_change_id: second.change });
    assert.equal((await rpc(a, "craft_set_total", { p_part_id: second.m.m1, p_total: 57, p_expected_total: 56 })).status, "ok");
    assert.equal((await rpc(a, "craft_raise_undo", { p_change_id: second.change, p_fingerprint: sp.fingerprint })).reason, "later_change", "a later raise on the piece comes first");
    // Stale: a second screen's preview, then a change it didn't see (a tick, then put back), then its commit.
    const s2 = await raise();
    const f1 = await rpc(a, "craft_raise_undo_preview", { p_change_id: s2.change });
    psql(`UPDATE task_checklist_items SET is_done = true WHERE id='${s2.added[0]}';`);
    const r = await rpc(a, "craft_raise_undo", { p_change_id: s2.change, p_fingerprint: f1.fingerprint });
    assert.deepEqual([r.status, r.reason], ["refused", "ticked"], "another screen ticked a new row after this screen's preview");
    psql(`UPDATE task_checklist_items SET is_done = false, completed_at = NULL WHERE id='${s2.added[0]}';`);
    const r2 = await rpc(a, "craft_raise_undo", { p_change_id: s2.change, p_fingerprint: "0".repeat(64) });
    assert.equal(r2.status, "stale", "a second screen's old preview is refused stale");
  });

  // ── Structure (Astra 4) ──────────────────────────────────────────────────
  const sleeve = async () => {
    const p = seedPiece(a.id, { name: "Fake Sleeve", stitches: 60, sections: [
      { name: "Cuff", word: "round", rows: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k2, p2`), ticked: 4 },
      { name: "Sleeve", word: "round", rows: [], room: 80, check: "Check: sleeve 17 in from the cuff?" },
    ] });
    const seg = p.segs.Sleeve;
    const changes = { kind: "measured", measure_text: "sleeve 17 in from the cuff", measure_amount: 17, measure_unit: "in", estimate_repeats: 72, start_stitches: 60,
      lines: [{ words: "knit" }], steps: [{ every_rows: 8, times: 6, words: "dec 1 each side", stitch_change: -2 }, { every_rows: 6, times: 4, words: "dec 1 each side", stitch_change: -2 }] };
    const pv = await rpc(a, "craft_section_structure", { p_segment_id: seg, p_action: "preview", p_changes: changes });
    assert.equal(pv.status, "ok", JSON.stringify(pv));
    const c = await rpc(a, "craft_section_structure", { p_segment_id: seg, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint });
    assert.equal(c.status, "ok", JSON.stringify(c));
    return { ...p, seg };
  };
  await test("Structure: Astra's sleeve table (27 → round 32, decrease 4 of 10, 54 sts; 32 → 52, next 40; 48 → 48, next 54; 54 → 46, next 60; 70 → 42, next 72; 72 → shaping done, 40)", async () => {
    const s = await sleeve();
    const row = async (done) => { const f = await facts(a, s.seg, done); return [f.stitches, f.shaping.next_round, f.shaping.next_number, f.shaping.total, f.shaping.remaining]; };
    assert.deepEqual(await row(27), [54, 32, 4, 10, 7]);
    assert.deepEqual((await row(32)).slice(0, 2), [52, 40]);
    assert.deepEqual((await row(48)).slice(0, 2), [48, 54]);
    assert.deepEqual((await row(54)).slice(0, 2), [46, 60]);
    assert.deepEqual((await row(70)).slice(0, 2), [42, 72]);
    const done = await facts(a, s.seg, 72);
    assert.deepEqual([done.stitches, done.shaping.remaining, done.shaping.next_round, done.shaping.final_stitches], [40, 0, null, 40], "shaping done, 40 stitches");
  });

  await test("Structure: Mark reached at 70 asks first (\"One decrease remaining. Your sleeve has 42 stitches. The pattern finishes with 40.\") and changes nothing until Finish anyway; with no shaping left it completes in one call", async () => {
    const s = await sleeve();
    assert.equal((await correct(a, s.part, 70)).status, "ok");
    const before = snapshot(s.projectId), segs = psql(`SELECT md5(string_agg(to_jsonb(x)::text, ',')) FROM craft_segments x WHERE part_id='${s.part}';`);
    const ask = await rpc(a, "craft_mark_reached", { p_part_id: s.part, p_segment_id: s.seg });
    assert.equal(ask.status, "needs_confirm");
    assert.equal(ask.message, "One decrease remaining. Your sleeve has 42 stitches. The pattern finishes with 40.");
    assert.deepEqual(ask.choices, ["Continue knitting", "Finish anyway"]);
    assert.equal(snapshot(s.projectId), before, "nothing changes until Finish anyway (Continue knitting = no second call)");
    assert.equal(psql(`SELECT md5(string_agg(to_jsonb(x)::text, ',')) FROM craft_segments x WHERE part_id='${s.part}';`), segs);
    const fin = await rpc(a, "craft_mark_reached", { p_part_id: s.part, p_segment_id: s.seg, p_confirm: true });
    assert.deepEqual([fin.status, fin.reached_count], ["ok", 70]);
    const t = await sleeve();
    assert.equal((await correct(a, t.part, 72)).status, "ok");
    const one = await rpc(a, "craft_mark_reached", { p_part_id: t.part, p_segment_id: t.seg });
    assert.deepEqual([one.status, one.reached_count], ["ok", 72], "no shaping left: one call");
  });

  await test("Structure: the seed-stitch scarf resumes at 37 repeats + 1 row → line 2 of 2, wrong side, carried from the border; 75 rows done, not 74", async () => {
    const p = seedPiece(a.id, { name: "Fake Seed Scarf", sections: [
      { name: "Border", word: "row", rows: Array.from({ length: 4 }, (_, i) => `Row ${i + 1} · knit`), ticked: 4 },
      { name: "Body", word: "row", rows: [], room: 200, check: "Check: scarf 60 in long?" },
    ] });
    const changes = { kind: "measured", measure_text: "scarf 60 in long", measure_amount: 60, measure_unit: "in", estimate_repeats: 150, lines: [{ words: "k1, p1 to end" }, { words: "p1, k1 to end" }] };
    const pv = await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Body, p_action: "preview", p_changes: changes });
    assert.equal((await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Body, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint })).status, "ok");
    assert.equal((await correct(a, p.part, 75)).status, "ok");
    const s = await sections(a, p.part);
    const body = segOf(s, p.segs.Body);
    assert.deepEqual([s.position.repeats, s.position.row_in_repeat, body.line.line, body.line.of, body.line.words, body.side], [37, 2, 2, 2, "p1, k1 to end", "ws"]);
    assert.equal(doneIn(p.part, p.segs.Body), 75, "75 rows done, not 74");
  });

  await test("Structure: a sock set up from Rnd / Row / Rnd tasks is one piece with three sections, the word per section; sides flip only in the heel", async () => {
    const { insertSql } = await import("./fixtures/craft/s4-fixtures.mjs");
    const desc = { project: { name: "Fake Sock", tags: ["personal", "knitting"] }, sections: [{ key: "sock", name: "Sock" }], tasks: [
      { key: "leg", section: "sock", title: "Leg: rounds 1–20", unit_count: 1280, work_type: "stockinette", created: 0, items: Array.from({ length: 20 }, (_, i) => `Rnd ${i + 1} · knit`) },
      { key: "heel", section: "sock", title: "Heel flap: rows 1–16", unit_count: 512, work_type: "slip-stitch", created: 1, items: Array.from({ length: 16 }, (_, i) => `Row ${i + 1} · ${i % 2 ? "purl" : "sl1, k1"}`) },
      { key: "foot", section: "sock", title: "Foot: rounds 1–30", unit_count: 1920, work_type: "stockinette", created: 2, items: Array.from({ length: 30 }, (_, i) => `Rnd ${i + 1} · knit`) },
    ] };
    const made = insertSql(desc, a.id, randomUUID);
    psql(made.sql);
    const { loadSetupSnapshot } = await import("../src/lib/craft/setup-service.ts");
    const { planCraftSetup, craftSetupPayload } = await import("../src/lib/craft/setup.ts");
    const { craftSetupFingerprint } = await import("../src/lib/craft/setup-fingerprint.ts");
    const snap = await loadSetupSnapshot(a.client, a.id, made.projectId);
    const plan = planCraftSetup(snap);
    assert.equal(plan.parts.length, 1, "one piece");
    assert.deepEqual(plan.parts[0].segments.map((x) => x.row_word), ["round", "row", "round"]);
    const r = await a.client.rpc("craft_setup_project", { p_user_id: a.id, p_project_id: made.projectId, p_plan: craftSetupPayload(plan, "knit", ["Sock"]), p_fingerprint: craftSetupFingerprint(snap) });
    assert.ok(!r.error, r.error?.message);
    const part = psql(`SELECT id FROM craft_parts WHERE project_id='${made.projectId}';`);
    assert.equal(part.split("\n").length, 1);
    assert.equal(psql(`SELECT string_agg(name || ':' || row_word || ':' || flat, ',' ORDER BY sort_order) FROM craft_segments WHERE part_id='${part}';`), "Leg: rounds 1–20:round:false,Heel flap: rows 1–16:row:true,Foot: rounds 1–30:round:false");
    const sides = psql(`SELECT string_agg(coalesce(craft_section_side('${a.id}', s.id, g), '-'), ',' ORDER BY s.sort_order, g) FROM craft_segments s CROSS JOIN generate_series(1, 3) g WHERE s.part_id='${part}';`);
    assert.equal(sides, "-,-,-,rs,ws,rs,-,-,-", "sides flip only in the heel");
    // The database planner agrees (craft_setup_preview's core).
    assert.equal(psql(`SELECT jsonb_array_length(craft_setup_plan('${a.id}', '${made.projectId}')->'parts');`), "1");
  });

  // ── Deploy window: 084 is applied before the app ships ──────────────────
  await test("Deploy window: Set up from 8e8e878's app (its payload has no word per section) still works on a one-word project, and each section takes the piece's word", async () => {
    const { insertSql } = await import("./fixtures/craft/s4-fixtures.mjs");
    const desc = { project: { name: "Fake Hat", tags: ["knitting"] }, sections: [{ key: "hat", name: "Hat" }], tasks: [
      { key: "brim", section: "hat", title: "Brim", unit_count: null, work_type: null, created: 0, items: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k1, p1`) },
      { key: "body", section: "hat", title: "Body", unit_count: null, work_type: null, created: 1, items: Array.from({ length: 6 }, (_, i) => `Rnd ${i + 5} · knit`) },
    ] };
    const made = insertSql(desc, a.id, randomUUID);
    psql(made.sql);
    const { loadSetupSnapshot } = await import("../src/lib/craft/setup-service.ts");
    const { planCraftSetup, craftSetupPayload } = await import("../src/lib/craft/setup.ts");
    const { craftSetupFingerprint } = await import("../src/lib/craft/setup-fingerprint.ts");
    const snap = await loadSetupSnapshot(a.client, a.id, made.projectId);
    const payload = craftSetupPayload(planCraftSetup(snap), "knit", ["Hat"]);
    for (const part of payload.parts) for (const seg of part.segments) delete seg.row_word; // what 8e8e878 sends
    const r = await a.client.rpc("craft_setup_project", { p_user_id: a.id, p_project_id: made.projectId, p_plan: payload, p_fingerprint: craftSetupFingerprint(snap) });
    assert.ok(!r.error, r.error?.message);
    assert.equal(psql(`SELECT string_agg(s.row_word || ':' || s.flat, ',' ORDER BY s.sort_order) FROM craft_segments s JOIN craft_parts p ON p.id = s.part_id WHERE p.project_id='${made.projectId}';`), "round:false,round:false");
  });

  // ── Open until reached (Astra 5) ─────────────────────────────────────────
  await test("Open until reached: hand at 30 of estimate 26 is not finished; rows left ≥ 1; the piece's place stays in the hand", async () => {
    const m = seedMittens(a.id, { handRows: 26, handPlain: 20, handTicked: 20 });
    await convert(a, m.projectId, [m.segs.hand]);
    await nexts(a, m.projectId, m.m1, 10);
    const s = await sections(a, m.m1);
    assert.equal(s.position.finished, false);
    assert.equal(s.open, true);
    assert.equal(segOf(s, m.segs.hand).past_estimate, true);
    const total = Number(psql(`SELECT total_rows FROM craft_parts WHERE id='${m.m1}';`));
    assert.ok(total - s.position.current_row + 1 >= 1, "rows left ≥ 1");
    // Every Top decreases row ticked: still not finished while the hand is open.
    psql(`UPDATE task_checklist_items SET is_done = true WHERE id IN ('${m.topRows.join("','")}');`);
    const s2 = await sections(a, m.m1);
    assert.deepEqual([s2.position.finished, s2.position.section_key], [false, `s:${m.segs.hand}`]);
  });

  // ── Timer (Astra 6) ──────────────────────────────────────────────────────
  const timerAt = (m, partId, { sittingAgoMin, lastTapAgoMin }) => {
    psql(`SET session_replication_role = replica;
UPDATE craft_timers SET sitting_started_at = now() - interval '${sittingAgoMin} minutes', running_since = now() - interval '${sittingAgoMin} minutes' WHERE project_id = '${m.projectId}';
UPDATE craft_counter_changes SET created_at = now() - interval '${lastTapAgoMin} minutes' WHERE project_id = '${m.projectId}';
UPDATE task_checklist_items SET completed_at = now() - interval '${lastTapAgoMin} minutes' WHERE craft_part_id = '${partId}' AND completed_at > now() - interval '1 hour';`);
  };
  const startTimer = async (m, partId) => { psql(`DELETE FROM craft_timers WHERE user_id = '${a.id}';`); const r = await rpc(a, "craft_timer", { p_action: "start", p_project_id: m.projectId, p_part_id: partId, p_force: true }); assert.equal(r.status ?? "ok", "ok", JSON.stringify(r)); };
  await test("Timer: a 48-minute gap under a 60-minute break stays in one sitting", async () => {
    const m = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: m.projectId, p_minutes: 60 });
    await startTimer(m, m.m1);
    await next(a, m.projectId, m.m1);
    timerAt(m, m.m1, { sittingAgoMin: 60, lastTapAgoMin: 48 });
    const r = await next(a, m.projectId, m.m1);
    assert.equal(r.cut, null, "no cut");
    assert.equal(psql(`SELECT count(*) FROM work_sessions WHERE project_id='${m.projectId}';`), "0");
  });

  await test("Timer: a tap at 9:00 PM and Next at 8:00 AM with a 60-minute break: the first sitting ends 10:00 PM with cut_minutes 600; the 8:00 AM round starts a new sitting; nothing extends the old one. Add back restores the 600 minutes; its Undo removes them", async () => {
    const m = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: m.projectId, p_minutes: 60 });
    await startTimer(m, m.m1);
    await next(a, m.projectId, m.m1);
    timerAt(m, m.m1, { sittingAgoMin: 690, lastTapAgoMin: 660 });
    const r = await next(a, m.projectId, m.m1);
    assert.ok(r.cut, JSON.stringify(r));
    assert.equal(r.cut.cut_minutes, 600);
    const s = psql(`SELECT w.id || '|' || round(extract(epoch FROM now() - w.ended_at) / 60) || '|' || w.minutes || '|' || d.ended_by || '|' || d.cut_minutes FROM work_sessions w JOIN craft_sitting_details d ON d.session_id = w.id WHERE w.project_id='${m.projectId}';`).split("|");
    assert.deepEqual(s.slice(1), ["600", "90", "break", "600"], "ends at the last tap + 60 (10 hours ago), 90 minutes, cut 600");
    const linked = psql(`SELECT string_agg(i.craft_row::text, ',' ORDER BY i.craft_row) FROM work_session_items w JOIN task_checklist_items i ON i.id = w.checklist_item_id WHERE w.session_id='${s[0]}';`);
    assert.equal(linked, "43", "the 9 PM round only; the 8 AM round is not in it");
    assert.equal(psql(`SELECT start_row || '|' || (now() - sitting_started_at < interval '1 minute') FROM craft_timers WHERE project_id='${m.projectId}';`), "44|true", "the timer restarted for the new sitting, at the 8 AM round");
    const add = await rpc(a, "craft_add_back", { p_session_id: s[0] });
    assert.deepEqual([add.status, add.minutes], ["ok", 690]);
    assert.equal((await rpc(a, "craft_add_back", { p_session_id: s[0] })).reason, "already_added");
    const undo = await rpc(a, "craft_add_back_undo", { p_change_id: add.change_id });
    assert.deepEqual([undo.status, undo.minutes], ["ok", 90]);
    assert.equal(psql(`SELECT minutes FROM work_sessions WHERE id='${s[0]}';`), "90");
  });

  await test("Timer: the break time setting is respected; the 3× usual-round floor applies; \"only when I pause\" never cuts; the default is by craft (knit 45)", async () => {
    const m = seedMittens(a.id);
    assert.equal(Number(psql(`SELECT craft_break_minutes('${a.id}', '${m.projectId}', '${m.m1}', 44);`)), 45, "knit default 45");
    await rpc(a, "craft_set_break", { p_project_id: m.projectId, p_minutes: 30 });
    await startTimer(m, m.m1);
    await next(a, m.projectId, m.m1);
    timerAt(m, m.m1, { sittingAgoMin: 60, lastTapAgoMin: 48 });
    assert.ok((await next(a, m.projectId, m.m1)).cut, "a 30-minute break cuts a 48-minute gap");
    const f = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: f.projectId, p_minutes: 60 });
    // Usual round here: 25 minutes (one sitting, 4 rounds, 100 minutes) → floor 75.
    sitting(a.id, f.projectId, f.m1, f.handRows.slice(0, 4), { minutes: 100 });
    assert.equal(Number(psql(`SELECT craft_break_minutes('${a.id}', '${f.projectId}', '${f.m1}', 44);`)), 75);
    await startTimer(f, f.m1);
    await next(a, f.projectId, f.m1);
    timerAt(f, f.m1, { sittingAgoMin: 80, lastTapAgoMin: 70 });
    assert.equal((await next(a, f.projectId, f.m1)).cut, null, "a 70-minute gap is under the 75-minute floor");
    const n = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: n.projectId, p_minutes: 0 });
    await startTimer(n, n.m1);
    await next(a, n.projectId, n.m1);
    timerAt(n, n.m1, { sittingAgoMin: 1300, lastTapAgoMin: 1200 });
    assert.equal((await next(a, n.projectId, n.m1)).cut, null, "only when I pause: never cut");
    assert.equal((await rpcError(a, "craft_set_break", { p_project_id: n.projectId, p_minutes: 1441 })).code, "22023");
  });

  // ── Double taps (Astra 7) ────────────────────────────────────────────────
  await test("Double taps (a): the same key twice → one row, the same reply", async () => {
    const m = seedMittens(a.id);
    await convert(a, m.projectId, [m.segs.hand]);
    const p = await pos(a, m.m1), key = tapKey();
    const one = await next(a, m.projectId, m.m1, { key, position: p, age: false });
    const two = await next(a, m.projectId, m.m1, { key, position: p, age: false });
    assert.equal(two.duplicate, true);
    delete two.duplicate;
    assert.deepEqual(two, one, "the same reply");
    assert.equal(doneIn(m.m1, m.segs.hand), 16, "one row");
  });
  await test("Double taps (b): two keys with the same screen position → one row, no error", async () => {
    const m = seedMittens(a.id);
    await convert(a, m.projectId, [m.segs.hand]);
    const p = await pos(a, m.m1);
    const one = await next(a, m.projectId, m.m1, { position: p, age: false });
    age(m.projectId, 5);
    const two = await next(a, m.projectId, m.m1, { position: p, age: false });
    assert.deepEqual([one.status, two.status, two.reason], ["ok", "ignored", "same_screen"]);
    assert.equal(doneIn(m.m1, m.segs.hand), 16);
  });
  await test("Double taps (b2): a 2-row repeat with the server at repeat 38 row 2: a tap sent for repeat 38 row 1 is refused as stale, though both screens show 37", async () => {
    const p = seedPiece(a.id, { name: "Fake Seed Scarf", sections: [{ name: "Body", word: "row", rows: [], room: 200, check: "Check: 60 in?" }, { name: "Edge", word: "row", rows: ["Row 1 · bind off"] }] });
    psql(`INSERT INTO task_checklist_items (user_id, task_id, text, is_done, completed_at, sort_order, craft_part_id, craft_row) VALUES ('${a.id}','${p.tasks.Body}','Row 1 · k1, p1',true,now() - interval '1 day',1,'${p.part}',1);`);
    const ch = { kind: "measured", lines: [{ words: "k1, p1" }, { words: "p1, k1" }] };
    const pv = await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Body, p_action: "preview", p_changes: ch });
    assert.equal((await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Body, p_action: "commit", p_changes: ch, p_fingerprint: pv.fingerprint })).status, "ok");
    assert.equal((await correct(a, p.part, 75)).status, "ok");
    const s = await pos(a, p.part);
    assert.deepEqual([s.repeats, s.row_in_repeat, s.done], [37, 2, 75], "repeat 38 row 2 (37 complete)");
    const r = await next(a, p.projectId, p.part, { position: { section_key: s.section_key, done: 74 } });
    assert.equal(r.status, "stale");
    assert.equal(doneIn(p.part, p.segs.Body), 75);
  });
  await test("Double taps (c): two keys, the second after a refresh, within 3 s → one row; (d) the second at 4 s → two rows", async () => {
    const m = seedMittens(a.id);
    await convert(a, m.projectId, [m.segs.hand]);
    assert.equal((await next(a, m.projectId, m.m1, { age: false })).status, "ok");
    const fresh = await next(a, m.projectId, m.m1, { age: false });
    assert.deepEqual([fresh.status, fresh.reason], ["ignored", "too_soon"]);
    assert.equal(doneIn(m.m1, m.segs.hand), 16, "one row");
    age(m.projectId, 4);
    assert.equal((await next(a, m.projectId, m.m1, { age: false })).status, "ok");
    assert.equal(doneIn(m.m1, m.segs.hand), 17, "two rows");
  });
  await test("Corrections stay out of sittings: a + during a timer isn't saved into the sitting; Next's rows are", async () => {
    const m = seedMittens(a.id);
    await startTimer(m, m.m1);
    age(m.projectId, 60);
    await next(a, m.projectId, m.m1);
    const plus = await correct(a, m.m1, 17);
    assert.deepEqual([plus.status, plus.kind], ["ok", "plus"]);
    await next(a, m.projectId, m.m1);
    psql(`UPDATE craft_timers SET sitting_started_at = sitting_started_at - interval '30 minutes', running_since = running_since - interval '30 minutes' WHERE project_id='${m.projectId}';`);
    const t = psql(`SELECT version FROM craft_timers WHERE project_id='${m.projectId}';`);
    const saved = await rpc(a, "craft_save_sitting", { p_part_id: m.m1, p_use_timer: true, p_timer_version: Number(t), p_minutes: null, p_date: null, p_started_at: null, p_ended_at: null,
      p_from_row: null, p_to_row: 45, p_to_quarter: 0, p_expected_row: 46, p_note: null, p_idempotency_key: randomUUID(), p_in_progress: false });
    assert.equal(saved.status, "ok", JSON.stringify(saved));
    const linked = psql(`SELECT string_agg(i.craft_row::text, ',' ORDER BY i.craft_row) FROM work_session_items w JOIN task_checklist_items i ON i.id = w.checklist_item_id WHERE w.session_id='${saved.session_id}';`);
    assert.equal(linked, "43,45", "round 44 (the +) is not in the sitting");
  });

  // ── Fix count section-only, and the change log ───────────────────────────
  await test("Fix count is section-only: it never moves into another section; a fixed section refuses a count past its end; − / + / fix are logged as corrections", async () => {
    const m = seedMittens(a.id);
    const top = shown(m.projectId, `i.task_id <> '${m.tasks.hand}'`);
    assert.equal((await correct(a, m.m1, 25)).reason, "past_end");
    assert.equal((await correct(a, m.m1, 21)).status, "ok");
    assert.equal(shown(m.projectId, `i.task_id <> '${m.tasks.hand}'`), top, "only the hand");
    // The current place is now Top decreases; a − there stays in Top decreases.
    const p = await pos(a, m.m1);
    assert.equal(p.section_key, `s:${m.segs.top}`);
    await next(a, m.projectId, m.m1);
    const minus = await correct(a, m.m1, 0);
    assert.deepEqual([minus.status, minus.kind], ["ok", "minus"]);
    assert.equal(doneIn(m.m1, m.segs.hand), 21, "Top decreases' 0 never unticks the hand");
    assert.equal(doneIn(m.m1, m.segs.top), 0);
    assert.equal(psql(`SELECT string_agg(kind || ':' || correction, ',' ORDER BY created_at) FROM craft_counter_changes WHERE project_id='${m.projectId}';`), "fix:true,next:false,minus:true");
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${m.projectId}' AND part_ids <> '{}';`), "0", "taps never block 083's Undo");
  });

  // ── Assistants: update_task_checklist refuses guessed rounds on a measured section ─
  await test("A row marked \"(est.)\" can't be added to or typed into an open measured section; other words can", async () => {
    const m = seedMittens(a.id);
    await convert(a, m.projectId, [m.segs.hand]);
    const ins = await a.client.from("task_checklist_items").insert({ user_id: a.id, task_id: m.tasks.hand, text: "Rnd 22 (est.) · knit", sort_order: 99 });
    assert.match(ins.error?.message ?? "", /CRAFT_EST_MEASURED/);
    const edit = await a.client.from("task_checklist_items").update({ text: "Rnd 3 (est.) · knit" }).eq("id", m.handRows[2]);
    assert.match(edit.error?.message ?? "", /CRAFT_EST_MEASURED/);
    assert.ok(!(await a.client.from("task_checklist_items").update({ text: "Rnd 3 · knit loosely" }).eq("id", m.handRows[2])).error);
    assert.ok(!(await a.client.from("task_checklist_items").insert({ user_id: a.id, task_id: m.tasks.top, text: "Rnd 7 (est.) · k2tog", sort_order: 99 })).error, "a fixed section still can");
  });

  // ── MCP: craft_section (105 tools) and update_task_checklist's refusal ───
  await test("MCP craft_section: read, preview (nothing written), commit with the preview's fingerprint, stale refused; update_task_checklist refuses an \"(est.)\" row on a measured section in plain words", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.CRAFT_TEST_SUPABASE_URL; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = process.env.CRAFT_TEST_ANON_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.CRAFT_TEST_SERVICE_ROLE_KEY; process.env.MISSION_CONTROL_API_KEY = `craft-slice1-test-${randomUUID()}`;
    process.env.MISSION_CONTROL_USER_ID = a.id; process.env.DEPLOYMENT_ROLE = "main";
    delete process.env.MISSION_CONTROL_ACTIONS_API_KEY; delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;
    const { NextRequest } = await import("next/server.js");
    const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
    const sectionRoute = await import("../src/app/api/craft/[projectId]/section/route.ts");
    const checklistRoute = await import("../src/app/api/tasks/[id]/checklist/route.ts");
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      const u = new URL(typeof input === "string" ? input : input.url);
      const sec = u.pathname.match(/^\/api\/craft\/([^/]+)\/section$/), chk = u.pathname.match(/^\/api\/tasks\/([^/]+)\/checklist$/);
      if (!sec && !chk) return realFetch(input, init);
      const r = new NextRequest(`http://localhost${u.pathname}${u.search}`, { method: init.method ?? "GET", ...(init.body ? { body: init.body, headers: { "content-type": "application/json" } } : {}) });
      writeInternalAuthContext(r, { supabase: a.client, userId: a.id, user: { id: a.id }, authSource: "session" });
      if (sec) return sectionRoute.POST(r, { params: Promise.resolve({ projectId: sec[1] }) });
      return checklistRoute[(init.method ?? "GET").toUpperCase()](r, { params: Promise.resolve({ id: chk[1] }) });
    };
    try {
      const mcpRoute = await import("../src/app/api/mcp/route.ts");
      const call = async (name, args) => {
        const res = await mcpRoute.POST(new Request("http://localhost/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream",
          "x-mission-control-key": process.env.MISSION_CONTROL_API_KEY, "mcp-session-id": "stateless", "mcp-protocol-version": "2025-06-18" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }));
        const text = await res.text();
        const msg = JSON.parse(text.startsWith("event:") || text.startsWith("data:") ? text.split("\n").find((l) => l.startsWith("data:")).slice(5) : text);
        const out = msg.result?.content?.[0]?.text ?? "null";
        let body; try { body = JSON.parse(out)?.data; } catch { body = { error: out }; }
        return { isError: msg.result?.isError === true, body, raw: msg };
      };
      const p = seedPiece(a.id, { name: "Fake Scarf", sections: [{ name: "Border", word: "row", rows: ["Row 1 · knit", "Row 2 · knit"], ticked: 2 }, { name: "Body", word: "row", rows: [], room: 60, check: "Check: 60 in?" }] });
      const read = await call("craft_section", { project_id: p.projectId, segment_id: p.segs.Body, action: "read" });
      assert.equal(read.isError, false, JSON.stringify(read.raw).slice(0, 400));
      assert.deepEqual([read.body.result.structure.kind, read.body.result.structure.row_word, read.body.result.structure.flat], ["fixed", "row", true]);
      const changes = { kind: "measured", measure_text: "60 in", measure_amount: 60, measure_unit: "in", estimate_repeats: 100, lines: [{ words: "k1, p1" }, { words: "p1, k1" }] };
      const before = psql(`SELECT md5(to_jsonb(s)::text) FROM craft_segments s WHERE id='${p.segs.Body}';`);
      const pv = await call("craft_section", { project_id: p.projectId, segment_id: p.segs.Body, action: "preview", changes });
      assert.equal(pv.isError, false, JSON.stringify(pv.raw).slice(0, 400));
      assert.deepEqual([pv.body.result.before.kind, pv.body.result.after.kind, pv.body.result.after.repeat_rows], ["fixed", "measured", 2]);
      assert.equal(psql(`SELECT md5(to_jsonb(s)::text) FROM craft_segments s WHERE id='${p.segs.Body}';`), before, "preview writes nothing");
      const noPrint = await call("craft_section", { project_id: p.projectId, segment_id: p.segs.Body, action: "commit", changes });
      assert.equal(noPrint.isError, true);
      psql(`UPDATE craft_segments SET start_side = 'ws' WHERE id='${p.segs.Body}';`);
      const stale = await call("craft_section", { project_id: p.projectId, segment_id: p.segs.Body, action: "commit", changes, fingerprint: pv.body.result.fingerprint });
      assert.deepEqual([stale.isError, stale.body.reason], [true, "stale"]);
      const pv2 = await call("craft_section", { project_id: p.projectId, segment_id: p.segs.Body, action: "preview", changes });
      const ok = await call("craft_section", { project_id: p.projectId, segment_id: p.segs.Body, action: "commit", changes, fingerprint: pv2.body.result.fingerprint });
      assert.equal(ok.isError, false, JSON.stringify(ok.raw).slice(0, 400));
      assert.equal(psql(`SELECT kind || '/' || repeat_rows FROM craft_segments WHERE id='${p.segs.Body}';`), "measured/2");
      const bad = await call("craft_section", { project_id: p.projectId, segment_id: p.segs.Body, action: "preview", changes: { measure_unit: "cm", repeat_rows: 0 } });
      assert.equal(bad.isError, true, "a bad value is refused before anything is written");
      const est = await call("update_task_checklist", { task_id: p.tasks.Body, add: [{ text: "Row 3 (est.) · k1, p1" }] });
      assert.equal(est.isError, true, JSON.stringify(est.raw).slice(0, 400));
      assert.match(JSON.stringify(est.body), /measured/);
      assert.doesNotMatch(JSON.stringify(est.body), /CRAFT_EST_MEASURED|22023/, "plain words, never the database text");
    } finally { globalThis.fetch = realFetch; }
  });

  // ── One label reader (follow-up 3) ───────────────────────────────────────
  await test("One label reader: NBSP, narrow NBSP, zero-width spaces and other dashes read the same in craft_counter_label, craft_reach_words and the backfill", async () => {
    const cases = [
      ["Rnd\u00a012 \u00b7 knit", 12], ["Rnd\u202f12 \u00b7 knit", 12], ["Rnd\u200b12 \u00b7 knit", 12], ["Rnd 12\u2060\u00b7\u2060knit", 12],
      ["Rnd 12\uff0dknit", 12], ["Rnd 12\u2053knit", 12], ["Rnd 12\ufe63 knit", 12], ["Rnd\u200b\u00a012\u2013\u200bknit", 12],
    ];
    for (const [text, n] of cases) {
      assert.equal(Number(psql(`SELECT num FROM craft_counter_label(${lit(text)});`)), n, JSON.stringify(text));
      assert.equal(psql(`SELECT craft_reach_words(${lit(text)});`), "knit", `words of ${JSON.stringify(text)}`);
    }
    // The app's reader agrees (src/lib/craft/label.ts).
    const { readCraftLabel } = await import("../src/lib/craft/label.ts");
    for (const [text, n] of cases) assert.equal(readCraftLabel(text)?.n, n, `app: ${JSON.stringify(text)}`);
  });

  // ── 084 reads every project as it read before ───────────────────────────
  await test("Backfill: every pre-084 section reads as before (fixed, its piece's word, flat for rows, no measured fields) and keeps its updated_at", async () => {
    // Real 083 rows: roll 084 back, seed, apply 084 again (the last test, so the reload doesn't race the others).
    // Craft slice 2 (085) sits on 084: off before it, back on after it.
    const had085 = psql("SELECT to_regprocedure('craft_timer_quiet(uuid,text,uuid,uuid,integer,text)') IS NOT NULL;") === "t";
    take087Off(psql);
    if (had085) psql(readFileSync(new URL("supabase/rollbacks/085_craft_quiet_timer.down.sql", root), "utf8"));
    psql(readFileSync(new URL("supabase/rollbacks/084_craft_structure.down.sql", root), "utf8"));
    let m, stamps;
    const stampsOf = (ids) => psql(`SELECT string_agg(s.id || '=' || s.updated_at, ',' ORDER BY s.id) FROM craft_segments s WHERE s.part_id IN ('${ids.join("','")}');
      SELECT string_agg(p.project_id || '=' || p.updated_at, ',') FROM craft_projects p WHERE p.project_id = (SELECT project_id FROM craft_parts WHERE id = '${ids[0]}');`);
    try {
      m = seedMittens(a.id);
      assert.equal(psql("SELECT count(*) FROM information_schema.columns WHERE table_name = 'craft_segments' AND column_name IN ('row_word', 'flat', 'kind');"), "0", "seeded at 083");
      psql(`UPDATE craft_parts SET row_word = 'row' WHERE id = '${m.m3}';`);
      stamps = stampsOf([m.m1, m.m2, m.m3]);
    } finally {
      psql(readFileSync(new URL("supabase/migrations/084_craft_structure.sql", root), "utf8"));
      if (had085) psql(readFileSync(new URL("supabase/migrations/085_craft_quiet_timer.sql", root), "utf8")); put087Back(psql);
    }
    assert.equal(psql(`SELECT string_agg(DISTINCT kind || ':' || row_word || ':' || flat || ':' || repeat_rows || ':' || (measure_text IS NULL) || ':' || (reached_at IS NULL), ',') FROM craft_segments WHERE part_id IN ('${m.m1}','${m.m2}');`), "fixed:round:false:1:true:true");
    assert.equal(psql(`SELECT string_agg(DISTINCT kind || ':' || row_word || ':' || flat, ',') FROM craft_segments WHERE part_id = '${m.m3}';`), "fixed:row:true", "a piece in rows gives its sections the word and flat");
    assert.equal(stampsOf([m.m1, m.m2, m.m3]), stamps, "the backfill leaves updated_at alone");
    assert.equal(psql("SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_craft_segments_updated', 'trg_craft_projects_updated', 'trg_craft_sitting_details_updated') AND tgenabled = 'O';"), "3", "the updated_at triggers are back on");
  });
} finally {
  await dropUsers();
}
finish("craft structure db");
