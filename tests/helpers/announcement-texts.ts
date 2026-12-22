/**
 * @fileoverview The endpoint that holds the text of announcements, beside the simulated archive.
 * It takes either of an announcement's numbers, and answers for everything under that number, as
 * the real one does.
 * @module tests/helpers/announcement-texts
 */

import { beforeEach } from 'vitest';
import type { Openings } from './openings.js';
import { ANNOUNCEMENT_TEXT, type Answer, delayed, json, noMatches } from './upstream.js';
import { pageBody, type TextRecord } from './usajobs-records.js';

/** One request for text. */
export interface TextRequest {
  /** `Date.now()` when it was sent. */
  readonly at: number;
  readonly query: Readonly<Record<string, string>>;
}

export interface AnnouncementTexts {
  /** The requests cancelled before they had an answer. */
  readonly cancelled: readonly TextRequest[];
  /** An answer to give instead of the texts. It takes as long as they would. */
  instead: (request: TextRequest) => Answer | undefined;
  /** How many milliseconds an answer takes. */
  latency: number;
  /** What it holds, in the order it sends them. */
  records: readonly TextRecord[];
  /** Every request, in the order sent. */
  readonly requests: readonly TextRequest[];
}

/** Answers for the text endpoint around every test. An announcement number covers what it does in the archive. */
export function useAnnouncementTexts({
  archive,
  upstream,
}: Pick<Openings, 'archive' | 'upstream'>): AnnouncementTexts {
  const cancelled: TextRequest[] = [];
  const requests: TextRequest[] = [];
  const texts: AnnouncementTexts = {
    cancelled,
    instead: () => undefined,
    latency: 1,
    records: [],
    requests,
  };

  const matching = ({ AnnouncementNumbers, USAJOBSControlNumbers }: TextRequest['query']) => {
    const covered =
      USAJOBSControlNumbers === undefined
        ? archive.records
            .filter(({ announcementNumber }) => announcementNumber === AnnouncementNumbers)
            .map(({ usajobsControlNumber }) => String(usajobsControlNumber))
        : [USAJOBSControlNumbers];
    return texts.records.filter((text) => covered.includes(String(text.usajobsControlNumber)));
  };

  beforeEach(() => {
    cancelled.length = 0;
    requests.length = 0;
    texts.instead = () => undefined;
    texts.latency = 1;
    texts.records = [];
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (parameters) =>
        parameters.size === 1 &&
        (parameters.has('AnnouncementNumbers') || parameters.has('USAJOBSControlNumbers')),
      (request) => {
        const query = Object.fromEntries(new URL(request.url).searchParams);
        const asked: TextRequest = { at: Date.now(), query };
        requests.push(asked);
        let isAnswered = false;
        request.signal.addEventListener('abort', () => {
          if (!isAnswered) cancelled.push(asked);
        });
        const found = matching(query);
        const answer =
          texts.instead(asked) ?? (found.length === 0 ? noMatches : json(pageBody(found)));
        return delayed(texts.latency, (sent) => {
          isAnswered = true;
          return answer(sent);
        })(request);
      },
    );
  });

  return texts;
}
