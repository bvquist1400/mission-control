// Shared MCP input rules (MCP task edits, slice 1; Baseline task 19dd1b36).
//
// - mcpBoolean(): every boolean tool param. Takes a real boolean or the text
//   "true"/"false" (any case, surrounding spaces ignored), because some AI
//   assistant clients send flags as text; anything else is still refused. The
//   advertised JSON schema stays {"type":"boolean"} (zod renders a preprocess
//   by its inner schema), so well-behaved clients see no change.
//   test:mcp-task-edits walks every tool's schema and fails on a plain
//   z.boolean(), so new params must use this.
// - installPlainInputErrors(): when a tool's input fails validation, the
//   error text is one plain line per bad param ("owner: expected "brent" or
//   "agent", got "Brent"") instead of zod's JSON dump. Same reply shape as
//   before (a CallToolResult with isError: true and the McpError text).
// - compactTaskList(): list_tasks' opt-in short rows.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

const TEXT_BOOLEAN = /^(true|false)$/i;

/** "true"/"false" text (any case, trimmed) becomes a boolean; every other value passes through unchanged. */
export function coerceTextBoolean(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!TEXT_BOOLEAN.test(trimmed)) return value;
  return trimmed.toLowerCase() === 'true';
}

/** The one boolean schema for MCP tool params (see the file comment). */
export function mcpBoolean() {
  return z.preprocess(coerceTextBoolean, z.boolean());
}

// ── One-line input errors ────────────────────────────────────────────────

type PathKey = string | number | symbol;

interface IssueLike {
  code?: string;
  path?: PathKey[];
  message?: string;
  input?: unknown;
  expected?: string;
  values?: unknown[];
  errors?: IssueLike[][];
  origin?: string;
  minimum?: number | bigint;
  maximum?: number | bigint;
  inclusive?: boolean;
  format?: string;
  pattern?: string;
  keys?: string[];
}

function renderPath(path: PathKey[]): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') out += `[${key}]`;
    else out += out ? `.${String(key)}` : String(key);
  }
  return out || 'arguments';
}

function renderInput(input: unknown): string {
  if (input === undefined) return 'nothing';
  if (input === null) return 'null';
  if (typeof input === 'string') {
    const shown = input.length > 60 ? `${input.slice(0, 57)}...` : input;
    return JSON.stringify(shown);
  }
  if (typeof input === 'number' || typeof input === 'boolean' || typeof input === 'bigint') return String(input);
  if (Array.isArray(input)) return 'a list';
  return 'an object';
}

const TYPE_WORDS: Record<string, string> = {
  boolean: 'true or false',
  string: 'text',
  number: 'a number',
  int: 'a whole number',
  bigint: 'a whole number',
  array: 'a list',
  object: 'an object',
  record: 'an object',
  null: 'null',
  date: 'a date',
  tuple: 'a list',
};

function joinAlternatives(items: string[]): string {
  const unique = [...new Set(items)];
  if (unique.length <= 1) return unique[0] ?? 'a valid value';
  return `${unique.slice(0, -1).join(', ')} or ${unique[unique.length - 1]}`;
}

/** What one issue at the param itself accepts, as a list of alternatives. */
function alternativesOf(issue: IssueLike): string[] | null {
  if (issue.code === 'invalid_type' && issue.expected) {
    if (issue.expected === 'boolean') return ['true', 'false'];
    return [TYPE_WORDS[issue.expected] ?? issue.expected];
  }
  if (issue.code === 'invalid_value' && Array.isArray(issue.values)) {
    return issue.values.map((value) => (typeof value === 'string' ? JSON.stringify(value) : String(value)));
  }
  return null;
}

/** Words for zod's string formats (an unknown one is named as it is). */
const FORMAT_WORDS: Record<string, string> = {
  uuid: 'a UUID',
  guid: 'a UUID',
  email: 'an email address',
  url: 'a URL',
  datetime: 'an ISO date-time (e.g. 2026-11-25T17:00:00Z)',
  date: 'a date YYYY-MM-DD',
  time: 'a time HH:MM',
};

/** Patterns whose meaning has plain words (the section dates' /^\d{4}-\d{2}-\d{2}$/). */
const PATTERN_WORDS: Record<string, string> = {
  '/^\\d{4}-\\d{2}-\\d{2}$/': 'a date YYYY-MM-DD',
};

/**
 * A regex or format failure says what format the param takes: plain words for a known
 * format or pattern, else the schema's own message (when the schema set one), else the
 * pattern itself, so the line never loses what the base error carried.
 */
function formatText(issue: IssueLike): string {
  if (issue.format === 'regex') {
    const known = issue.pattern ? PATTERN_WORDS[issue.pattern] : undefined;
    if (known) return `expected ${known}`;
    const message = issue.message ?? '';
    if (message && !message.startsWith('Invalid string: must match pattern')) return message;
    return issue.pattern ? `expected text matching ${issue.pattern}` : 'expected a valid value';
  }
  if (issue.format) return `expected ${FORMAT_WORDS[issue.format] ?? `a ${issue.format}`}`;
  return 'expected a valid value';
}

function sizeText(issue: IssueLike, bound: 'min' | 'max'): string {
  const limit = bound === 'min' ? issue.minimum : issue.maximum;
  const word = bound === 'min' ? 'at least' : 'at most';
  const strict = issue.inclusive === false;
  switch (issue.origin) {
    case 'string':
      return `expected ${word} ${limit} characters`;
    case 'array':
    case 'set':
      return `expected ${word} ${limit} items`;
    default:
      if (strict) return `expected a number ${bound === 'min' ? 'above' : 'below'} ${limit}`;
      return `expected a number ${word} ${limit}`;
  }
}

