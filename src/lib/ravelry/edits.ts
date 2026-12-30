/**
 * Ravelry 2b Release A: Baseline's needles, gauge and craft notes go to the linked Ravelry project by themselves.
 * Server-only. Migration 088 marks an edited field "waiting" in the same transaction as the edit; `runRavelryEdits`
 * sends what is waiting: a short while after the last edit (`sendEditsLater`), and again whenever the craft page is open
 * with something still waiting. No cron. Kept from Send (service.ts): a full copy in Baseline first, one write, a check
 * read, and a warning naming anything else that changed. A send that can't be confirmed is never repeated blind: its
 * `sending` record stays, and the next run compares Ravelry with it first.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/supabase.generated";
import { pagedSelect } from "@/lib/supabase/batch";
import { ravelryEditsOn, type RavelryConfig } from "@/lib/ravelry/config";
import { RavelryError, fieldUpdateBody, type RavelryClient, type RavelryJson } from "@/lib/ravelry/client";
import {
  GAUGE_KEYS, NO_GAUGE, gaugeKey, gaugeKnown, gaugeWords, needleSizes, notesLanded, notesStored, notesText, planGauge, planNeedles, planNotes, ravelryGauge, ravelryNeedles, ravelryNotes,
  sameGauge, sameIds, sameNotes, splitGear, type EditField, type FieldUpdate, type GaugeValue, type GearFacts, type NeedleSize, type SendingNotes, type SentNotes,
} from "@/lib/ravelry/fields";
import { changedFields, changedLabelsText, readCopyNote, COPY_UNCHECKED } from "@/lib/ravelry/send";
import { RavelryRefusal, assertOwnProject, checkWaitMs, forgetRavelryReads, saveCopy, sendRunning, settleCopy, uncheckedCopy } from "@/lib/ravelry/service";
import { editRows, editsView, ravelryTarget, type AskDetail, type ChangedDetail, type EditRow } from "@/lib/ravelry/edits-view";

type Client = SupabaseClient<Database>;
/** How long after the last edit a send leaves, so edits made close together go as one (the screen's own wait, EDIT_WAIT_MS, is longer). */
export const QUIET_MS = 20_000;
/** A run holds its Ravelry project this long at most, counted again when it writes; a run cut off half-way is picked up after it. */
const CLAIM_MS = 120_000;
const RETRY_MINUTES = [1, 5, 15, 60];
const SIZES_MS = 24 * 60 * 60 * 1000;

const sizeCache = new Map<string, { at: number; list: unknown[] }>();
export function clearRavelrySizes() { sizeCache.clear(); }
const craftOf = (craft: string | null | undefined): "knitting" | "crochet" | null => (craft === "knit" ? "knitting" : craft === "crochet" ? "crochet" : null);
export async function ravelrySizes(client: RavelryClient, craft: string | null, now = Date.now()): Promise<NeedleSize[]> {
  const kind = craftOf(craft), hit = sizeCache.get(kind ?? "");
  const list = hit && now - hit.at < SIZES_MS ? hit.list : await client.needleSizes(kind);
  if (list !== hit?.list) sizeCache.set(kind ?? "", { at: now, list });
  return needleSizes(list, craft === "crochet");
}

type Sending = { value: unknown; keys: string[]; copy: { id: string; title: string } };
type Update = Database["public"]["Tables"]["craft_ravelry_sync"]["Update"];
const json = (value: unknown) => (value === null || value === undefined ? null : value as Json);

interface Ctx { supabase: Client; userId: string; projectId: string; config: RavelryConfig; client: RavelryClient; now: () => number }
const table = (ctx: Pick<Ctx, "supabase">) => ctx.supabase.from("craft_ravelry_sync");

