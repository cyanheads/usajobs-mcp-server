/**
 * @fileoverview Turns the agencies, series, states, pay plan, and grades of a call into the
 * entries they name. A value that names none, or several, ends the call with candidates to
 * choose from. A code list is read only if the call needs it.
 * @module mcp-server/tools/shared/filter-codes
 */

import type { TypedFail } from '@cyanheads/mcp-ts-core';
import {
  type AgencyTarget,
  DEFAULT_PAY_PLAN,
  type FilterQuery,
  toAgencyTarget,
} from '../../../services/announcements/filters.js';
import { orderGrades, splitGrade } from '../../../services/announcements/grades.js';
import { seriesFromTitles } from '../../../services/openings/listing.js';
import { getOpeningsSnapshot } from '../../../services/openings/openings-snapshot.js';
import { type CodeEntry, getCodeLists } from '../../../services/reference/code-lists.js';
import {
  agencyNamed,
  type CodeKind,
  describeMiss,
  payPlanNamed,
  type Resolution,
  resolveAgency,
  resolvePayPlan,
  resolveSeries,
  resolveState,
  seriesNamed,
  stateNamed,
} from '../../../services/reference/resolve.js';
import type { UsState } from '../../../services/reference/us-states.js';
import type { Deadline } from '../../../services/usajobs/deadline.js';
import { isUmbrella } from '../../../services/windows/scope-pairs.js';
import { codeWithName } from './attribution.js';
import { MAX_LIST_VALUES } from './input-edges.js';

/** The filters that hold codes or names, as the caller typed them. */
export interface CodeInputs {
  readonly agencies?: readonly string[] | undefined;
  readonly current_agency?: string | undefined;
  readonly grade_max?: string | undefined;
  readonly grade_min?: string | undefined;
  readonly pay_plan?: string | undefined;
  readonly series?: readonly string[] | undefined;
  readonly states?: readonly string[] | undefined;
}

export interface ResolvedAgency extends CodeEntry {
  /** What the agency covers among announcements. */
  readonly target: AgencyTarget;
}

/** What the inputs name. Those that were not given are absent. */
export interface FilterCodes {
  readonly agencies?: readonly ResolvedAgency[] | undefined;
  readonly currentAgency?: ResolvedAgency | undefined;
  /** Without the pay plan in front, and never below `gradeMin`. */
  readonly gradeMax?: string | undefined;
  readonly gradeMin?: string | undefined;
  /** The plan the caller named, in `pay_plan` or in front of a grade. GS comes without its name. */
  readonly payPlan?: { readonly code: string; readonly label?: string } | undefined;
  readonly series?: readonly CodeEntry[] | undefined;
  readonly states?: readonly UsState[] | undefined;
}

const MISS_REASONS = {
  agency: 'unknown_agency',
  series: 'unknown_series',
  'pay plan': 'unknown_pay_plan',
  state: 'unknown_state',
} as const satisfies Record<CodeKind, string>;

/**
 * What to do about a miss with nothing to choose from. The recoveries that tools declare start
 * with the candidates. The one for states doesn't, and holds either way.
 */
const HINTS_WITHOUT_CANDIDATES: Partial<Record<CodeKind, string>> = {
  agency: 'Call usajobs_list_reference with topic agencies and a word from the name as filter.',
  series: 'Call usajobs_list_reference with topic series and a word from the occupation as filter.',
  'pay plan':
    'Call usajobs_list_reference with topic pay_plans to find the code; without a pay plan, grades are compared in GS.',
};

/** What a tool that calls {@link resolveFilterCodes} declares, beside `upstream_unavailable`. */
export type FilterCodeReason =
  (typeof MISS_REASONS)[CodeKind] | 'mixed_pay_plans' | 'too_many_values';

export interface FilterCodeOptions {
  readonly deadline: Deadline;
  readonly fail: TypedFail<FilterCodeReason>;
  /**
   * Refuses a group of agencies such as `OT`, and offers its members instead. For a tool that
   * asks the archive, which takes one agency or department at a time.
   */
  readonly refuseGroups?: boolean;
}

