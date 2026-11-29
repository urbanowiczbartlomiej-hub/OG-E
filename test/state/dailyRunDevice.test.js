// @vitest-environment happy-dom
// The two per-device Daily Run memories: the zone used last (the button draws
// it larger) and the fleet-saves already looked at (so a new one can be told).

import { describe, it, expect, beforeEach } from 'vitest';
import {
  readDailyRunFocus, writeDailyRunFocus, clearDailyRunFocus, DAILY_RUN_FOCUS_KEY,
} from '../../src/state/dailyRunFocus.js';
import {
  readDailyRunFsSeen, writeDailyRunFsSeen, DAILY_RUN_FS_SEEN_KEY,
} from '../../src/state/dailyRunFsSeen.js';

beforeEach(() => {
  localStorage.removeItem(DAILY_RUN_FOCUS_KEY);
  localStorage.removeItem(DAILY_RUN_FS_SEEN_KEY);
});

describe('dailyRunFocus', () => {
  it('nothing remembered → null; a written zone reads back; clear forgets it', () => {
    expect(readDailyRunFocus()).toBe(null);
    writeDailyRunFocus('collect');
    expect(readDailyRunFocus()).toBe('collect');
    clearDailyRunFocus();
    expect(readDailyRunFocus()).toBe(null);
  });

  it('a stored value that is not a zone reads as null', () => {
    localStorage.setItem(DAILY_RUN_FOCUS_KEY, 'bottom');
    expect(readDailyRunFocus()).toBe(null);
  });
});

describe('dailyRunFsSeen', () => {
  it('"never looked" (null) is distinct from "looked, none in flight" ([])', () => {
    expect(readDailyRunFsSeen()).toBe(null);
    writeDailyRunFsSeen([]);
    expect(readDailyRunFsSeen()).toEqual([]);
    writeDailyRunFsSeen(['eventRow-1', 'eventRow-2']);
    expect(readDailyRunFsSeen()).toEqual(['eventRow-1', 'eventRow-2']);
  });

  it('junk in storage reads as never looked', () => {
    localStorage.setItem(DAILY_RUN_FS_SEEN_KEY, '{"a":1}');
    expect(readDailyRunFsSeen()).toBe(null);
  });
});
