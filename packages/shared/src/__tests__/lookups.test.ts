import { describe, it, expect } from 'vitest';
import { MODEL_FAMILIES } from '../data/models';
import { GPU_PROFILES } from '../data/gpus';
import { getFamilyById, getGpuById } from '../lookups';

describe('bundled data', () => {
  it('has model families, each with variants that point back to it', () => {
    expect(MODEL_FAMILIES.length).toBeGreaterThan(5);
    for (const f of MODEL_FAMILIES) {
      expect(f.id && f.name && f.variants.length > 0).toBeTruthy();
      expect(f.variants.every((v) => v.familyId === f.id)).toBe(true);
    }
  });

  it('has NVIDIA GPU profiles', () => {
    expect(GPU_PROFILES.length).toBeGreaterThan(10);
    expect(GPU_PROFILES.every((g) => g.vendor === 'NVIDIA')).toBe(true);
  });
});

describe('data lookups', () => {
  it('finds a family by id', () => {
    const family = getFamilyById('llama-3.1');
    expect(family).toBeDefined();
    expect(family!.name).toBe('Llama 3.1');
  });

  it('returns undefined for unknown family', () => {
    expect(getFamilyById('nonexistent')).toBeUndefined();
  });

  it('finds a GPU by id', () => {
    const gpu = getGpuById('rtx-4090-24gb');
    expect(gpu).toBeDefined();
    expect(gpu!.vramGB).toBe(24);
  });

  it('returns undefined for unknown GPU', () => {
    expect(getGpuById('nonexistent')).toBeUndefined();
  });
});
