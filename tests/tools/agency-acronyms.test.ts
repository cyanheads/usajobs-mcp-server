/**
 * @fileoverview Tests for acronyms that USAJOBS lists no agency under, in every tool that takes
 * or shows one: they work like listed ones, give way to those, and lead to each agency that
 * shares one.
 * @module tests/tools/agency-acronyms.test
 */

import type { AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { searchHistoryTool } from '@/mcp-server/tools/definitions/search-history.tool.js';
import { searchOpeningsTool } from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { AGENCY_ACRONYMS } from '@/services/reference/agency-acronyms.js';
import { openTo } from '../helpers/announcements.js';
import { useServices } from '../helpers/services.js';
import { dataOf, errorIn, plainText } from '../helpers/tool-result.js';
import { json } from '../helpers/upstream.js';
import { code, codeListBody, sparseAnnouncement } from '../helpers/usajobs-records.js';

const { archive, codeLists, hold, settle } = useServices();

async function call(tool: AnyToolDefinition, input: Record<string, unknown>) {
  const result = await settle(runToolContract(tool, input as z.input<typeof tool.input>));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

/** Real codes, since the acronyms belong to those. */
const agency = (Code: string, Value: string, Acronym = '', ParentCode = '') =>
  code({ Code, Value, Acronym, ParentCode });

beforeEach(() => {
  const agencies = [
    agency('HS', 'Department of Homeland Security', 'DHS'),
    agency('HSCA', 'Cybersecurity and Infrastructure Security Agency', ' ', 'HS'),
    agency('DD', 'Department of Defense', 'DOD'),
    agency('DD60', 'Defense Health Agency', '', 'DD'),
    agency('DD83', 'Military Treatment Facilities under DHA', '', 'DD'),
    // Listed under another acronym than the one it would be given.
    agency('NV27', 'U.S. Marine Corps', 'MARINES'),
  ];
  codeLists.instead = (list) => {
    if (list === 'agencysubelements') return json(codeListBody(agencies));
    // A pay plan can have the code of a department.
    return list === 'payplans'
      ? json(codeListBody([code({ Code: 'NV', Value: 'An Invented Pay Plan' })]))
      : undefined;
  };
});

const records = ['HSCA', 'DD60', 'DD83', 'NV27'].map((hiringAgencyCode, index) =>
  sparseAnnouncement({
    usajobsControlNumber: 1000 - index,
    hiringAgencyCode,
    hiringDepartmentCode: hiringAgencyCode.slice(0, 2),
    ...openTo('The public', 'Internal to an agency'),
  }),
);

type Rows = { announcements: { agency_code: string }[] };
const agenciesIn = (result: Awaited<ReturnType<typeof call>>) =>
  dataOf<Rows>(result).announcements.map(({ agency_code }) => agency_code);

describe('an acronym that USAJOBS lists for no agency', () => {
  it('names the agency in every filter of a search', async () => {
    await hold(records);
    const byAgency = await call(searchOpeningsTool, { agencies: ['cisa'] });
    expect(agenciesIn(byAgency)).toEqual(['HSCA']);
    expect(plainText(byAgency)).toContain('HSCA Cybersecurity and Infrastructure Security Agency');
    expect(agenciesIn(await call(searchOpeningsTool, { keywords: 'CISA' }))).toEqual(['HSCA']);
    expect(
      dataOf(await call(searchOpeningsTool, { current_agency: 'CISA', targeted_only: true })),
    ).toMatchObject({
      applied: { current_agency: 'HSCA Cybersecurity and Infrastructure Security Agency' },
    });
  });

  it('names it in a search of the past', async () => {
    archive.records = records;
    expect(agenciesIn(await call(searchHistoryTool, { agencies: 'CISA' }))).toEqual(['HSCA']);
    const inDepartment = { agencies: 'DHS', keywords: 'cisa' };
    expect(agenciesIn(await call(searchHistoryTool, inDepartment))).toEqual(['HSCA']);
  });

  it('is in the reference, on both surfaces', async () => {
    const result = await call(listReferenceTool, { topic: 'agencies', filter: 'CISA' });
    expect(dataOf(result)).toMatchObject({
      totalCount: 1,
      entries: [{ code: 'HSCA', acronym: 'CISA' }],
    });
    expect(plainText(result)).toContain(
      'HSCA** Cybersecurity and Infrastructure Security Agency (CISA)',
    );
  });

  it('that two agencies share leads to both', async () => {
    const { data, message } = errorIn(await call(searchOpeningsTool, { agencies: ['DHA'] }));
    expect(data).toMatchObject({
      reason: 'unknown_agency',
      candidates: [{ code: 'DD60' }, { code: 'DD83' }],
    });
    expect(message).toContain('"DHA" names 2 agencies');

    const listed = await call(listReferenceTool, { topic: 'agencies', filter: 'DHA' });
    expect(dataOf(listed)).toMatchObject({ entries: [{ code: 'DD60' }, { code: 'DD83' }] });
  });

  it('never takes the place of one that it lists', async () => {
    const entries = await call(listReferenceTool, { topic: 'agencies', filter: 'NV27' });
    expect(dataOf(entries)).toMatchObject({ entries: [{ code: 'NV27', acronym: 'MARINES' }] });
    const { data } = errorIn(await call(searchHistoryTool, { agencies: ['USMC'] }));
    expect(data.reason).toBe('unknown_agency');
  });

  it('goes to no pay plan of the same code', async () => {
    const plans = dataOf<{ entries: object[] }>(
      await call(listReferenceTool, { topic: 'pay_plans' }),
    );
    expect(plans.entries).toEqual([{ code: 'NV', label: 'An Invented Pay Plan' }]);
  });
});

it('has one acronym an agency, and few of them', () => {
  for (const [Code, acronym] of AGENCY_ACRONYMS) {
    expect(Code).toMatch(/^[A-Z0-9]{2,4}$/);
    expect(acronym).toMatch(/^[A-Za-z0-9]{2,8}$/);
  }
  expect(new Set(AGENCY_ACRONYMS.values()).size).toBe(40);
});
