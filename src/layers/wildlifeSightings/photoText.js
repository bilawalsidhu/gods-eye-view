import { t } from '../../i18n/index.js';

export function reportingProviderCredit(provider) {
  if (!provider?.name) return '';
  const { name, entity } = provider;
  return entity
    ? t('Reported by {name} ({entity})', { name, entity })
    : t('Reported by {name}', { name });
}

/** Use the creator portion of the supplied attribution, never a guessed
 * observer/login. iNaturalist appends rights and licence text after it. */
export function photoCreator(photo) {
  if (typeof photo?.attribution !== 'string') return null;
  const creator = photo.attribution
    .replace(/^\s*(?:\(c\)|©|copyright)\s*/i, '')
    .replace(/,\s*(?:some|no|all)\s+rights\s+reserved\b.*$/i, '')
    .replace(
      /(?:,\s*|\s*\()(?:CC[\s-]+BY(?:[\s-]+(?:NC|SA|ND))*|CC0|public\s+domain)(?:\s+\d(?:\.\d)?)?\)?\s*$/i,
      '',
    )
    .trim();
  if (
    !creator ||
    /^(?:(?:some|no|all)\s+rights\s+reserved\b|CC(?:0|[\s-]+BY)\b)/i.test(
      creator,
    )
  )
    return null;
  return creator;
}