/** One field's row, only while no newer edit came in (`rev`). Returns whether it was still the same. */
async function patch(ctx: Ctx, row: EditRow, values: Update): Promise<boolean> {
  const { data, error } = await table(ctx).update(values).eq("user_id", ctx.userId).eq("project_id", ctx.projectId).eq("ravelry_id", row.ravelry_id).eq("field", row.field).eq("rev", row.rev).select("field");
  if (error) throw error;
  return Boolean(data?.length);
}
const CLEAN: Update = { was: null, sending: null, answer: null, accept: null, detail: null, tries: 0, next_try_at: null };
const failure = (ctx: Ctx, row: EditRow, reason: string, extra: Update = {}): Promise<boolean> => {
  // Refused for what it says, or not taken over: trying the same again by itself changes nothing. A tap or a new edit does.
  const byHand = ["bad_request", "bad_value", "not_applied", "not_yours", "gone"].includes(reason);
  const minutes = RETRY_MINUTES[Math.min(row.tries, RETRY_MINUTES.length - 1)];
  return patch(ctx, row, { state: "failed", detail: json({ reason }), tries: row.tries + 1, next_try_at: byHand ? null : new Date(ctx.now() + minutes * 60_000).toISOString(), ...extra });
};

/**
 * One send at a time per Ravelry project, whichever craft project (or server) it comes from: the claim is a row of its
 * own with this run's token. Null: another run has it. Only the token's own run keeps it going (`hold`) and lets it go.
 */
async function claim(ctx: Ctx, ravelryId: number) {
  const token = randomUUID(), claims = () => ctx.supabase.from("craft_ravelry_claims"), until = () => new Date(ctx.now() + CLAIM_MS).toISOString();
  const over = await claims().delete().eq("user_id", ctx.userId).eq("ravelry_id", ravelryId).lt("until", new Date(ctx.now()).toISOString());
  if (over.error) throw over.error;
  const { error } = await claims().insert({ user_id: ctx.userId, ravelry_id: ravelryId, token, until: until() });
  if (error?.code === "23505") return null;
  if (error) throw error;
  return {
    /** Still this run's? Then its time starts again. */
    async hold(): Promise<boolean> {
      const { data, error: lost } = await claims().update({ until: until() }).eq("user_id", ctx.userId).eq("ravelry_id", ravelryId).eq("token", token).select("token");
      if (lost) throw lost;
      return Boolean(data?.length);
    },
    async release() {
      const { error: kept } = await claims().delete().eq("user_id", ctx.userId).eq("ravelry_id", ravelryId).eq("token", token);
      if (kept) console.error("Ravelry edits: the claim wasn't released", kept.code ?? "");
    },
  };
}
type Claim = NonNullable<Awaited<ReturnType<typeof claim>>>;

/** Runs what is waiting for this project. Nothing waiting, not due yet, switched off, or already running elsewhere: does nothing. */
export async function runRavelryEdits(ctx: Ctx, { force = false, quietMs = QUIET_MS }: { force?: boolean; quietMs?: number } = {}): Promise<void> {
  if (!ravelryEditsOn()) return;
  const read = async (id?: number) => (await editRows(ctx.supabase, ctx.userId, ctx.projectId) ?? []).filter((row) => isPending(row) && (id === undefined || row.ravelry_id === id));
  const due = (rows: EditRow[]) => {
    const now = ctx.now();
    if (force || !rows.length) return rows.length > 0;
    return !rows.some((row) => row.state === "waiting" && Date.parse(row.edited_at) > now - quietMs)
      && rows.some((row) => (row.next_try_at ? Date.parse(row.next_try_at) <= now : row.state === "waiting"));
  };
  const rows = await read();
  for (const id of new Set(rows.map((row) => row.ravelry_id))) {
    if (!due(rows.filter((row) => row.ravelry_id === id))) continue;
    const mine = await claim(ctx, id);
    if (!mine) continue;
    try {
      // Read again: another run may have sent these since.
      const pending = await read(id);
      if (due(pending)) await runOne(ctx, id, pending, mine);
    } finally { await mine.release(); }
  }
}
const isPending = (row: EditRow) => row.state === "waiting" || row.state === "failed";

