// Craft slice 4, Part 1: five kinds of project, made up (no live ids, no real text), written the way a person types them
// on the project page: project sections, tasks, and checklist rows. Each is { name, tags, sections: [names],
// tasks: [{ section, title, items: [text | { text, unit_count, work_type }] }] }. Plus test copies of Brent's two real
// shapes, built from the repo's own fixtures (mittens.json; the Christmas Tree Blanket as test-pace.mjs lays it out).
import { readFileSync } from "node:fs";

export const range = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
const task = (section, title, items) => ({ section, title, items });

/** Flat: garter 8 rows, a 2-row seed stitch until it measures 60 in, garter 8 rows. `firstBorder` changes the first border. */
export function scarf({ firstBorder = 8, name = "Made-up seed scarf" } = {}) {
  return {
    name, tags: ["knitting"], sections: ["1. Scarf"],
    tasks: [
      task(0, "Border", ["Cast on 30", ...range(firstBorder, (n) => `Row ${n} · knit`)]),
      task(0, "Seed stitch", ["Row 1 · k1, p1 to end", "Row 2 · p1, k1 to end", "Check: scarf 60 in long?"]),
      task(0, "Last border", range(8, (n) => `Row ${n} · knit`)),
    ],
  };
}
export const SEED_LINES = [{ words: "k1, p1 to end" }, { words: "p1, k1 to end" }];

export const HEEL_ROWS = 24;
/** Two socks: cuff and leg in rounds, heel flap in rows, gusset in rounds, a measured foot, a toe. */
export function socks({ prefixed = false, name = "Made-up socks" } = {}) {
  const of = (i) => (title) => (prefixed ? `Sock ${i + 1} · ${title}` : title);
  return {
    name, tags: ["knitting"], sections: ["1. Sock 1", "2. Sock 2"],
    tasks: [0, 1].flatMap((i) => [
      task(i, of(i)("Cuff"), ["Cast on 64", ...range(4, (n) => `Rnd ${n} · k1, p1 rib`)]),
      task(i, of(i)("Leg"), range(6, (n) => `Rnd ${n} · knit`)),
      task(i, of(i)("Heel flap"), range(HEEL_ROWS, (n) => `Row ${n} · ${n % 2 ? "sl1, k to end" : "sl1, p to end"}`)),
      task(i, of(i)("Gusset"), range(8, (n) => `Rnd ${n} · ${n % 2 ? "decrease at the gusset" : "knit"}`)),
      task(i, of(i)("Foot"), ["Rnd 1 · knit", "Check: foot 7 in from the heel?"]),
      task(i, of(i)("Toe"), range(10, (n) => `Rnd ${n} · decrease for the toe`)),
    ]),
  };
}

/** A body, two sleeves and a yoke, size M written in. The sleeve is the pattern of rule 1b. */
export function sweater({ name = "Made-up sweater" } = {}) {
  const sleeve = ["Cast on 60", "Rnd 1 · Knit around", "Check: sleeve 18 in long?"];
  return {
    name, tags: ["knitting"], sections: ["1. Body", "2. Left sleeve", "3. Right sleeve", "4. Yoke"],
    tasks: [
      task(0, "Body", ["Cast on 200 (size M)", ...range(12, (n) => `Rnd ${n} · knit`)]),
      task(1, "Sleeve", sleeve),
      task(2, "Sleeve", sleeve),
      task(3, "Yoke", range(10, (n) => `Rnd ${n} · knit`)),
    ],
  };
}
/** Rule 1b: "every eighth round six times, then every sixth round four times", 60 stitches, 2 fewer each time. */
export const SLEEVE_STEPS = [
  { every_rows: 8, times: 6, stitch_change: -2, words: "k1, k2tog, knit to last 3, ssk, k1" },
  { every_rows: 6, times: 4, stitch_change: -2, words: "k1, k2tog, knit to last 3, ssk, k1" },
];
export const SLEEVE_ESTIMATE = 84;

