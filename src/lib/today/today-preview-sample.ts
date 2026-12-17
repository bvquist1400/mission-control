/**
 * The Today preview's sample week (`/preview/today?sample=1`; baseline-redesign-v2
 * Slice A). A local fixture, labelled "Sample week · nothing is saved", that shows
 * the planning idea the real board can't do yet: a task planned for Tuesday and
 * due Thursday moves to Wednesday (drag or "Plan for") and still says "Due Thu";
 * nothing downstream moves; Undo puts it back.
 *
 * Client-side only: no network, no storage, nothing persisted. A plan here
 * NEVER touches a due date: there is no action that writes `due`. Real tasks
 * have no plan date yet, so the real preview offers no planning at all.
 * Pure, so `npm run test:today-preview` pins every rule.
 */
import { PROJECT_COLOR_PRESETS, type ColorPair } from '../project-colors';
import { addDateOnlyDays } from './week-board';
import { dueAtForBoardDay } from './today-board';
import type { TaskScope } from '../personal-exclusion';

/** The sample's own week and clock: Mon 14 – Sun 20 Dec 2026, Tuesday 15 at 9:05 AM in New York. */
export const SAMPLE_WEEK_START = '2026-12-14';
export const SAMPLE_TODAY = '2026-12-15';
export const SAMPLE_NOW_ISO = '2026-12-15T14:05:00.000Z';

export interface SampleProject extends ColorPair {
  name: string;
}

const preset = (label: string): ColorPair => {
  const found = PROJECT_COLOR_PRESETS.find((entry) => entry.label === label) ?? PROJECT_COLOR_PRESETS[0];
  return { light: found.light, dark: found.dark };
};

/** Made-up projects for the sample, in the app's own preset colours. */
export const SAMPLE_PROJECTS: Record<string, SampleProject> = {
  intake: { name: 'Intake', ...preset('Plum') },
  training: { name: 'Training', ...preset('Pine') },
  reports: { name: 'Reports', ...preset('Move') },
  team: { name: 'Team', ...preset('FamCal') },
  home: { name: 'Home', ...preset('Home') },
};

export interface SampleStep {
  label: string;
  done: boolean;
}

export interface SampleTask {
  id: string;
  title: string;
  project: keyof typeof SAMPLE_PROJECTS;
  scope: Exclude<TaskScope, 'all'>;
  /** The day it is planned for (YYYY-MM-DD). */
  plan: string;
  /** The deadline (YYYY-MM-DD, end of that day in New York). Never changed by anything here. */
  due: string;
  /** The day it was finished, or null while open. */
  done: string | null;
  waiting: boolean;
  steps: SampleStep[];
  note: string;
  /** Another sample task this one waits on (to show that a plan move leaves it alone). */
  after?: string;
}

const d = (offset: number) => addDateOnlyDays(SAMPLE_WEEK_START, offset);
const steps = (labels: string[], done: number): SampleStep[] => labels.map((label, index) => ({ label, done: index < done }));

/**
 * A fresh copy of the sample week (written for the preview; not the design mockup's records).
 * A note is fixed text under the sheet's "Plan for" and Due, so it never names the day a task is
 * planned for or a relative day ("today", "tomorrow"): only the deadline, which nothing here moves
 * (reference today-panel.png).
 */
