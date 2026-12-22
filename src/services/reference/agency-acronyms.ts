/**
 * @fileoverview Acronyms of agencies that USAJOBS lists none for, which is two in three. These
 * are the large employers and the best known, each under the acronym it goes by itself. Agencies
 * that share one are both here, so that it leads to a choice between them.
 * @module services/reference/agency-acronyms
 */

/** By agency code. One that USAJOBS lists comes before the one here. */
export const AGENCY_ACRONYMS: ReadonlyMap<string, string> = new Map([
  // Army
  ['AR2A', 'ARCYBER'],
  ['ARAS', 'INSCOM'],
  ['ARBA', 'IMCOM'],
  ['ARCH', 'CHRA'],
  ['ARFC', 'FORSCOM'],
  ['ARHR', 'USARC'],
  ['ARMA', 'USMA'],
  ['ARMC', 'MEDCOM'],
  ['ARNG', 'ARNG'],
  ['ART2', 'T2COM'],
  ['ARTC', 'TRADOC'],
  ['ARX1', 'AMC'],
  ['ARX7', 'TACOM'],
  ['ARXA', 'IMCOM'],
  ['ARXC', 'ASC'],
  ['ARXD', 'ACC'],
  // Navy
  ['NV', 'DON'],
  ['NV19', 'NAVAIR'],
  ['NV22', 'BUPERS'],
  ['NV23', 'NAVSUP'],
  ['NV27', 'USMC'],
  ['NV33', 'MSC'],
  ['NV52', 'CNIC'],
  ['NV60', 'USFFC'],
  ['NV76', 'NETC'],
  // Air Force
  ['AF0B', 'USAFA'],
  ['AF0D', 'USAFE'],
  ['AF0J', 'AETC'],
  ['AF0M', 'AFRC'],
  ['AF0R', 'PACAF'],
  ['AF0V', 'AFSOC'],
  ['AF1C', 'ACC'],
  ['AF1L', 'AMC'],
  ['AF1M', 'AFMC'],
  ['AF34', 'ANG'],
  ['AF4G', 'USSF'],
  ['AFGS', 'AFGSC'],
  ['AFNG', 'ANG'],
  ['AFZS', 'AFSOC'],
  // Other departments. The military hospitals (DD83) are the Defense Health Agency's.
  ['DD60', 'DHA'],
  ['DD83', 'DHA'],
  ['DJ09', 'EOUSA'],
  ['DLSH', 'OSHA'],
  ['HSCA', 'CISA'],
  ['IN28', 'BIE'],
  ['TRAF', 'FinCEN'],
]);