type NoteRow = { id: string; text: string; created_at: string; part_id: string | null };
interface Here { notes: NoteRow[]; carried: string[]; gear: boolean }
/** What of this Ravelry project's waiting edits still belongs to it, as the links and pieces stand now. */
async function belongs(ctx: Ctx, ravelryId: number, rows: EditRow[]): Promise<Here> {
  const { supabase, userId, projectId } = ctx, targets = new Map<string | null, boolean>();
  const toHere = async (part: string | null) => {
    if (!targets.has(part)) targets.set(part, await ravelryTarget(supabase, userId, projectId, part) === ravelryId);
    return targets.get(part)!;
  };
  const row = rows.find((entry) => entry.field === "notes"), gone = (row?.was ?? {}) as Record<string, string | null>;
  const notes = row ? await pagedSelect<NoteRow>((from, to) => supabase.from("craft_notes").select("id, text, created_at, part_id").eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to)) : [];
  const carried: string[] = [];
  for (const id of row?.note_ids ?? []) {
    const note = notes.find((entry) => entry.id === id);
    if (await toHere(note ? note.part_id : gone[id] ?? null)) carried.push(id);
  }
  return { notes, carried, gear: rows.some((entry) => entry.field !== "notes") && await toHere(null) };
}

type Outcome = { row: EditRow; body: FieldUpdate; wanted: unknown; known?: Update; landed: (project: RavelryJson) => { sent: unknown; seen: unknown } | false; current: unknown };

