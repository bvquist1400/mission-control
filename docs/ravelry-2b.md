# Ravelry 2b Release A: edits go to Ravelry by themselves

Baseline 7a6176f8, migration 088. To be folded into CLAUDE.md later. Releases B and C (yarn, usage) are not built.

- **What goes.** On a craft project linked to Ravelry, an edit to the needles line, the gauge in that same line, the row
  gauge or a craft note goes to the matching Ravelry field: `needle_sizes`; `gauge`, `row_gauge`, `gauge_divisor`,
  `gauge_pattern`; `private_notes`. Only the fields that were edited and differ are sent. Progress and status keep the
  Send button. Nothing is deleted on Ravelry, no yarn, no public notes, no bulk change, and no MCP tool sends (105 tools).
- **Decided by Brent, 12/30/2026.** (1) Only notes added or changed after go-live are sent; older notes stay in Baseline
  only. (2) "Keep Ravelry's" leaves Baseline's own words as they are, so the two can differ.
- **Which Ravelry project** (`craft_ravelry_target`). A note on a linked piece: that piece's. Anything else: the whole
  project's link, else the only link. Several linked pieces and no whole-project link: the needles line goes nowhere.
  A link whose piece is gone (Reset, or the piece removed) never becomes the whole project's. The rule tells it by
  `updated_at` ≠ `created_at` on a link without a piece, so code must insert and delete `craft_links`, never update one.
- **Linked elsewhere since.** The target is worked out again when a run starts and once more right before the write. An
  edit whose piece (or line) is no longer linked to that Ravelry project is dropped, not moved to the new one: only edits
  made after a link go there. Words already on the old project stay; when a later edit there would take a moved note's
  words out, that is `changed` and Brent picks. A dropped note doesn't come back when its piece is linked back.
- **Marking (088).** Triggers on `craft_projects` (gear, row_gauge) and `craft_notes` mark the field `waiting` in the
  edit's own transaction, whoever made it. They swallow their own errors and wait a second at most for a lock, so an
  edit is never stopped; one that couldn't be marked is saved but not queued (the next edit of that field is). One row in
  `craft_ravelry_sync` per project, Ravelry project and field: `sent` (what Baseline last put there), `seen` (how Ravelry
  showed it), `sending` (a write not yet checked), `was` (the line before the first unsent edit; for notes, the pieces of
  the removed ones), `note_ids` (the notes Baseline carries). No backfill: notes and lines from before 088 are never sent. A write of `gear` that is Ravelry's own
  words (the import) must go through `craft_set_gear_from_ravelry`, or it would be sent back.
- **When it goes.** `sendEditsLater` (`src/lib/ravelry/edits-later.ts`) runs behind the save's reply with Next's `after`
  and waits 20 s (`QUIET_MS`); a newer edit takes the turn over, so edits close together are one write. If that run is
  lost or Ravelry is down, the open craft page asks again (`useRavelryEdits`), at the row's own time (1, 5, 15, then 60
  minutes). There is no cron: with the page closed, a failed send waits until the page is next opened, or the next edit.
  Retries have no total limit, and one field that is due takes every waiting field of that Ravelry project along.
  A route that saves one of these fields must call `sendEditsLater` and export `maxDuration = 90`.
- **One send** (`runRavelryEdits`, `src/lib/ravelry/edits.ts`). One at a time per Ravelry project, also when two craft
  projects share it: a row in `craft_ravelry_claims` with the run's own token (2 minutes, checked again before the
  write; only that token lets it go). Claim → read the rows again → read the project → plan each field → save the full
  copy as a note → write down `sending` → look at the links again → one POST → check read → compare. A write without a sure answer is never repeated
  blind. It waits while a progress Send is running or unchecked, because that Send compares every field with its own copy.
- **Changed on Ravelry.** Ravelry's field is neither what Baseline last saw nor what it wants there → state `changed`;
  Brent picks. "Keep Ravelry's" sends nothing and changes nothing in Baseline. "Send Baseline's" goes only if Ravelry
  still shows what he was shown (for notes, see the rule below: words of Baseline's that he rewrote there are his, so that
  is not offered). The first edit of a field starts from the line before it, so a Ravelry field that says
  something else is a question too. An empty Ravelry field is filled.
