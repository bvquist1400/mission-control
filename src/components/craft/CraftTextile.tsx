/**
 * Craft slice 2 Part C: the textile band at the top of the Pattern tab, the mock's `artwork()` (mock-craft-v3-clay) as a
 * component: knitted mittens, a scarf or a hat with a stranded star, by the project's name; for anything else the yarn line
 * and stars alone. A picture in the mock's own terracotta, moss and cream, the same in light and dark (craft-counter.css
 * dims it in dark, as the mock does).
 */
import { textileFor, type Textile } from "@/lib/craft/pattern-view";

const COLOURS = { mittens: ["#b25534", "#843d29", "#d68b63", "#ffefd4"], scarf: ["#567362", "#314e46", "#92aca1", "#f2e6ce"], hat: ["#b35444", "#8c4035", "#d59374", "#fff0dc"] } as const;
const STARS = [[42, 66, 6], [63, 187, 4], [105, 115, 3], [140, 40, 8], [202, 184, 4], [297, 46, 4], [309, 205, 6], [434, 21, 4], [498, 121, 5], [554, 40, 7], [581, 163, 4], [605, 82, 3], [90, 28, 2]];
const YARN = "#bf785c", GROUND = "#f1e4d5";
const n = (value: number) => String(Math.round(value * 10) / 10);

/** The star motif: one V per knitted stitch, 23 across and 27 down, gathered into one path per colour. */
function motif([base, , petal, cream]: readonly string[]): [string, string][] {
  const paths = new Map<string, string>();
  for (let i = 0; i < 23; i++) for (let j = 0; j < 27; j++) {
    const d = Math.abs(i - 11), s = Math.abs(j - 13);
    const star = (d === s && d <= 4) || (d + s === 5 && Math.min(d, s) < 2) || (d === 0 && s <= 4) || (s === 0 && d <= 4) || (d === 2 && s <= 2) || (s === 2 && d <= 2) || (d >= 7 && d + s === 10) || (d >= 8 && d - s === 8);
    const colour = j === 4 || j === 22 ? cream : j === 6 || j === 20 ? petal : j === 5 || j === 21 ? (i % 2 ? base : cream)
      : j >= 8 && j <= 18 && star ? cream : (j === 7 || j === 19) && i % 3 === 1 ? cream : j >= 9 && j <= 17 && d === 6 && s === 0 ? petal
        : (j < 4 || j > 22) && i % 4 === j % 4 && j % 2 === 1 ? cream : null;
    if (colour) paths.set(colour, `${paths.get(colour) ?? ""}M${n(i * 4.6 - .6)} ${n(j * 4.7 + 1.5)}l1.6 3.1 1.6-3.1`);
  }
  return [...paths];
}