const st = (text, work_type, unit_count = 195) => ({ text, unit_count, work_type });
/** Crochet, 195 stitches a row: a chain start, sc, dc, waffle and colourwork, two bands. Rows 1–13. */
export function crochet({ name = "Made-up crochet blanket" } = {}) {
  return {
    name, tags: ["crochet"], sections: ["1. Blanket"],
    tasks: [
      task(0, "Foundation", [st("Chain 196", "chain", 196), st("Row 1: sc in the 2nd chain from the hook and across", "sc"), "Count: 195 stitches"]),
      task(0, "Waffle", [st("Row 2: waffle setup row, dc across", "plain-dc"), ...range(5, (n) => st(`Row ${n + 2}: waffle Row ${n % 2 ? "A" : "B"}`, "waffle")), "Count the last row: 195 stitches"]),
      task(0, "Tree", [...range(6, (n) => st(`Row ${n + 7}: tree chart row ${n}`, "colorwork-dc")), "Count the last row: 195 stitches"]),
    ],
  };
}

/** A hat with no measurement: ribbed brim 8, body 24 (a needle change first), crown 6. */
export function hat({ name = "Made-up plain hat" } = {}) {
  return {
    name, tags: ["knitting"], sections: ["1. Hat"],
    tasks: [
      task(0, "Brim", range(8, (n) => `Rnd ${n} · knit 1, purl 1 around`)),
      task(0, "Body", range(24, (n) => `Rnd ${n} · ${n === 1 ? "Switch to 4 mm needles. Knit every stitch" : "knit every stitch"}`)),
      task(0, "Crown", range(6, (n) => `Rnd ${n} · decrease at each marker`)),
    ],
  };
}

/**
 * The Christmas Tree Blanket's shape, as test-pace.mjs lays it out from the backfill (structure only, made-up words):
 * a swatch (sample), yarn, then the body: a chain of 196 and Row 1, nine bands (waffle 13 rows, tree 19 rows, each
 * ending in a count) and Row 143. 143 rows of 195 stitches.
 */
export function treeBlanket({ name = "Test copy: Christmas Tree Blanket" } = {}) {
  const tasks = [
    task(0, "Swatch: chain 15, two rows of dc", ["Chain 15 and work 2 rows of dc"]),
    task(1, "Buy the yarn", ["Green, cream and brown"]),
    task(2, "Foundation", [st("Chain 196", "chain", 196), st("Row 1: sc in the 2nd chain from the hook and across", "sc"), "Count: 195 stitches"]),
  ];
  let row = 2;
  const bands = [];
  for (let band = 0; band < 9; band++) {
    const waffle = band % 2 === 0;
    const rows = waffle
      ? [st(`Row ${row++}: waffle setup row, dc across`, "plain-dc"), ...range(12, (r) => st(`Row ${row++}: waffle Row ${r % 2 ? "A" : "B"}`, "waffle"))]
      : [st(`Row ${row++} (band row 1): dc across in cream`, "plain-dc"), ...range(18, (r) => st(`Row ${row++} (band row ${r + 1}): 5-wide row`, "colorwork-dc"))];
    const title = waffle ? `Waffle ${band / 2 + 1}` : `Tree ${(band + 1) / 2}`;
    bands.push({ title, from: row - rows.length, to: row - 1 });
    tasks.push(task(2, title, [...rows, "Count the last row: 195 stitches"]));
  }
  tasks.push(task(2, "Final sc row", [st(`Row ${row}: sc across`, "sc")]));
  return { name, tags: ["crochet"], sections: ["1. Swatch", "2. Yarn", "3. Body"], tasks, bands, rows: row };
}

/** mittens.json (the repo's real-shaped copy of the mittens) as a description, keeping its ticks, units and types. */
export function mittens({ name = "Test copy: mittens" } = {}) {
  const data = JSON.parse(readFileSync(new URL("./mittens.json", import.meta.url), "utf8"));
  const sections = [...data.sections].sort((a, b) => a.sort_order - b.sort_order);
  const tasks = [...data.tasks].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return {
    name, tags: data.project.tags, sections: sections.map((s) => s.name),
    tasks: tasks.map((t) => task(sections.findIndex((s) => s.id === t.section_id), t.title,
      data.items.filter((i) => i.task_id === t.id).sort((a, b) => a.sort_order - b.sort_order)
        .map((i) => ({ text: i.text, is_done: i.is_done, ...(i.unit_count ? { unit_count: Number(i.unit_count) } : {}), ...(i.work_type ? { work_type: i.work_type } : {}) })))),
  };
}