async function runOne(ctx: Ctx, ravelryId: number, pending: EditRow[], mine: Claim): Promise<void> {
  const { supabase, userId, projectId, client } = ctx;
  // Linked elsewhere (or nowhere) since: this edit was written for another Ravelry project, so it isn't sent at all.
  const here = await belongs(ctx, ravelryId, pending), rows: EditRow[] = [];
  for (const row of pending) {
    if (row.field === "notes") {
      // A dropped note never comes back by itself, also when its piece is linked back. One that went stays known.
      const went = [...((row.sent as unknown as SentNotes | null)?.ids ?? []), ...(((row.sending as unknown as Sending | null)?.value as SendingNotes | undefined)?.sent?.ids ?? [])];
      const kept = row.note_ids.filter((id) => here.carried.includes(id) || (went.includes(id) && here.notes.some((note) => note.id === id)));
      if (kept.length < row.note_ids.length) { await patch(ctx, row, { note_ids: kept }); row.note_ids = kept; }
    }
    if (row.field === "notes" ? here.carried.length : here.gear) rows.push(row);
    else await patch(ctx, row, { state: "idle", was: null, answer: null, accept: null, detail: null, tries: 0, next_try_at: null });
  }
  if (!rows.length) return;
  const notes = here.notes;
  const failAll = async (reason: string) => { for (const row of rows) await failure(ctx, row, reason); };
  // A % Send that runs or was never checked compares every field with its own copy: this waits for it.
  if (sendRunning(userId) || await uncheckedCopy(supabase, userId, projectId, ravelryId)) {
    for (const row of rows) await patch(ctx, row, { state: "waiting", detail: json({ reason: "send_first" }), next_try_at: new Date(ctx.now() + 60_000).toISOString() });
    return;
  }
  const craft = await supabase.from("craft_projects").select("craft, gear, row_gauge").eq("user_id", userId).eq("project_id", projectId).single();
  if (craft.error) throw craft.error;
  const facts: GearFacts = { gear: craft.data.gear ?? null, row_gauge: craft.data.row_gauge === null || craft.data.row_gauge === undefined ? null : Number(craft.data.row_gauge) };

  let project: RavelryJson, sizes: NeedleSize[] = [];
  try {
    project = await client.getProject(ravelryId);
    assertOwnProject(project, ctx.config);
    if (rows.some((row) => row.field !== "notes")) sizes = await ravelrySizes(client, craft.data.craft, ctx.now());
  } catch (error) {
    if (error instanceof RavelryError) return failAll(error.kind);
    if (error instanceof RavelryRefusal) return failAll(error.reason);
    throw error;
  }

  // A send never checked: now it can be. What it changed beside its own fields is named, against the copy made before it.
  let warning: Json | null = null;
  const unchecked = rows.map((row) => row.sending as unknown as Sending | null).filter((sending): sending is Sending => Boolean(sending?.copy?.id));
  for (const id of new Set(unchecked.map((sending) => sending.copy.id))) {
    const sending = unchecked.filter((entry) => entry.copy.id === id);
    const { data, error } = await supabase.from("notes").select("id, title, body_markdown").eq("user_id", userId).eq("id", id).maybeSingle();
    if (error) throw error;
    const copy = data ? readCopyNote(String(data.body_markdown)) : null;
    if (!data || !copy || !String(data.title).endsWith(COPY_UNCHECKED)) continue;
    const named = othersChanged(copy.project, project, sending.flatMap((entry) => entry.keys));
    const title = await settleCopy(supabase, userId, { id, title: String(data.title) }, named !== null);
    if (named) warning = json({ labels: named, note_title: title });
  }

  const outcomes: Outcome[] = [];
  for (const row of rows) {
    const outcome = await planRow(ctx, row, { project, facts, notes, carried: here.carried, sizes, crochet: craft.data.craft === "crochet" });
    if (outcome) outcomes.push(outcome);
  }
  if (warning) await table(ctx).update({ warning }).eq("user_id", userId).eq("project_id", projectId).eq("ravelry_id", ravelryId).eq("field", rows[0].field);
  if (!outcomes.length) return;

  const failWrites = async (reason: string, extra: Update = {}) => { for (const { row } of outcomes) await failure(ctx, row, reason, extra); };
  let body: FieldUpdate;
  try { body = fieldUpdateBody(Object.assign({}, ...outcomes.map((outcome) => outcome.body))); }
  catch { return failWrites("bad_value"); }
  let copy: { id: string; title: string };
  try {
    const { data, error } = await supabase.from("projects").select("name").eq("user_id", userId).eq("id", projectId).single();
    if (error) throw error;
    copy = await saveCopy(supabase, userId, projectId, editCopyNote(String(data.name), project, body, new Date(ctx.now())));
  } catch (error) {
    console.error("Ravelry edits: the copy wasn't saved", (error as { code?: string })?.code ?? "");
    return failWrites("copy_failed");
  }
  if (!await mine.hold()) { await settleCopy(supabase, userId, copy, false); return; }
  // Written down before it leaves: whatever happens next, the next run knows what may be on Ravelry.
  for (const { row, wanted, known, body: own } of outcomes) {
    const { error } = await table(ctx).update({ ...known, sending: json({ value: wanted, keys: Object.keys(own), copy } satisfies Sending) }).eq("user_id", userId).eq("project_id", projectId).eq("ravelry_id", ravelryId).eq("field", row.field);
    if (error) { await settleCopy(supabase, userId, copy, false); throw error; }
  }
  const unsent = async (reason: string) => {
    await settleCopy(supabase, userId, copy, false);
    for (const { row } of outcomes) if (!await failure(ctx, row, reason, { sending: null })) await table(ctx).update({ sending: null }).eq("user_id", userId).eq("project_id", projectId).eq("ravelry_id", ravelryId).eq("field", row.field);
  };

  // The last look before it leaves. Linked elsewhere since the first one: nothing goes, and the next run sorts it out.
  const still = await belongs(ctx, ravelryId, rows);
  if (still.gear !== here.gear || still.carried.join() !== here.carried.join()) {
    await settleCopy(supabase, userId, copy, false);
    for (const { row } of outcomes) await table(ctx).update({ sending: null }).eq("user_id", userId).eq("project_id", projectId).eq("ravelry_id", ravelryId).eq("field", row.field);
    return;
  }
  if (!await mine.hold()) return;

  let answered = true;
  try { await client.updateFields(ravelryId, body); }
  catch (error) {
    if (!(error instanceof RavelryError)) throw error;
    // Refused: nothing was written. Anything else (no answer, a 5xx, an unreadable reply) may have saved: the check decides.
    if (error.kind === "key" || error.kind === "gone" || error.kind === "bad_request" || error.status === 429) return unsent(error.kind);
    answered = false;
  }
  forgetRavelryReads(ctx.config);
  const after = await checkRead(client, ravelryId);
  if (!after) {
    const { error } = await supabase.from("notes").update({ status: "active" }).eq("user_id", userId).eq("id", copy.id);
    if (error) console.error("Ravelry edits: the copy note wasn't made active", error.code ?? "");
    return failWrites("unconfirmed");
  }
  const named = othersChanged(project, after, Object.keys(body));
  const title = await settleCopy(supabase, userId, copy, named !== null);
  for (const { row, landed, current, wanted } of outcomes) {
    const done = landed(after), shows = currentOf(row.field, after);
    if (done) await finish(ctx, row, facts, notes, { sent: json(done.sent), seen: json(done.seen) });
    else if (shows === null) await failure(ctx, row, "unconfirmed");
    else if (!same(row.field, shows, current) || (answered && row.accept !== null)) {
      // Not as Baseline wrote it. For the notes, what was written stays known: nothing more goes there until he picks.
      const stored = row.field === "notes" && answered ? notesStored(shows as string, wanted as SendingNotes) : null;
      const sending = row.field === "notes" ? json({ value: { ...(wanted as SendingNotes), altered: true, stored } satisfies SendingNotes, keys: Object.keys(body), copy } satisfies Sending) : null;
      await patch(ctx, row, { state: "changed", accept: null, detail: json({ ...changedDetail(row.field, shows, wantedOf(row.field, wanted), sizes), lost: row.field === "notes" && !stored }), tries: 0, next_try_at: null });
      await table(ctx).update({ sending }).eq("user_id", userId).eq("project_id", projectId).eq("ravelry_id", ravelryId).eq("field", row.field);
    }
    // No answer and nothing to see: it may still arrive, so it stays known. Answered: it wasn't taken over.
    else if (!answered) await failure(ctx, row, "busy");
    else await failure(ctx, row, "not_applied", { sending: null });
  }
  if (named) await table(ctx).update({ warning: json({ labels: named, note_title: title }) }).eq("user_id", userId).eq("project_id", projectId).eq("ravelry_id", ravelryId).eq("field", outcomes[0].row.field);
}

