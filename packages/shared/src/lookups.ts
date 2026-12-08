import { MODEL_FAMILIES } from './data/models';
import { GPU_PROFILES } from './data/gpus';
import type { ModelFamily, GpuProfile } from './types';

export function getFamilyById(familyId: string): ModelFamily | undefined {
  return MODEL_FAMILIES.find((f) => f.id === familyId);
}

export function getGpuById(gpuId: string): GpuProfile | undefined {
  return GPU_PROFILES.find((g) => g.id === gpuId);
}