/**
 * Finds what the inputs name.
 *
 * @throws {McpError} One of {@link FilterCodeReason}, or `upstream_unavailable` when a list the
 * call needs has never loaded and can't be now.
 */
export async function resolveFilterCodes(
  inputs: CodeInputs,
  options: FilterCodeOptions,
): Promise<FilterCodes> {
  try {
    const lookup = { named: stateNamed, resolve: resolveState };
    const states = inputs.states && resolveEach('states', inputs.states, lookup, options);
    const [agencies, grades, series] = await Promise.all([
      resolveAgencies(inputs, options),
      resolveGrades(inputs, options),
      resolveSeriesCodes(inputs, options),
    ]);
    return { ...agencies, ...grades, series, states };
  } catch (error) {
    if (error instanceof UnknownValue) settle(error.resolve(), options);
    throw error;
  }
}

/**
 * What the inputs came to, by parameter name. `bare` has codes alone, to tell queries apart,
 * because a reloaded list can change a name. `named` has the names beside them, to read.
 */
export function byParameter({
  agencies,
  currentAgency,
  gradeMax,
  gradeMin,
  payPlan,
  series,
  states,
}: FilterCodes) {
  const isAnyGrade = gradeMin === undefined && gradeMax === undefined;
  const bare = {
    series: series?.map(({ code }) => code),
    current_agency: currentAgency?.code,
    agencies: agencies?.map(({ code }) => code),
    states: states?.map(({ label }) => label),
    pay_plan: payPlan?.code ?? (isAnyGrade ? undefined : DEFAULT_PAY_PLAN),
    grade_min: gradeMin,
    grade_max: gradeMax,
  };
  const named = {
    ...bare,
    series: series?.map(withName),
    current_agency: currentAgency && withName(currentAgency),
    agencies: agencies?.map(withName),
    states: states?.map(withName),
    pay_plan: payPlan ? withName(payPlan) : bare.pay_plan,
  };
  return { bare, named };
}

/**
 * The grades and pay plan for a {@link FilterQuery}: only what the caller typed, each under its
 * own parameter. Then leaving one out of the query is the same as leaving it out of the call,
 * and a plan nobody chose can be told apart.
 */
export function typedGrades(
  { grade_max, grade_min, pay_plan: typedPlan }: CodeInputs,
  { payPlan }: FilterCodes,
): Pick<FilterQuery, 'grade_max' | 'grade_min' | 'pay_plan'> {
  return { grade_max, grade_min, pay_plan: typedPlan === undefined ? undefined : payPlan?.code };
}

function withName({ code, label }: { readonly code: string; readonly label?: string }): string {
  return codeWithName(code, label);
}

async function resolveAgencies(
  { agencies, current_agency: employer }: CodeInputs,
  options: FilterCodeOptions,
): Promise<Pick<FilterCodes, 'agencies' | 'currentAgency'>> {
  if (!agencies && employer === undefined) return {};
  const list = await getCodeLists().read('agencies', options.deadline);
  const isRefused = options.refuseGroups ? isUmbrella : undefined;
  const lookup: Lookup<CodeEntry> = {
    named: (typed) => agencyNamed(typed, list, isRefused),
    resolve: (typed) => resolveAgency(typed, list, isRefused),
  };
  const withTarget = (entry: CodeEntry): ResolvedAgency => ({
    ...entry,
    target: toAgencyTarget(entry, list),
  });
  return {
    agencies: agencies && resolveEach('agencies', agencies, lookup, options).map(withTarget),
    currentAgency: employer === undefined ? undefined : withTarget(find(employer, lookup)),
  };
}