/** What one waiting field needs. Everything but a write is settled here. */
async function planRow(ctx: Ctx, row: EditRow, now: { project: RavelryJson; facts: GearFacts; notes: NoteRow[]; carried: string[]; sizes: NeedleSize[]; crochet: boolean }): Promise<Outcome | null> {
  const { project, facts, notes, carried, sizes, crochet } = now;
  const was = row.was as unknown as GearFacts | null, sending = (row.sending as unknown as Sending | null)?.value ?? null;
  const done = (sent: unknown, seen: unknown) => finish(ctx, row, facts, notes, { sent: json(sent), seen: json(seen) });
  const ask = (detail: Omit<AskDetail, "id">) => patch(ctx, row, { state: "ask", sending: null, detail: json({ id: randomUUID(), ...detail }), tries: 0, next_try_at: null });
  const differs = (ravelry: unknown, wanted: unknown, lost = false) => patch(ctx, row, { state: "changed", ...(row.field === "notes" ? {} : { sending: null }), accept: null, detail: json({ ...changedDetail(row.field, ravelry, wanted, sizes), lost }), tries: 0, next_try_at: null });

  if (row.field === "notes") {
    const current = ravelryNotes(project);
    if (current === null) { await failure(ctx, row, "bad_reply"); return null; }
    const own = notes.filter((note) => carried.includes(note.id));
    const plan = planNotes({ block: notesText(own), ids: own.map((note) => note.id), carried, current, sent: row.sent as unknown as SentNotes | null, seen: row.seen as string | null, sending: sending as SendingNotes | null, accept: row.accept as string | null });
    if (plan.kind === "settled") { await done(plan.sent, current); return null; }
    if (plan.kind === "changed") { await differs(plan.ravelry, plan.wanted, plan.lost); return null; }
    const wanted: SendingNotes = { full: plan.full, sent: plan.sent, before: current };
    return { row, body: { private_notes: plan.full }, wanted, known: { sent: json(plan.own) }, current,
      landed: (after) => { const text = ravelryNotes(after), sent = text === null ? false : notesLanded(text, wanted, plan.own); return sent === false ? false : { sent, seen: text }; } };
  }
  if (row.field === "needles") {
    const current = ravelryNeedles(project);
    if (current === null) { await failure(ctx, row, "bad_reply"); return null; }
    const plan = planNeedles({ now: facts, was, current, sizes, crochet, seen: row.seen as number[] | null, sending: sending as number[] | null, accept: row.accept as number[] | null, answer: row.answer as { for: string; value: number[] } | null });
    if (plan.kind === "unedited") { await finish(ctx, row, facts, notes, {}); return null; }
    if (plan.kind === "settled") { await done(plan.wanted, current); return null; }
    if (plan.kind === "ask") { await ask({ words: splitGear(facts.gear).needles || (facts.gear ?? ""), ids: plan.partial }); return null; }
    if (plan.kind === "changed") { await differs(plan.ravelry, plan.wanted); return null; }
    return { row, body: plan.body, wanted: plan.wanted, current, landed: (after) => { const ids = ravelryNeedles(after); return ids && sameIds(ids, plan.wanted) ? { sent: plan.wanted, seen: ids } : false; } };
  }
  const current = ravelryGauge(project);
  if (current === null) { await failure(ctx, row, "bad_reply"); return null; }
  const last = row.sent as unknown as GaugeValue | null, seen = row.seen as unknown as GaugeValue | null;
  const plan = planGauge({ now: facts, was, current, sizes, crochet, last, seen, sending: sending as GaugeValue | null,
    accept: row.accept as unknown as GaugeValue | null, answer: row.answer as unknown as { for: string; value: GaugeValue } | null });
  if (plan.kind === "unedited") { await finish(ctx, row, facts, notes, {}); return null; }
  if (plan.kind === "settled") { const known = gaugeKnown(current, plan.wanted, {}, last, seen); await done(known.sent, known.seen); return null; }
  if (plan.kind === "ask") {
    await ask({ words: [splitGear(facts.gear).gauge || (facts.row_gauge === null ? facts.gear : null), facts.row_gauge !== null ? `row gauge ${facts.row_gauge} per inch` : null].filter(Boolean).join(" · "), gauge: plan.partial });
    return null;
  }
  if (plan.kind === "changed") { await differs(plan.ravelry, plan.wanted); return null; }
  return { row, body: plan.body, wanted: plan.wanted, current, landed: (after) => {
    const value = ravelryGauge(after);
    const shows = value && sameGauge({ ...value, ...Object.fromEntries(GAUGE_KEYS.filter((key) => !(key in plan.body)).map((key) => [key, null])) } as GaugeValue, { ...NO_GAUGE, ...plan.body } as GaugeValue);
    return value && shows ? gaugeKnown(value, plan.wanted, plan.body, last, seen) : false;
  } };
}