function Scene({ type }: { type: NonNullable<Textile> }) {
  const [base, shade, petal, cream] = COLOURS[type];
  return (
    <>
      <defs>
        <pattern id="ckt-knit" width="4.6" height="4.7" patternUnits="userSpaceOnUse"><path d="M.5.1 2.3 4 4.1.1" stroke="#fff2df" opacity=".26" strokeWidth="1.1" fill="none" /><path d="M2.3 0v2" stroke="#200d1b" opacity=".3" /></pattern>
        <linearGradient id="ckt-wool"><stop stopColor={shade} /><stop offset=".36" stopColor={base} /><stop offset=".78" stopColor={base} /><stop offset="1" stopColor={shade} /></linearGradient>
        <g id="ckt-motif" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" fill="none">{motif(COLOURS[type]).map(([colour, d]) => <path key={colour} stroke={colour} d={d} />)}</g>
        {type === "mittens" && (
          <>
            <path id="ckt-palm" d="M12 142Q6 124 11 87L10 47C11 16 31 4 52 4S95 19 95 46L94 79Q109 55 121 66Q132 76 123 92L91 136L88 143Z" />
            <clipPath id="ckt-clip"><use href="#ckt-palm" /></clipPath>
            <g id="ckt-mitten">
              <use href="#ckt-palm" fill="url(#ckt-wool)" /><use href="#ckt-palm" fill="url(#ckt-knit)" />
              <g clipPath="url(#ckt-clip)"><use href="#ckt-motif" /><path d="M94 78q-16 17-5 36" fill="none" stroke={shade} strokeWidth="2" /></g>
              <rect x="10" y="131" width="84" height="49" rx="6" fill={base} />
              {Array.from({ length: 14 }, (_, i) => <path key={i} d={`M${n(14 + i * 5.8)} 135v40`} stroke={i % 2 ? petal : shade} strokeWidth="3.6" opacity=".67" />)}
              <rect x="10" y="131" width="84" height="49" rx="6" fill="url(#ckt-knit)" /><path d="M13 133h78M14 178h76" stroke={shade} strokeWidth="4" strokeLinecap="round" /><path d="M12 139h80M12 170h80" stroke={cream} strokeWidth="2.4" strokeDasharray="2.6 2" />
            </g>
          </>
        )}
      </defs>
      {type === "mittens" ? <><use href="#ckt-mitten" transform="translate(190 15) rotate(-20 50 90)" /><use href="#ckt-mitten" transform="translate(440 23) scale(-1 1) rotate(-18 50 90)" /></>
        : type === "scarf" ? (
          <g transform="translate(178 9) rotate(-10 115 98)">
            <path fill={base} d="M13 46Q113-10 203 32l9 128-197 17Z" /><path fill="url(#ckt-knit)" d="M13 46Q113-10 203 32l9 128-197 17Z" /><path d="M15 115q100-23 194-10v49q-94-10-194 10Z" fill={shade} />
            <g transform="translate(20 94) scale(.84 .7)"><use href="#ckt-motif" /><use href="#ckt-motif" x="112" /></g><path d="M15 179q108-22 200-9" fill="none" stroke={petal} strokeWidth="7" strokeDasharray="4 4" />
          </g>
        ) : (
          <g transform="translate(236 4) rotate(12 71 110)">
            <path fill={base} d="M0 147Q0 54 70 39Q140 54 140 147Z" /><path fill="url(#ckt-knit)" d="M0 147Q0 54 70 39Q140 54 140 147Z" /><circle cx="70" cy="28" r="24" fill={shade} />
            <g transform="translate(11 50) scale(1.14 .8)"><use href="#ckt-motif" /></g><rect y="139" x="-5" width="150" height="43" rx="7" fill={shade} /><rect y="139" x="-5" width="150" height="43" rx="7" fill="url(#ckt-knit)" />
          </g>
        )}
    </>
  );
}

/** Decoration only: the piece and its sections are named right below it. */
export function CraftTextile({ name }: { name: string }) {
  const type = textileFor(name);
  return (
    <div className="ck-textile" data-art={type ?? "yarn"} aria-hidden="true">
      <svg viewBox="0 0 620 220" preserveAspectRatio="xMidYMid meet" style={{ background: GROUND }}>
        <g stroke={YARN} strokeWidth="2.5" fill="none" strokeLinecap="round"><path d="M-220 165C-75 53 3 189 97 150S157 68 125 92C87 121 157 208 245 175Q329 142 386 176C463 220 545 109 511 84C470 54 478 143 558 123S688 57 850 124" /><path d="M-220 169C-75 57 5 193 98 154M558 127S688 61 850 128" opacity=".5" /></g>
        {STARS.map(([x, y, r], i) => <path key={i} transform={`translate(${x} ${y}) scale(${Math.round((r / 6) * 1000) / 1000})`} d="M0-9Q.5-1 7 0Q1 1 0 9Q-1 1-7 0Q-1-1 0-9" fill={i % 2 ? "#ad765c" : YARN} />)}
        {type && <Scene type={type} />}
      </svg>
    </div>
  );
}
