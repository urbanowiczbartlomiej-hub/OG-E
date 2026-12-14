// @vitest-environment happy-dom
// @ts-check
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SPY_LOOK_MARK_KEY,
  readSpyLookMark,
  writeSpyLookMark,
  clearSpyLookMark,
} from '../../src/state/spyLookMark.js';

beforeEach(() => localStorage.clear());

describe('spyLookMark', () => {
  it('reads null when nothing was written', () => {
    expect(readSpyLookMark()).toBeNull();
  });

  it('round-trips a note and clears it', () => {
    const mark = { galaxy: 4, system: 151, rows: [{ position: 3, kind: /** @type {const} */ ('watch') }], at: 1000 };
    writeSpyLookMark(mark);
    expect(readSpyLookMark()).toEqual(mark);
    clearSpyLookMark();
    expect(readSpyLookMark()).toBeNull();
  });

  it('drops malformed rows and rejects a record without coords', () => {
    localStorage.setItem(SPY_LOOK_MARK_KEY, JSON.stringify({
      galaxy: 1, system: 2, at: 5,
      rows: [{ position: 16, kind: 'watch' }, { position: 4, kind: 'x' }, { position: 7, kind: 'new' }, null],
    }));
    expect(readSpyLookMark()?.rows).toEqual([{ position: 7, kind: 'new' }]);
    localStorage.setItem(SPY_LOOK_MARK_KEY, JSON.stringify({ rows: [] }));
    expect(readSpyLookMark()).toBeNull();
  });
});