export function sampleTasks(): SampleTask[] {
  const rows: SampleTask[] = [
    { id: 's-recap', title: 'Send the kickoff recap', project: 'training', scope: 'work', plan: d(0), due: d(0), done: d(0), waiting: false, steps: [], note: 'Sum up what the kickoff decided for the trainers.' },
    { id: 's-backup', title: 'Check the nightly backup log', project: 'reports', scope: 'work', plan: d(0), due: d(0), done: d(0), waiting: false, steps: [], note: 'Compare the log with the job list.' },
    { id: 's-access', title: 'Confirm reviewer access', project: 'intake', scope: 'work', plan: d(0), due: d(0), done: null, waiting: false, steps: [], note: 'Make sure each reviewer can open the queue.' },
    { id: 's-form', title: 'Review intake form edits', project: 'intake', scope: 'work', plan: d(1), due: d(1), done: null, waiting: false, steps: steps(['Read the change list', 'Compare the required fields', 'Check the routing', 'Send notes back'], 2), note: 'Hold the new form against the agreed workflow.' },
    { id: 's-dates', title: 'Pick two training dates', project: 'training', scope: 'work', plan: d(1), due: d(1), done: null, waiting: false, steps: [], note: 'Two dates that suit both teams.' },
    { id: 's-export', title: 'Check quarterly export', project: 'reports', scope: 'work', plan: d(1), due: d(3), done: null, waiting: false, steps: steps(['Make a test record', 'Check the exported columns', 'Send what you found'], 1), note: 'Use a test record to check that the new columns appear in the export. The handoff is due Thursday.' },
    { id: 's-agenda', title: 'Share huddle agenda', project: 'team', scope: 'work', plan: d(1), due: d(1), done: d(1), waiting: false, steps: [], note: 'Gather the decisions for the afternoon huddle.' },
    { id: 's-rollout', title: 'Update rollout checklist', project: 'training', scope: 'work', plan: d(2), due: d(2), done: null, waiting: false, steps: [], note: 'Add the training dates and the owner.' },
    { id: 's-routing', title: 'Run the routing test', project: 'intake', scope: 'work', plan: d(2), due: d(2), done: null, waiting: false, steps: steps(['Submit a test request', 'Follow each review step', 'Confirm it finished'], 1), note: 'One test request through every step.' },
    { id: 's-survey', title: 'Test survey branching', project: 'reports', scope: 'work', plan: d(3), due: d(3), done: null, waiting: false, steps: [], note: 'Both branches, with test records.' },
    { id: 's-update', title: 'Draft the Friday update', project: 'team', scope: 'work', plan: d(3), due: d(4), done: null, waiting: false, steps: [], note: 'Changes, decisions and open questions.' },
    { id: 's-results', title: 'Send the export results', project: 'reports', scope: 'work', plan: d(4), due: d(4), done: null, waiting: false, steps: [], note: 'Waits on the quarterly export check. Moving that check to another day never moves this deadline.', after: 's-export' },
    { id: 's-issues', title: 'Triage open issues', project: 'training', scope: 'work', plan: d(4), due: d(4), done: null, waiting: false, steps: [], note: 'The three to carry into next week.' },
    { id: 's-roster', title: 'Finalize the attendee list', project: 'training', scope: 'work', plan: d(2), due: d(3), done: null, waiting: true, steps: [], note: 'Waiting for the training lead.' },
    { id: 's-publish', title: 'Publish the test results', project: 'intake', scope: 'work', plan: d(4), due: d(4), done: null, waiting: true, steps: [], note: 'Waiting for the routing test.' },
    { id: 's-furnace', title: 'Book the furnace service', project: 'home', scope: 'personal', plan: d(1), due: d(2), done: null, waiting: false, steps: [], note: 'Find a time around school pickup.' },
    { id: 's-meals', title: 'Plan next week’s meals', project: 'home', scope: 'personal', plan: d(5), due: d(6), done: null, waiting: false, steps: [], note: 'Check the pantry first.' },
  ];
  return rows.map((row) => ({ ...row, steps: row.steps.map((step) => ({ ...step })) }));
}

/** The sample's meetings (made up). */
export const SAMPLE_MEETINGS = [
  { title: 'Intake check-in', start: '2026-12-15T15:30:00.000Z', end: '2026-12-15T16:00:00.000Z', location: null },
  { title: 'Routing review', start: '2026-12-15T18:00:00.000Z', end: '2026-12-15T19:00:00.000Z', location: null },
  { title: 'Team huddle', start: '2026-12-15T20:30:00.000Z', end: '2026-12-15T20:45:00.000Z', location: null },
];

// ── Rules ─────────────────────────────────────────────────────────────────

export const isOpen = (task: SampleTask) => task.done === null && !task.waiting;
export const isLate = (task: SampleTask, today = SAMPLE_TODAY) => isOpen(task) && task.due < today;

/** The day a sample task sits on the week: the day it was done; else its plan, never before today. */
export function sampleDayOf(task: SampleTask, today = SAMPLE_TODAY): string {
  if (task.done) return task.done;
  return task.plan < today ? today : task.plan;
}

/** The deadline as an instant, so the preview's labels treat sample and real tasks the same. */
export function sampleDueAt(task: SampleTask): string {
  return dueAtForBoardDay(task.due);
}

export function sampleInScope(task: SampleTask, scope: TaskScope): boolean {
  return scope === 'all' || task.scope === scope;
}

/** Why a task can't be planned for `date`, or null when it can (from today through its deadline). */
export function planRefusal(task: SampleTask, date: string, today = SAMPLE_TODAY): string | null {
  if (task.done) return 'A done task has nothing left to plan.';
  if (task.waiting) return 'A waiting task is planned once the wait clears.';
  if (isLate(task, today)) return 'This one is overdue. Changing a deadline is Move due date, not part of the sample.';
  if (date < today) return 'Pick a day from today through the deadline.';
  if (date > task.due) return `Pick a day from today through the deadline (${shortDay(task.due)}). Planning never moves the deadline.`;
  return null;
}

