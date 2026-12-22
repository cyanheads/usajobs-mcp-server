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
  type CodeKind,
  describeMiss,
  type Resolution,
  resolveAgency,
  resolvePayPlan,
  resolveSeries,
  resolveState,
} from '../../../services/reference/resolve.js';
import type { UsState } from '../../../services/reference/us-states.js';
import type { Deadline } from '../../../services/usajobs/deadline.js';
import { isUmbrella } from '../../../services/windows/scope-pairs.js';
import { codeWithName } from './attribution.js';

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

/** What a tool that calls {@link resolveFilterCodes} declares, beside `upstream_unavailable`. */
export type FilterCodeReason = (typeof MISS_REASONS)[CodeKind] | 'mixed_pay_plans';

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
  const states = inputs.states && settle(resolveEach(inputs.states, resolveState), options);
  const [agencies, grades, series] = await Promise.all([
    resolveAgencies(inputs, options),
    resolveGrades(inputs, options),
    resolveSeriesCodes(inputs, options),
  ]);
  return { ...agencies, ...grades, series, states };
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
  const resolve = (typed: string): Resolution<ResolvedAgency> => {
    const found = resolveAgency(typed, list, options.refuseGroups ? isUmbrella : undefined);
    if (!found.resolved) return found;
    const { entry } = found;
    return { resolved: true, entry: { ...entry, target: toAgencyTarget(entry, list) } };
  };
  return {
    agencies: agencies && settle(resolveEach(agencies, resolve), options),
    currentAgency: employer === undefined ? undefined : settle(resolve(employer), options),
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
  return settle(
    resolveEach(series, (typed) => resolveSeries(typed, list, fromTitles)),
    options,
  );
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
  return settle(resolvePayPlan(typed, list), options);
}

/** The entry, or the tool's error for a miss. */
function settle<T>(resolution: Resolution<T>, { fail }: FilterCodeOptions): T {
  if (resolution.resolved) return resolution.entry;
  const { candidates, input, kind, total } = resolution;
  throw fail(MISS_REASONS[kind], describeMiss(resolution), {
    input,
    candidates,
    candidate_count: total,
  });
}

/**
 * The entries of all values, each once, or the first miss. A value can be several joined by
 * commas (`2210, 1550`). It is tried whole first, because names can contain commas.
 */
function resolveEach<T extends { readonly code: string }>(
  values: readonly string[],
  resolve: (value: string) => Resolution<T>,
): Resolution<T[]> {
  const entries = new Map<string, T>();
  for (const value of values) {
    const found = resolveJoined(value, resolve);
    if (!found.resolved) return found;
    for (const entry of found.entry) entries.set(entry.code, entry);
  }
  return { resolved: true, entry: [...entries.values()] };
}

function resolveJoined<T>(
  value: string,
  resolve: (value: string) => Resolution<T>,
): Resolution<T[]> {
  const whole = resolve(value);
  if (whole.resolved) return { resolved: true, entry: [whole.entry] };
  const entries: T[] = [];
  for (const part of value.split(',').filter((text) => text.trim() !== '')) {
    const found = resolve(part);
    if (!found.resolved) return whole;
    entries.push(found.entry);
  }
  return entries.length > 0 ? { resolved: true, entry: entries } : whole;
}

const MILITARY_DEPARTMENTS = [
  { code: 'AR', name: 'Army' },
  { code: 'NV', name: 'Navy' },
  { code: 'AF', name: 'Air Force' },
] as const;

const LIST = new Intl.ListFormat('en-US', { type: 'conjunction' });

/** Says what the Department of Defense, `DD`, leaves out of a call that names it. */
export function explainDefense({ agencies = [], currentAgency }: FilterCodes): string[] {
  const named = new Set(agencies.map(({ code }) => code));
  const missing = MILITARY_DEPARTMENTS.filter(({ code }) => !named.has(code));
  const notices: string[] = [];
  if (named.has('DD') && missing.length > 0) {
    notices.push(
      `${describeSeparate(missing)}; add ${missing.length > 1 ? 'them to include their' : 'it to include its'} jobs.`,
    );
  }
  if (currentAgency?.code === 'DD') {
    notices.push(
      `${describeSeparate(MILITARY_DEPARTMENTS)}; for an employee of one of them, pass that one as current_agency.`,
    );
  }
  return notices;
}

function describeSeparate(departments: readonly (typeof MILITARY_DEPARTMENTS)[number][]): string {
  const names = LIST.format(departments.map(({ code, name }) => `${name} (${code})`));
  return departments.length > 1
    ? `${names} are filed as separate departments`
    : `${names} is filed as a separate department`;
}