async function resolveSeriesCodes(
  { series }: CodeInputs,
  options: FilterCodeOptions,
): Promise<CodeEntry[] | undefined> {
  if (!series) return;
  const [list, listing] = await Promise.all([
    getCodeLists().read('series', options.deadline),
    getOpeningsSnapshot().peek(),
  ]);
  // Titles of open jobs suggest series, when a listing of them is at hand.
  const fromTitles = listing && seriesFromTitles(listing);
  const lookup: Lookup<CodeEntry> = {
    named: (typed) => seriesNamed(typed, list),
    resolve: (typed) => resolveSeries(typed, list, fromTitles),
  };
  return resolveEach('series', series, lookup, options);
}

/** A grade can name its plan, as in `WG-10`, but the call must keep to one. */
async function resolveGrades(
  { grade_max: typedMax, grade_min: typedMin, pay_plan: typedPlan }: CodeInputs,
  options: FilterCodeOptions,
): Promise<Pick<FilterCodes, 'gradeMax' | 'gradeMin' | 'payPlan'>> {
  const min = typedMin === undefined ? undefined : splitGrade(typedMin);
  const max = typedMax === undefined ? undefined : splitGrade(typedMax);
  const payPlan = await resolvePlan(typedPlan ?? min?.plan ?? max?.plan, options);

  const plans = new Set([payPlan?.code, min?.plan, max?.plan].filter((code) => code !== undefined));
  if (plans.size > 1) {
    throw options.fail(
      'mixed_pay_plans',
      `This call names more than one pay plan: ${[...plans].join(', ')}. Grades compare only within one.`,
    );
  }
  const plan = payPlan?.code ?? DEFAULT_PAY_PLAN;
  const [gradeMin, gradeMax] = orderGrades(min?.grade, max?.grade, plan);
  return { gradeMax, gradeMin, payPlan };
}

async function resolvePlan(
  typed: string | undefined,
  options: FilterCodeOptions,
): Promise<FilterCodes['payPlan']> {
  if (typed === undefined) return;
  // Known without the list, so that most searches by grade don't have to wait for it.
  if (typed.toUpperCase() === DEFAULT_PAY_PLAN) return { code: DEFAULT_PAY_PLAN };
  const list = await getCodeLists().read('pay_plans', options.deadline);
  return find(typed, {
    named: (plan) => payPlanNamed(plan, list),
    resolve: (plan) => resolvePayPlan(plan, list),
  });
}

/** How one kind of code is found. */
interface Lookup<T> {
  /** The entry a value names, if it names one. */
  readonly named: (value: string) => T | undefined;
  /** The same, with something to choose from if it doesn't. That takes a look at the whole list. */
  readonly resolve: (value: string) => Resolution<T>;
}

/**
 * A value that names no entry, or several. The inputs are resolved side by side, and the first of
 * these ends the call, so only that one has something suggested for it.
 */
class UnknownValue extends Error {
  readonly resolve: () => Resolution<unknown>;

  constructor(value: string, lookup: Lookup<unknown>) {
    super(`No entry, or several, for ${JSON.stringify(value)}`);
    this.resolve = () => lookup.resolve(value);
  }
}

/** The entry a value names. Throws an {@link UnknownValue} if it doesn't name one. */
function find<T>(value: string, lookup: Lookup<T>): T {
  const entry = lookup.named(value);
  if (!entry) throw new UnknownValue(value, lookup);
  return entry;
}

/** The entry, or the tool's error for a miss. */
function settle<T>(resolution: Resolution<T>, { fail }: FilterCodeOptions): T {
  if (resolution.resolved) return resolution.entry;
  const { candidates, input, kind, total } = resolution;
  const hint = candidates.length === 0 ? HINTS_WITHOUT_CANDIDATES[kind] : undefined;
  throw fail(MISS_REASONS[kind], describeMiss(resolution), {
    input,
    candidates,
    candidate_count: total,
    ...(hint !== undefined && { recovery: { hint } }),
  });
}

/**
 * The entries of all values, each once. A value can be several joined by commas (`2210, 1550`).
 * It is tried whole first, because names can contain commas. Each distinct value is looked up
 * once.
 *
 * @throws An {@link UnknownValue} for the first that is unknown whole and in parts.
 */
