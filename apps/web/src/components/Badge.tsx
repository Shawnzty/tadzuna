import { useTranslations } from 'next-intl';
import type { ModelTypeBadge } from '@tadzuna/shared';

const BADGE_ICONS: Record<ModelTypeBadge, string> = {
  vision: '👁',
  tools: '🔧',
  thinking: '💭',
  audio: '🎵',
};

export function Badge({ type }: { type: ModelTypeBadge }) {
  const t = useTranslations('common.badges');

  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg
      bg-gray-100 dark:bg-gray-800 text-xs font-medium text-gray-600 dark:text-gray-300">
      <span className="text-[11px]">{BADGE_ICONS[type]}</span>
      {t(type)}
    </span>
  );
}
