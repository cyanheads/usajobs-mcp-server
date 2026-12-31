/**
 * @fileoverview The shapes `data.usajobs.gov` answers with, checked where they enter the
 * server. A record needs only what every one checked has had and a row can't do without;
 * anything else may be null or missing, and unknown fields are ignored.
 * @module services/usajobs/raw-schemas
 */

import { z } from '@cyanheads/mcp-ts-core';

const text = z.string().nullish();

/** A number in the records seen so far; digits in a string would mean the same thing. */
const controlNumber = z
  .union([z.int().positive(), z.string().regex(/^\d+$/)])
  .transform((value) => String(value));

/** One announcement from `/api/HistoricJoa`. The long text is a separate endpoint. */
export const rawAnnouncementSchema = z.object({
  usajobsControlNumber: controlNumber,
  positionTitle: z.string(),
  hiringDepartmentCode: z.string(),
  hiringDepartmentName: z.string(),
  positionOpenDate: z.iso.date(),
  positionCloseDate: z.iso.date(),

  announcementNumber: text,
  announcementClosingTypeDescription: text,
  appointmentType: text,
  // USAJOBS spells it "Appy". An unfamiliar flag need not cost the whole record.
  disableAppyOnline: z.unknown().optional(),
  hiringAgencyCode: text,
  hiringAgencyName: text,
  hiringSubelementName: text,
  maximumGrade: text,
  maximumSalary: z.number().nullish(),
  minimumGrade: text,
  minimumSalary: z.number().nullish(),
  payScale: text,
  positionExpireDate: z.iso.date().nullish(),
  positionOpeningStatus: text,
  promotionPotential: text,
  salaryType: text,
  securityClearance: text,
  serviceType: text,
  supervisoryStatus: text,
  totalOpenings: text,
  travelRequirement: text,
  workSchedule: text,

  hiringpaths: z.array(z.object({ hiringPath: text })).nullish(),
  jobcategories: z.array(z.object({ series: text })).nullish(),
  positionlocations: z
    .array(
      z.object({
        positionLocationCity: text,
        positionLocationState: text,
        positionLocationCountry: text,
      }),
    )
    .nullish(),
});

export type RawAnnouncement = z.infer<typeof rawAnnouncementSchema>;

/** One announcement's text from `/api/HistoricJoa/AnnouncementText`. Most fields hold HTML. */
export const rawAnnouncementTextSchema = z.object({
  usajobsControlNumber: controlNumber,

  appointmentTypeOverride: text,
  benefits: text,
  benefitsURL: text,
  duties: text,
  evaluations: text,
  exclusiveClarificationText: text,
  hiringPathExplanation: text,
  howToApply: text,
  howToApplyNextSteps: text,
  majorDutiesList: text,
  otherInformation: text,
  positionScheduleOverride: text,
  requiredDocuments: text,
  requiredStandardDocuments: text,
  requirements: text,
  requirementsConditionsOfEmployment: text,
  requirementsEducation: text,
  requirementsQualifications: text,
  summary: text,
});

export type RawAnnouncementText = z.infer<typeof rawAnnouncementTextSchema>;

/** One entry of a code list. Agencies add a parent and an acronym, blank when there is none. */
export const rawCodeSchema = z.object({
  Code: z.string(),
  Value: z.string(),
  IsDisabled: z.enum(['Yes', 'No']),
  Acronym: text,
  ParentCode: text,
});

export type RawCode = z.infer<typeof rawCodeSchema>;

/**
 * A page of either archive endpoint. The last page has no `paging` key, and neither has the
 * only page of a small result.
 */
export const pageEnvelopeSchema = z.object({
  data: z.array(z.unknown()),
  paging: z
    .object({
      metadata: z.object({ totalCount: z.int().nonnegative() }),
      next: z.string().nullish(),
    })
    .nullish(),
});

/** A code list answer: one list, whose entries sit two levels down. */
export const codeListEnvelopeSchema = z.object({
  CodeList: z.tuple([z.object({ ValidValue: z.array(z.unknown()) })]),
});
