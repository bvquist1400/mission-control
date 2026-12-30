"use client";
/**
 * Craft slice 4 step B: the repeat's lines, one open at a time (mock-craft-v4-editor). The same lines in Edit section and
 * in Convert's preview, so a repeat of two or more rows is seen and fixed before anything is converted (F2).
 */
import { useState } from "react";
import { Icon, Words } from "@/components/craft/CraftChrome";
import type { RowWord } from "@/lib/craft/actions";
import {
  LINE_WORDS_MAX, REPEAT_LINES_MAX, changeText, convertEstimate, convertLines, listedOnce, stitchName, stitchSlug,
  type ConvertEdit, type ConvertibleSection, type RepeatLine,
} from "@/lib/craft/section-edit";
import "./craft-edit.css";

const Word = (word: RowWord) => (word === "round" ? "Round" : "Row");

/** A whole number with − and +; what is typed stays as typed until it is a number. */
export function Stepper({ label, value, onChange, min = -1000, max = 1000, disabled }: { label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; disabled?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  const step = (by: number) => { setTyped(null); onChange(Math.min(max, Math.max(min, (Number.isFinite(value) ? value : 0) + by))); };
  return (
    <div className="ce-field">
      <span className="ce-legend" aria-hidden="true">{label}</span>
      <div className="ce-stepper">
        <button type="button" onClick={() => step(-1)} disabled={disabled} aria-label={`${label}: one fewer`}><Icon name="minus" /></button>
        <input inputMode="numeric" aria-label={label} disabled={disabled} value={typed ?? (Number.isFinite(value) ? String(value) : "")}
          onChange={(event) => { const text = event.target.value; setTyped(text); onChange(/^\s*-?\d+\s*$/.test(text) ? Number(text) : Number.NaN); }}
          onBlur={() => { if (Number.isFinite(value)) setTyped(null); }} />
        <button type="button" onClick={() => step(1)} disabled={disabled} aria-label={`${label}: one more`}><Icon name="plus" /></button>
      </div>
    </div>
  );
}

/** One line: its words, its stitch, and the stitches it adds or takes off. `wordsOnly`: a section already marked reached. */
export function LineForm({ word, line, onChange, wordsOnly, disabled }: { word: RowWord; line: RepeatLine; onChange: (line: RepeatLine) => void; wordsOnly?: boolean; disabled?: boolean }) {
  const [stitch, setStitch] = useState(() => stitchName(line.stitch_type));
  return (
    <>
      <label className="ce-field">{Word(word)} instructions
        <textarea rows={3} maxLength={LINE_WORDS_MAX} value={line.words} disabled={disabled} onChange={(event) => onChange({ ...line, words: event.target.value })} />
      </label>
      {!wordsOnly && (
        <>
          <label className="ce-field">Stitch (optional)
            <input value={stitch} maxLength={40} disabled={disabled} onChange={(event) => { setStitch(event.target.value); onChange({ ...line, stitch_type: stitchSlug(event.target.value) }); }} />
          </label>
          <Stepper label="Stitches added or taken off" value={line.stitch_change} disabled={disabled} onChange={(value) => onChange({ ...line, stitch_change: value })} />
          {Number.isFinite(line.stitch_change) && <p className="ce-sub">{changeText(line.stitch_change)} on this {word}.</p>}
        </>
      )}
    </>
  );
}

/** A list row's face: its number, words and what it does to the stitches. */
export function LineFace({ number, title, small }: { number: number; title: string; small: string }) {
  return (
    <>
      <span className="ce-num" aria-hidden="true">{number}</span>
      <span className="ce-line-words"><Words text={title} /><small>{small}</small></span>
      <Icon name="pen" />
    </>
  );
}
export const lineSmall = (line: RepeatLine) => [stitchName(line.stitch_type), changeText(line.stitch_change || 0)].filter(Boolean).join(" · ");

/** The lines, each opening in place (Convert's preview, which is already a sheet). */
function InlineLines({ word, lines, onChange, disabled }: { word: RowWord; lines: RepeatLine[]; onChange: (lines: RepeatLine[]) => void; disabled?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <ol className="ce-lines">
        {lines.map((line, i) => (
          <li key={i}>
            <button type="button" className="ce-line" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
              <LineFace number={i + 1} title={line.words || `${Word(word)} ${i + 1}: no words yet`} small={lineSmall(line)} />
            </button>
            {open === i && (
              <div className="ce-open">
                <LineForm word={word} line={line} disabled={disabled} onChange={(next) => onChange(lines.map((entry, at) => (at === i ? next : entry)))} />
                <div className="ce-row">
                  {lines.length > 1 && <button type="button" className="ce-text" onClick={() => { setOpen(null); onChange(lines.filter((_, at) => at !== i)); }}>Remove this {word}</button>}
                  <button type="button" className="ce-text" onClick={() => setOpen(null)}>Done</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ol>
      {lines.length < REPEAT_LINES_MAX && (
        <button type="button" className="ce-text ce-add" disabled={disabled}
          onClick={() => { setOpen(lines.length); onChange([...lines, { words: "", stitch_type: lines[lines.length - 1]?.stitch_type ?? null, stitch_change: 0 }]); }}>
          <Icon name="plus" />Add {word}
        </button>
      )}
    </>
  );
}

/** Under a section in Convert's preview: the repeat he will count, and about how many of them. */
export function ConvertRepeatFields({ section, edit, onEdit, disabled }: { section: ConvertibleSection; edit: ConvertEdit | undefined; onEdit: (edit: ConvertEdit) => void; disabled?: boolean }) {
  const word: RowWord = section.row_word === "round" ? "round" : "row";
  const lines = convertLines(section, edit);
  const estimate = edit?.estimate ?? String(convertEstimate(section, edit) ?? "");
  return (
    <div className="ce-convert">
      <p className="ce-head"><b>The repeat</b><small>{lines.length} {lines.length === 1 ? word : `${word}s`}</small></p>
      <InlineLines word={word} lines={lines} disabled={disabled} onChange={(next) => onEdit({ ...edit, lines: next })} />
      <label className="ce-field">About how many repeats?
        <input inputMode="numeric" value={estimate} disabled={disabled} onChange={(event) => onEdit({ ...edit, estimate: event.target.value })} />
      </label>
      <p className="ce-sub">{listedOnce(section, edit) ? "Leave it empty if you don’t know. " : ""}The estimate helps Pace. You decide when to mark this section reached.</p>
    </div>
  );
}
