/**
 * @fileoverview Agency text projection, whole-word phrases, excerpts and scanner costs.
 * @module tests/services/openings/text-phrase.test
 */

import { describe, expect, it } from 'vitest';
import { phraseMatcher, visibleText } from '@/services/openings/text-phrase.js';
import type { RawAnnouncementText } from '@/services/usajobs/raw-schemas.js';

const match = (phrase: string, fields: Partial<RawAnnouncementText>) =>
  phraseMatcher(phrase)(visibleText({ usajobsControlNumber: '1', ...fields }));

describe('visible words within a section', () => {
  it.each([
    ['boats', 'boat'],
    ['boat', 'BOATS'],
    ['lab', 'labs'],
    ['car', 'Cars'],
    ['certification', 'certifications'],
    ['duties', 'duty'],
    ['agency', 'agencies'],
    ['taxes', 'Tax'],
    ['box', 'boxes'],
    ['classes', 'class'],
    ['boss', 'bosses'],
    ['u.s. citizen', 'US Citizens'],
    ['us citizen', 'U.S. citizen'],
    ['cafe and tea', 'Café &amp; Tea'],
    ['résumé', 'resume'],
    ['project manager', 'Project-<em>managers</em>'],
    ['rescue rescue boat', 'rescue rescue rescue boats'],
    ['telework', 'tele<b>work</b>'],
    ['telework benefits', 'telework<br/>benefits'],
  ])('finds "%s" in "%s"', (phrase, summary) => {
    expect(match(phrase, { summary })).toHaveLength(1);
  });

  it.each([
    ['boat', 'boating'],
    ['car', 'career'],
    ['lab', 'laboratory'],
    ['fish', 'fishing'],
    ['law', 'flaw'],
    ['rescue boats', 'boats rescue'],
    ['water safety', 'water and safety'],
    ['water safety', 'water<script>safety</script>'],
    ['lab', '<style>lab</style>'],
    ['boat', '<!-- boat -->'],
    ['lab', '<a href="https://lab.gov">check</a>'],
  ])('excludes "%s" in "%s"', (phrase, summary) => {
    expect(match(phrase, { summary })).toEqual([]);
  });

  it('keeps distinct fields separate while reporting a section only once', () => {
    const fields = {
      summary: 'loan',
      duties: 'repayment',
      benefits: 'loan',
      otherInformation: 'repayment',
    };
    expect(match('loan repayment', fields)).toEqual([]);
    expect(match('loan', { ...fields, otherInformation: 'loan repayment' })).toEqual([
      { section: 'summary', excerpt: 'loan' },
      { section: 'other', excerpt: 'loan repayment' },
    ]);
  });

  it('searches all sections without adding display labels', () => {
    const fields = {
      summary: 'lab',
      majorDutiesList: 'lab',
      requirementsConditionsOfEmployment: 'lab',
      requirementsQualifications: 'lab',
      requirementsEducation: 'lab',
      requiredStandardDocuments: 'lab',
      howToApplyNextSteps: 'lab',
      evaluations: 'lab',
      positionScheduleOverride: 'lab',
      exclusiveClarificationText: 'lab',
    };
    expect(match('lab', fields).map((hit) => hit.section)).toEqual([
      'summary',
      'duties',
      'requirements',
      'qualifications',
      'education',
      'documents',
      'how_to_apply',
      'evaluation',
      'other',
      'agency_clarification',
    ]);
    expect(match('work schedule', fields)).toEqual([]);
  });

  it('marks cuts on both sides, keeps negation and preserves the original spelling', () => {
    const summary = `${'A long sentence. '.repeat(50)}NOT eligible for Telework. ${'More details. '.repeat(50)}`;
    expect(match('telework', { summary })[0]?.excerpt).toMatch(
      /^….*NOT eligible for Telework\. .*…$/,
    );
  });
});

function bestCpuUs(input: string, iterations: number) {
  let best = Number.POSITIVE_INFINITY;
  const search = phraseMatcher('word word word word word missing');
  for (let sample = 0; sample < 3; sample++) {
    const start = process.threadCpuUsage();
    for (let i = 0; i < iterations; i++)
      search(visibleText({ usajobsControlNumber: '1', summary: input }));
    const { system, user } = process.threadCpuUsage(start);
    best = Math.min(best, (system + user) / iterations);
  }
  return best;
}

const shapes = [
  ['unclosed tags', '<a '],
  ['nested openers', '<a<a<a>>>'],
  ['overlapping phrase', 'word '],
  ['digits', '1'],
  ['initials', 'a.'],
  ['long line', '§1 x'],
  ['breaks throughout', '  \r\n'],
] as const;
it.each(shapes)('scans %s in linear thread CPU time', { timeout: 0 }, (_, shape) => {
  const input = (n: number) => `${shape.repeat(Math.ceil(n / shape.length)).slice(0, n)}\ny`;
  const base = input(5_000);
  let slowestBase = 0;
  for (const size of [10_000, 20_000, 40_000, 80_000, 160_000, 320_000]) {
    slowestBase = Math.max(slowestBase, bestCpuUs(base, 5));
    const large = bestCpuUs(input(size), 1);
    expect(large).toBeLessThan(500_000);
    if (size === 320_000) expect(large / slowestBase).toBeLessThan(256);
  }
});
