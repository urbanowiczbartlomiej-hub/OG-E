// @vitest-environment happy-dom
// @ts-check
import { describe, it, expect, beforeEach } from 'vitest';
import {
  WAVE_ARM_STATUS_KEY,
  readWaveArmStatus,
  writeWaveArmStatus,
} from '../../src/state/waveArmStatus.js';

beforeEach(() => localStorage.clear());

describe('waveArmStatus', () => {
  it('reads a safe empty status when nothing was written', () => {
    expect(readWaveArmStatus()).toEqual({ armable: 0, phone: false, error: '', at: 0, seenIds: [] });
  });

  it('round-trips what the producer wrote', () => {
    const st = { armable: 2, phone: true, error: '', at: 1000, seenIds: ['eventRow-1', 'eventRow-2'] };
    writeWaveArmStatus(st);
    expect(readWaveArmStatus()).toEqual(st);
  });

  it('defends against a corrupt or older record', () => {
    localStorage.setItem(WAVE_ARM_STATUS_KEY, JSON.stringify({ armable: 'x', phone: 1, seenIds: ['a', 3] }));
    expect(readWaveArmStatus()).toEqual({ armable: 0, phone: false, error: '', at: 0, seenIds: ['a'] });
  });
});