/** The field is done. A newer edit since keeps it waiting, with what was just sent as its new starting point. */
async function finish(ctx: Ctx, row: EditRow, facts: GearFacts, notes: { id: string }[], values: Update) {
  const kept = row.field === "notes" ? { note_ids: row.note_ids.filter((id) => notes.some((note) => note.id === id)) } : {};
  if (await patch(ctx, row, { ...CLEAN, state: "idle", ...kept, ...values })) return;
  const { error } = await table(ctx).update({ sending: null, answer: null, accept: null, ...values, ...(row.field === "notes" ? {} : { was: json(facts) }) })
    .eq("user_id", ctx.userId).eq("project_id", ctx.projectId).eq("ravelry_id", row.ravelry_id).eq("field", row.field);
  if (error) throw error;
}

const currentOf = (field: EditField, project: RavelryJson): unknown => (field === "notes" ? ravelryNotes(project) : field === "needles" ? ravelryNeedles(project) : ravelryGauge(project));
const wantedOf = (field: EditField, wanted: unknown) => (field === "notes" ? (wanted as { sent: SentNotes | null }).sent?.text ?? "" : wanted);
const same = (field: EditField, a: unknown, b: unknown) => (field === "notes" ? sameNotes(a as string, b as string) : field === "needles" ? sameIds(a as number[], b as number[]) : sameGauge(a as GaugeValue, b as GaugeValue));
function changedDetail(field: EditField, ravelry: unknown, wanted: unknown, sizes: NeedleSize[]): ChangedDetail {
  const words = (value: unknown) => (field === "notes" ? (value as string).trim() || "nothing" : field === "gauge" ? gaugeWords(value as GaugeValue)
    : (value as number[]).map((id) => sizes.find((size) => size.id === id)?.text ?? `size ${id}`).join(", ") || "none");
  return { id: randomUUID(), ravelry, ravelry_words: words(ravelry), baseline_words: words(wanted) };
}
/** What a send changed beside its own fields, in words ("Yarn and Status"), or null. */
function othersChanged(before: RavelryJson, after: RavelryJson, keys: string[]): string | null {
  const others = changedFields(before, after, { status_id: null, finished: false }).filter((field) => !keys.includes(field.key));
  return others.length ? changedLabelsText(others) : null;
}
async function checkRead(client: RavelryClient, ravelryId: number): Promise<RavelryJson | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, checkWaitMs()));
    try { return await client.getProject(ravelryId); }
    catch (error) { if (!(error instanceof RavelryError)) throw error; if (error.kind === "key" || error.kind === "gone") return null; }
  }
  return null;
}
export const EDIT_COPY_PREFIX = "Ravelry copy before an edit · ";
/** Send's copy, for an automatic one: the whole project as Ravelry returned it, read back by `readCopyNote`. */
function editCopyNote(name: string, project: RavelryJson, body: FieldUpdate, at: Date) {
  const when = at.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
  return {
    title: `${`${EDIT_COPY_PREFIX}${name} · ${when}`.slice(0, 180)}${COPY_UNCHECKED}`,
    body: [
      `The Ravelry project "${typeof project.name === "string" ? project.name : name}" exactly as Ravelry returned it right before Baseline sent an edit (${at.toISOString()}).`,
      "Baseline keeps it so anything Ravelry changed by mistake can be put back by hand on ravelry.com.",
      // Same line as a progress send's, so one reader does both; the 0 here is never sent.
      `Sending: ${JSON.stringify({ progress: 0, fields: Object.keys(body) })}`,
      "", "```json", JSON.stringify(project, null, 2).replace(/```/g, "`\u200b``"), "```",
    ].join("\n"),
  };
}

// ── What Brent answers ───────────────────────────────────────────────────────
const refuse = (status: number, reason: string, message: string) => new RavelryRefusal(status, reason, message);
const MOVED = "That changed since you opened this. Here is how it stands now.";
async function rowOf(ctx: Ctx, body: Record<string, unknown>, state: "changed" | "ask" | null): Promise<EditRow> {
  const rows = await editRows(ctx.supabase, ctx.userId, ctx.projectId);
  const row = rows?.find((entry) => entry.ravelry_id === body.ravelry_id && entry.field === body.field);
  if (!row) throw refuse(404, "not_found", "There is no such edit on this project.");
  if (state && (row.state !== state || (row.detail as { id?: string } | null)?.id !== body.id)) throw refuse(409, "changed", MOVED);
  return row;
}
const answered = async (moved: Promise<boolean>) => { if (!await moved) throw refuse(409, "changed", MOVED); };

function readAnswer(field: EditField, value: unknown, sizes: NeedleSize[]): number[] | GaugeValue {
  if (field === "needles") {
    if (!Array.isArray(value) || value.length > 40 || !value.every((id) => sizes.some((size) => size.id === id))) throw refuse(400, "bad_body", "Pick from Ravelry's sizes.");
    return [...new Set(value as number[])].sort((a, b) => a - b);
  }
  const given = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const amount = (key: string) => {
    const n = given[key] ?? null;
    if (n !== null && (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 1000)) throw refuse(400, "bad_body", "Gauge numbers are more than 0 and at most 1,000.");
    return n as number | null;
  };
  const pattern = given.gauge_pattern ?? null;
  if (pattern !== null && (typeof pattern !== "string" || pattern.length > 100)) throw refuse(400, "bad_body", "The stitch pattern is at most 100 characters.");
  const out: GaugeValue = { gauge: amount("gauge"), row_gauge: amount("row_gauge"), gauge_divisor: amount("gauge_divisor"), gauge_pattern: (pattern as string | null)?.trim() || null };
  if ((out.gauge !== null || out.row_gauge !== null) && ![1, 2, 4].includes(out.gauge_divisor ?? 0)) throw refuse(400, "bad_body", "Say whether that is over 1, 2 or 4 inches.");
  return out.gauge === null && out.row_gauge === null ? { ...NO_GAUGE, gauge_pattern: out.gauge_pattern } : out;
}

/**
 * POST …/ravelry/edits: { action: "run", force? } sends what is due (or, with force, what is waiting); "keep" settles a
 * field that changed on Ravelry ("ravelry": Ravelry stays as it is and this edit isn't sent; "baseline": Baseline's goes
 * there, if Ravelry still shows what he was shown); "answer" gives the sizes or the gauge of words that couldn't be read,
 * or leaves Ravelry as it is (value null); "seen" puts a warning away. Every reply is how the edits stand now.
 */
export async function ravelryEditsAction(ctx: Ctx, raw: unknown) {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const keys: Record<string, string[]> = { run: ["force"], keep: ["ravelry_id", "field", "id", "stays"], answer: ["ravelry_id", "field", "id", "value"], seen: ["ravelry_id", "field"] };
  const action = String(body.action);
  if (!Object.hasOwn(keys, action) || Object.keys(body).some((key) => key !== "action" && !keys[action].includes(key))) throw refuse(400, "bad_body", "Unknown action or field.");
  let force = body.force === true;
  if (action === "keep") {
    if (body.stays !== "ravelry" && body.stays !== "baseline") throw refuse(400, "bad_body", "stays must be ravelry or baseline.");
    const row = await rowOf(ctx, body, "changed"), shown = json((row.detail as unknown as ChangedDetail).ravelry);
    await answered(patch(ctx, row, body.stays === "ravelry" ? { ...CLEAN, state: "idle", sent: null, seen: shown, ...(row.field === "notes" ? { note_ids: [] } : {}) }
      : { state: "waiting", accept: shown, detail: null, tries: 0, next_try_at: null }));
    force = body.stays === "baseline";
  } else if (action === "answer") {
    const row = await rowOf(ctx, body, "ask");
    if (row.field === "notes") throw refuse(400, "bad_body", "Notes have nothing to pick.");
    if (body.value === null || body.value === undefined) await answered(patch(ctx, row, { ...CLEAN, state: "idle" }));
    else {
      const craft = await ctx.supabase.from("craft_projects").select("craft, gear, row_gauge").eq("user_id", ctx.userId).eq("project_id", ctx.projectId).single();
      if (craft.error) throw craft.error;
      const facts: GearFacts = { gear: craft.data.gear ?? null, row_gauge: craft.data.row_gauge === null || craft.data.row_gauge === undefined ? null : Number(craft.data.row_gauge) };
      const value = readAnswer(row.field, body.value, row.field === "needles" ? await ravelrySizes(ctx.client, craft.data.craft, ctx.now()) : []);
      await answered(patch(ctx, row, { state: "waiting", answer: json({ for: row.field === "needles" ? splitGear(facts.gear).needles : gaugeKey(facts), value }), detail: null, tries: 0, next_try_at: null }));
      force = true;
    }
  } else if (action === "seen") {
    const row = await rowOf(ctx, body, null);
    const { error } = await table(ctx).update({ warning: null }).eq("user_id", ctx.userId).eq("project_id", ctx.projectId).eq("ravelry_id", row.ravelry_id).eq("field", row.field);
    if (error) throw error;
  }
  if (action === "run" || force) await runRavelryEdits(ctx, { force });
  return { edits: editsView(await editRows(ctx.supabase, ctx.userId, ctx.projectId), ravelryEditsOn()) };
}
