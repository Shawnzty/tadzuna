'use client';

import { useTranslations } from 'next-intl';
import type { GpuProfile } from '@tadzuna/shared';

const TIERS: GpuProfile['tier'][] = ['consumer', 'professional', 'datacenter'];

interface GpuSelectorProps {
  gpus: GpuProfile[];
  selectedGpuId: string;
  onGpuChange: (gpuId: string) => void;
}

export function GpuSelector({ gpus, selectedGpuId, onGpuChange }: GpuSelectorProps) {
  const t = useTranslations('common');

  return (
    <div>
      <label
        htmlFor="gpu-select"
        className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2 uppercase tracking-wider"
      >
        {t('gpu')}
      </label>
      <select
        id="gpu-select"
        value={selectedGpuId}
        onChange={(e) => onGpuChange(e.target.value)}
        className="w-full h-11 px-4 rounded-xl border border-gray-200 dark:border-gray-700
          bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100
          text-[15px] appearance-none cursor-pointer
          focus:outline-none focus:ring-2 focus:ring-leather/40 focus:border-leather
          transition-all duration-150"
      >
        <option value="">{t('selectGpu')}</option>
        {TIERS.map((tier) => {
          const tierGpus = gpus.filter((g) => g.tier === tier);
          if (tierGpus.length === 0) return null;
          return (
            <optgroup key={tier} label={t(`tiers.${tier}`)}>
              {tierGpus.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
    </div>
  );
}