function resolveEach<T extends { readonly code: string }>(
  parameter: 'agencies' | 'series' | 'states',
  values: readonly string[],
  lookup: Lookup<T>,
  { fail }: FilterCodeOptions,
): T[] {
  const known = new Map<string, T | undefined>();
  const lookUp = (value: string) => {
    if (!known.has(value)) known.set(value, lookup.named(value));
    return known.get(value);
  };
  const entries = new Map<string, T>();
  for (const value of new Set(values)) {
    const found = lookUpJoined(value, lookUp);
    if (!found) throw new UnknownValue(value, lookup);
    for (const entry of found) entries.set(entry.code, entry);
    if (entries.size > MAX_LIST_VALUES) {
      throw fail(
        'too_many_values',
        `${parameter} names more than ${MAX_LIST_VALUES} entries once its values are split at their commas. A list takes at most ${MAX_LIST_VALUES}.`,
      );
    }
  }
  return [...entries.values()];
}

/** The entry a value names whole, or the entries of all its parts. Undefined if one is unknown. */
function lookUpJoined<T>(value: string, lookUp: (value: string) => T | undefined): T[] | undefined {
  const whole = lookUp(value);
  if (whole) return [whole];
  const parts = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const entries: T[] = [];
  for (const part of parts) {
    const entry = lookUp(part);
    if (!entry) return;
    entries.push(entry);
  }
  return entries.length > 0 ? entries : undefined;
}

/** What an agency's or department's code leaves out though its name suggests otherwise. */
const FILED_APART = [
  {
    code: 'DD',
    kind: 'department',
    apart: [
      { code: 'AR', name: 'Army' },
      { code: 'NV', name: 'Navy' },
      { code: 'AF', name: 'Air Force' },
    ],
  },
  // These three have a small part of their own jobs.
  {
    code: 'DD60',
    kind: 'agency',
    apart: [{ code: 'DD83', name: 'Military Treatment Facilities under DHA' }],
  },
  { code: 'AF34', kind: 'agency', apart: [{ code: 'AFNG', name: 'Air National Guard Units' }] },
  {
    code: 'ARBA',
    kind: 'agency',
    apart: [{ code: 'ARXA', name: 'United States Army Installation Management Command' }],
  },
] as const;

type FiledApart = (typeof FILED_APART)[number];

const PLURAL = { agency: 'agencies', department: 'departments' } as const;
const LIST = new Intl.ListFormat('en-US', { type: 'conjunction' });

/** Says what the call misses because it is filed under a code of its own, such as the Army for `DD`. */
export function explainFiledApart({ agencies = [], currentAgency }: FilterCodes): string[] {
  const named = new Set(agencies.map(({ code }) => code));
  // A department covers its agencies.
  const isCovered = (code: string) => named.has(code) || named.has(code.slice(0, 2));
  const missing = FILED_APART.filter(({ code }) => named.has(code)).flatMap(({ apart, kind }) => {
    const left = apart.filter(({ code }) => !isCovered(code));
    if (left.length === 0) return [];
    const advice = left.length > 1 ? 'them to include their' : 'it to include its';
    return [`${describeApart(left, kind)}; add ${advice} jobs.`];
  });
  const employer = FILED_APART.filter(({ code }) => code === currentAgency?.code).map(
    ({ apart, kind }) =>
      `${describeApart(apart, kind)}; for an employee of ${apart.length > 1 ? 'one of them, pass that one' : 'it, pass that'} as current_agency.`,
  );
  return [...missing, ...employer];
}

function describeApart(
  apart: readonly FiledApart['apart'][number][],
  kind: FiledApart['kind'],
): string {
  const names = LIST.format(apart.map(({ code, name }) => `${name} (${code})`));
  return apart.length > 1
    ? `${names} are filed as separate ${PLURAL[kind]}`
    : `${names} is filed as a separate ${kind}`;
}
