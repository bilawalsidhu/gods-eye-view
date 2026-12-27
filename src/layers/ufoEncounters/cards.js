import { formatDate, msg, t } from '../../i18n/index.js';
import { ERA_COLORS } from './eras.js';

export const ERA_LABELS = Object.freeze({
  '1940s-1960s': msg('1940s–1960s'),
  '1970s-1980s': msg('1970s–1980s'),
  '1990s-2000s': msg('1990s–2000s'),
  '2010s-present': msg('2010s–Present'),
});
import { UFO115_ARCHIVE_URL } from './records.js';

const CLASSIFICATION_LABELS = Object.freeze({
  documented: 'Documented Record',
  official_investigation: 'Official Investigation',
  multiple_witness: 'Multiple-Witness Report',
  disputed: 'Disputed Account',
  alleged_retrieval: 'Alleged Retrieval',
  unverified: 'Unverified Report',
  dramatized: 'Dramatized Lore',
});

function formatIncidentDate(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  if (!match) return date || '';
  return formatDate(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
    { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' },
  );
}

export function classificationLabel(classification) {
  const key = String(classification || '').toLowerCase();
  return (
    CLASSIFICATION_LABELS[key] ||
    key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) ||
    'Documented Record'
  );
}

/**
 * Build the structured card payload for a selected UFO / UAP encounter:
 * hero WebP image, classification badge, crisp bullet facts, and editorial dossier link.
 */
export function describeUfoEncounter(record) {
  const dateLabel =
    formatIncidentDate(record.date) ||
    (Number.isInteger(record.year) ? String(record.year) : '');
  const locationLabel = [record.place, record.country].filter(Boolean).join(', ');
  const clsLabel = classificationLabel(record.classification);

  let bullets = Array.isArray(record.bullets) ? [...record.bullets] : [];
  if (!bullets.length) {
    const whenWhere = [dateLabel, locationLabel].filter(Boolean).join(' · ');
    if (whenWhere) bullets.push(whenWhere);
    const cats = (record.categories || []).slice(0, 3).join(', ');
    bullets.push([clsLabel, cats].filter(Boolean).join(' · '));
    if (record.summary) {
      const first = (record.summary.match(/^[^.!?]+[.!?]/) || [record.summary])[0].trim();
      bullets.push(first.length > 165 ? `${first.slice(0, 162).replace(/\s+\S*$/, '')}…` : first);
    }
  }

  return {
    id: record.id,
    slug: record.slug,
    title: record.name,
    eyebrow: [dateLabel, record.country].filter(Boolean).join(' · '),
    classificationLabel: clsLabel,
    era: record.era,
    eraLabel: ERA_LABELS[record.era] ? t(ERA_LABELS[record.era]) : record.era,
    eraColor: ERA_COLORS[record.era] || '#ffd200',
    image: record.image || null,
    imageAlt: record.imageAlt || record.name,
    bullets,
    url: record.url || UFO115_ARCHIVE_URL,
    ctaLabel: t('Read full dossier'),
    sourceLabel: 'UFO115 Evidence Timeline · CC-BY-4.0',
  };
}