function gotSize(issue: IssueLike): string {
  const input = issue.input;
  if ((issue.origin === 'string') && typeof input === 'string') return String(input.length);
  if ((issue.origin === 'array' || issue.origin === 'set') && Array.isArray(input)) return `${input.length} items`;
  return renderInput(input);
}

function formatIssue(issue: IssueLike, prefix: PathKey[]): string[] {
  const path = [...prefix, ...(issue.path ?? [])];
  const where = renderPath(path);

  switch (issue.code) {
    case 'invalid_type': {
      const expected = joinAlternatives(alternativesOf(issue) ?? ['a valid value']);
      if (issue.input === undefined) return [`${where}: required, expected ${expected}`];
      return [`${where}: expected ${expected}, got ${renderInput(issue.input)}`];
    }
    case 'invalid_value':
      return [`${where}: expected ${joinAlternatives(alternativesOf(issue) ?? [])}, got ${renderInput(issue.input)}`];
    case 'invalid_union': {
      const branches = issue.errors ?? [];
      // A branch that failed deeper (e.g. an object missing a field) is the
      // closest match: report its own lines.
      const deeper = branches.find((branch) => branch.length > 0 && branch.every((child) => (child.path ?? []).length > 0));
      if (deeper) return deeper.flatMap((child) => formatIssue(child, path));
      const alternatives: string[] = [];
      for (const branch of branches) {
        for (const child of branch) {
          const options = alternativesOf(child);
          if (options) alternatives.push(...options);
        }
      }
      if (alternatives.length === 0) return [`${where}: ${issue.message ?? 'invalid value'}, got ${renderInput(issue.input)}`];
      if (issue.input === undefined) return [`${where}: required, expected ${joinAlternatives(alternatives)}`];
      return [`${where}: expected ${joinAlternatives(alternatives)}, got ${renderInput(issue.input)}`];
    }
    case 'too_small':
      return [`${where}: ${sizeText(issue, 'min')}, got ${gotSize(issue)}`];
    case 'too_big':
      return [`${where}: ${sizeText(issue, 'max')}, got ${gotSize(issue)}`];
    case 'invalid_format':
      return [`${where}: ${formatText(issue)}, got ${renderInput(issue.input)}`];
    case 'not_multiple_of':
      return [`${where}: ${issue.message ?? 'invalid number'}, got ${renderInput(issue.input)}`];
    case 'unrecognized_keys':
      return (issue.keys ?? []).map((key) => `${renderPath([...path, key])}: not a parameter of this tool`);
    default:
      return [`${where}: ${issue.message ?? 'invalid value'}`];
  }
}

/** One plain line per bad param, in the order zod found them, duplicates dropped. */
export function formatMcpInputIssues(issues: readonly unknown[]): string[] {
  const lines = issues.flatMap((issue) => formatIssue(issue as IssueLike, []));
  return [...new Set(lines)];
}

interface SafeParser {
  safeParseAsync: (data: unknown, params?: { reportInput?: boolean }) => Promise<
    { success: true; data: unknown } | { success: false; error: { issues: readonly unknown[] } }
  >;
}

function isSafeParser(value: unknown): value is SafeParser {
  return Boolean(value) && typeof (value as SafeParser).safeParseAsync === 'function';
}

type ValidateToolInput = (tool: unknown, args: unknown, toolName: string) => Promise<unknown>;

/**
 * Swap the SDK's validation message for one plain line per bad param. The
 * SDK's own validator still runs first (success path untouched); only its
 * failure is re-read with the inputs reported and re-thrown as the same
 * McpError(InvalidParams), which the SDK turns into the usual isError reply.
 */
export function installPlainInputErrors(server: McpServer): void {
  const host = server as unknown as { validateToolInput?: ValidateToolInput };
  const original = host.validateToolInput;
  if (typeof original !== 'function') {
    // The SDK moved this hook; keep its own messages rather than break calls.
    return;
  }

  host.validateToolInput = async function plainValidateToolInput(this: unknown, tool, args, toolName) {
    try {
      return await original.call(this, tool, args, toolName);
    } catch (error) {
      const schema = (tool as { inputSchema?: unknown } | null)?.inputSchema;
      if (!(error instanceof McpError) || error.code !== ErrorCode.InvalidParams || !isSafeParser(schema)) throw error;
      const reread = await schema.safeParseAsync(args, { reportInput: true });
      if (reread.success) throw error;
      const lines = formatMcpInputIssues(reread.error.issues);
      if (lines.length === 0) throw error;
      throw new McpError(ErrorCode.InvalidParams, `Input validation error: Invalid arguments for tool ${toolName}:\n${lines.join('\n')}`);
    }
  };
}

// ── list_tasks compact ───────────────────────────────────────────────────

export const COMPACT_TASK_FIELDS = [
  'id',
  'title',
  'status',
  'due_at',
  'plan_day',
  'owner',
  'priority_score',
  'project_id',
  'section_id',
  'parent_task_id',
] as const;

/** list_tasks compact:true: each row cut to COMPACT_TASK_FIELDS (missing ones null). A non-list reply (an error) is returned as it came. */
export function compactTaskList(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  return data.map((row) => {
    if (!row || typeof row !== 'object') return row;
    const source = row as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const field of COMPACT_TASK_FIELDS) out[field] = source[field] ?? null;
    return out;
  });
}