const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Wed 16" */
export function shortDay(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return `${SHORT[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]} ${day}`;
}

/** "1 day before the deadline", "2 days before the deadline"; null on the deadline day. */
export function leadText(task: SampleTask, today = SAMPLE_TODAY): string | null {
  const day = sampleDayOf(task, today);
  const days = Math.round((Date.parse(`${task.due}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
  if (days <= 0) return null;
  return `${days} ${days === 1 ? 'day' : 'days'} before the deadline`;
}

// ── The reducer ───────────────────────────────────────────────────────────

export interface SampleState {
  tasks: SampleTask[];
  /** The week as it was before the last change (one step of Undo). */
  undo: SampleTask[] | null;
  /** The note under the toolbar ("Planned for Wed 16 · Due Thu 17"). */
  message: string | null;
}

export type SampleAction =
  | { type: 'plan'; id: string; date: string }
  | { type: 'toggleDone'; id: string }
  | { type: 'toggleStep'; id: string; index: number }
  /** Quick add on a day (Slice C): a made-up task in page memory, due that day; never a real write. */
  | { type: 'add'; title: string; date: string; scope: TaskScope; id: string }
  | { type: 'undo' }
  | { type: 'dismiss' }
  | { type: 'reset' };

export function initialSampleState(): SampleState {
  return { tasks: sampleTasks(), undo: null, message: null };
}

const snapshot = (tasks: SampleTask[]) => tasks.map((task) => ({ ...task, steps: task.steps.map((step) => ({ ...step })) }));

function change(state: SampleState, message: string, edit: (tasks: SampleTask[]) => SampleTask[]): SampleState {
  return { tasks: edit(snapshot(state.tasks)), undo: snapshot(state.tasks), message };
}

/**
 * Every change the sample week can make. None of them writes `due`: a plan
 * moves `plan` only, so the deadline and every task after it stay put.
 */
export function sampleReducer(state: SampleState, action: SampleAction): SampleState {
  switch (action.type) {
    case 'plan': {
      const task = state.tasks.find((item) => item.id === action.id);
      if (!task) return state;
      const refusal = planRefusal(task, action.date);
      if (refusal) return { ...state, undo: null, message: refusal };
      if (sampleDayOf(task) === action.date) return state;
      return change(state, `Planned for ${shortDay(action.date)} · Due ${shortDay(task.due)}`, (tasks) =>
        tasks.map((item) => (item.id === task.id ? { ...item, plan: action.date } : item))
      );
    }
    case 'toggleDone': {
      const task = state.tasks.find((item) => item.id === action.id);
      if (!task || task.waiting) return state;
      const finishing = task.done === null;
      return change(state, finishing ? `Done · ${task.title}` : `Reopened · ${task.title}`, (tasks) =>
        tasks.map((item) => (item.id === task.id ? { ...item, done: finishing ? SAMPLE_TODAY : null, plan: finishing ? item.plan : sampleDayOf(item) } : item))
      );
    }
    case 'toggleStep': {
      const task = state.tasks.find((item) => item.id === action.id);
      if (!task || !task.steps[action.index]) return state;
      return change(state, 'Checklist updated', (tasks) =>
        tasks.map((item) =>
          item.id === task.id ? { ...item, steps: item.steps.map((step, index) => (index === action.index ? { ...step, done: !step.done } : step)) } : item
        )
      );
    }
    case 'add': {
      const title = action.title.trim().slice(0, 500);
      if (!title || action.date < SAMPLE_TODAY || state.tasks.some((item) => item.id === action.id)) return state;
      // As the real quick add: only a due date (the day it was added on), no plan of its own beyond that day.
      const scope = action.scope === 'personal' ? 'personal' : 'work';
      const task: SampleTask = {
        id: action.id,
        title,
        project: scope === 'personal' ? 'home' : 'team',
        scope,
        plan: action.date,
        due: action.date,
        done: null,
        waiting: false,
        steps: [],
        note: 'Added to the sample week. Nothing here is saved.',
      };
      return change(state, `Added to the sample · Due ${shortDay(action.date)} · nothing is saved`, (tasks) => [...tasks, task]);
    }
    case 'undo':
      return state.undo ? { tasks: snapshot(state.undo), undo: null, message: null } : state;
    case 'dismiss':
      return { ...state, undo: null, message: null };
    case 'reset':
      return initialSampleState();
  }
}
