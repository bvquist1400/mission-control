# Ravelry 2b Release A: edits go to Ravelry by themselves

Baseline 7a6176f8, migration 088. To be folded into CLAUDE.md later. Releases B and C (yarn, usage) are not built.

- **What goes.** On a craft project linked to Ravelry, an edit to the needles line, the gauge in that same line, the row
  gauge or a craft note goes to the matching Ravelry field: `needle_sizes`; `gauge`, `row_gauge`, `gauge_divisor`,
  `gauge_pattern`; `private_notes`. Only the fields that were edited and differ are sent. Progress and status keep the
  Send button. Nothing is deleted on Ravelry, no yarn, no public notes, no bulk change, and no MCP tool sends (105 tools).
- **Which Ravelry project** (`craft_ravelry_target`). A note on a linked piece: that piece's. Anything else: the whole
  project's link, else the only link. Several linked pieces and no whole-project link: the needles line goes nowhere.
- **Marking (088).** Triggers on `craft_projects` (gear, row_gauge) and `craft_notes` mark the field `waiting` in the
  edit's own transaction, whoever made it. They swallow their own errors, so an edit is never stopped. One row in
  `craft_ravelry_sync` per project, Ravelry project and field: `sent` (what Baseline last put there), `seen` (how Ravelry
  showed it), `sending` (a write not yet checked), `was` (the line before the first unsent edit), `note_ids` (the notes
  Baseline carries). No backfill: notes and lines from before 088 are never sent. A write of `gear` that is Ravelry's own
  words (the import) must go through `craft_set_gear_from_ravelry`, or it would be sent back.
- **When it goes.** `sendEditsLater` (`src/lib/ravelry/edits-later.ts`) runs behind the save's reply with Next's `after`
  and waits 20 s (`QUIET_MS`); a newer edit takes the turn over, so edits close together are one write. If that run is
  lost or Ravelry is down, the open craft page asks again (`useRavelryEdits`), at the row's own time (1, 5, 15, then 60
  minutes). There is no cron: with the page closed, a failed send waits until the page is next opened, or the next edit.
  A route that saves one of these fields must call `sendEditsLater` and export `maxDuration = 90`.
- **One send** (`runRavelryEdits`, `src/lib/ravelry/edits.ts`). Claim → read the project → plan each field → save the full
  copy as a note → write down `sending` → one POST → check read → compare. A write without a sure answer is never repeated
  blind. It waits while a progress Send is running or unchecked, because that Send compares every field with its own copy.
- **Changed on Ravelry.** Ravelry's field is neither what Baseline last saw nor what it wants there → state `changed`;
  Brent picks. "Keep Ravelry's" sends nothing and changes nothing in Baseline. "Send Baseline's" goes only if Ravelry
  still shows what he was shown. The first edit of a field starts from the line before it, so a Ravelry field that says
  something else is a question too. An empty Ravelry field is filled.
- **Reading words** (`src/lib/ravelry/fields.ts`, pure). Sizes are looked up in Ravelry's own list (`GET
  /needles/sizes.json`, cached a day). Anything that doesn't read one way only becomes `ask`: Brent picks the size or
  fills in the numbers, and his line stays as typed. A field is never cleared because a line stopped reading.
- **Notes.** Word for word, a blank line apart, after what is already in the private notes. Baseline finds its own text by
  exact words and place; if they were changed, moved among twins or are gone, that is `changed`, never a guess.
- **Off switch.** Set `RAVELRY_AUTO_SEND` to `off` in Vercel (Production) and redeploy. Every automatic send stops, taps
  included; edits still save and wait, and the line says "Edits: Not sent, turned off". Remove it and redeploy: what
  waited goes when each craft page is next opened. Progress Send is not affected.
- **Who.** Only `RAVELRY_OWNER_ID`, from the browser or through the assistant's OAuth sign-in (`ravelryEditGate`). An edit
  by a machine key or bearer token is saved and waits for the page. The edits route itself takes only his browser session.
- **Deploy order.** 088 before the app. Rollback: app first, then `088_craft_ravelry_edits.down.sql`.
- **Tests.** `npm run test:ravelry-2b` (offline; part of `test:ravelry`), `npm run test:craft-088-db` (local stack,
  `CRAFT_TEST_*`). Suites that roll 071 or 083–087 off take 088 off first (`scripts/fixtures/craft/slice4-087.mjs`).
  No test may call Ravelry.