- **Reading words** (`src/lib/ravelry/fields.ts`, pure). Sizes are looked up in Ravelry's own list (`GET
  /needles/sizes.json`, cached a day). Anything that doesn't read one way only becomes `ask`: Brent picks the size or
  fills in the numbers, and his line stays as typed. A field is never cleared because a line stopped reading.
- **Notes.** Word for word, a blank line apart, after what is already in the private notes. Baseline finds its own text by
  exact words and place; if they were changed, moved among twins or are gone, that is `changed`, never a guess. The same
  when Ravelry stores a note differently (it may drop an emoji) or a write couldn't be checked: `sending` keeps the text
  before and after it, and `stored` what the check read showed Ravelry had made of Baseline's words.
- **The rule for the private notes.** A write replaces only words known to be Baseline's, found there exactly as Baseline
  sent them or as the check read showed Ravelry had stored them, and every other character is kept. Words are added only
  where none of Baseline's can be: nothing of Baseline's was there yet, or the text is exactly as it was without them.
  When neither is sure, nothing is taken out and nothing is added, also after "Send Baseline's": the field stays
  `changed` (`lost`) and the sheet says that Baseline can't tell which words are its own.
- **Gauge.** Only the parts an edit changed go (the inches go with a count). A part he left alone, or kept Ravelry's of,
  is never sent along with another.
- **Known limits.** Not built; with Brent to accept (12/30/2026).
  - An unlink or relink that is saved in the moment between the last look at the links and the write (one database call)
    still lets that one write go to the Ravelry project it was linked to until then.
  - If Ravelry saves a write only after Baseline gave up waiting for it (more than 10 s) and another craft project linked
    to the same Ravelry project writes its notes in between, the late one can replace that other project's note there.
  - Marking waits at most a second per lock, but a save that has already used up nearly all of the database's time limit
    can still run out of it while marking waits, and then the edit itself isn't saved and shows an error.
- **Off switch.** Set `RAVELRY_AUTO_SEND` to `off` in Vercel (Production) and redeploy. Every automatic send stops, taps
  included; edits still save and wait, and the line says "Edits: Not sent, turned off". Remove it and redeploy: what
  waited goes when each craft page is next opened. Progress Send is not affected.
- **Who.** Only `RAVELRY_OWNER_ID`, from the browser or through the assistant's OAuth sign-in (`ravelryEditGate`). An edit
  by a machine key or bearer token is saved and waits for the page. The edits route itself takes only his browser session.
- **Deploy order.** 088 before the app. Rollback: app first, then `088_craft_ravelry_edits.down.sql`.
- **Between 088 and the app.** The live app keeps working, but it knows nothing of 088: its import ("Import again", "Use
  Ravelry's") writes the needles line as if Brent had typed it, and an edit waits. So during the release: no linking, no
  import, no edits of needles, gauge or notes on a linked project, until the new app is live. There is no guard in code.
  Before the app is pushed, look; this should list nothing:

  ```sql
  SELECT s.project_id, p.name, s.field, s.ravelry_id, s.state, s.edited_at FROM craft_ravelry_sync s JOIN projects p ON p.id = s.project_id ORDER BY s.edited_at;
  ```

  A row there is an edit (or an import) made in between. If Brent typed it, leave it: it goes when that craft page is
  next open. If it was an import, or he doesn't want it sent, clear it before the app goes live (nothing has been sent
  yet, so this only forgets the mark; the needles line and the notes stay): `DELETE FROM craft_ravelry_sync;`
- **Tests.** `npm run test:ravelry-2b` (offline; part of `test:ravelry`), `npm run test:craft-088-db` (local stack,
  `CRAFT_TEST_*`). Suites that roll 071 or 083–087 off take 088 off first (`scripts/fixtures/craft/slice4-087.mjs`).
  No test may call Ravelry.
