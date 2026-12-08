import { useTranslations } from 'next-intl';
import type { CompatibilityResult } from '@tadzuna/shared';

const VERDICT_STYLES = {
  yes: {
    bg: 'bg-emerald-950/40',
    border: 'border-emerald-800/50',
    text: 'text-emerald-400',
    dot: 'bg-emerald-500',
  },
  maybe: {
    bg: 'bg-amber-950/40',
    border: 'border-amber-800/50',
    text: 'text-amber-400',
    dot: 'bg-amber-500',
  },
  no: {
    bg: 'bg-red-950/40',
    border: 'border-red-800/50',
    text: 'text-red-400',
    dot: 'bg-red-500',
  },
} as const;

export function CompatibilityBadge({ verdict }: { verdict: CompatibilityResult['verdict'] }) {
  const t = useTranslations('compatibility.verdict');
  const style = VERDICT_STYLES[verdict];

  return (
    <div className={`rounded-2xl border ${style.bg} ${style.border} p-5`}>
      <div className="flex items-center gap-3 mb-2">
        <span className={`h-3 w-3 rounded-full ${style.dot}`} />
        <span className={`text-lg font-semibold ${style.text}`}>{t(`${verdict}.label`)}</span>
      </div>
      <p className="text-sm text-gray-400">{t(`${verdict}.description`)}</p>
    </div>
  );
}
