// @vitest-environment happy-dom
//
// Behavioral tests for the Travel mission cell on AGR's fleet2 mission bar
// (src/features/travelMission.js). The feature is DOM-bound and reacts to the
// `oge:checkTargetResult` CustomEvent, so we paint a minimal AGR bar, fire the
// event and assert the OBSERVABLE output: the injected cell, its state classes
// and the click AGR's delegated handler would receive.
//
// @ts-check

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  installTravelMission,
  _resetTravelMissionForTest,
} from '../../src/features/travelMission.js';
import { CHECK_TARGET_RESULT_EVENT } from '../../src/lib/ogeEvents.js';

/** AGR 13.2's hard-coded mission bar order — no 16 in it. */
const AGR_MISSIONS = [15, 7, 8, 3, 4, 6, 5, 1, 2, 9, 14];

/**
 * Paint AGR's fleet2 mission bar (`#ago_fleet2 table.missionSelection`).
 *
 * @param {number[]} [missions]
 * @returns {HTMLElement}
 */
const paintBar = (missions = AGR_MISSIONS) => {
  const panel = document.createElement('div');
  panel.id = 'ago_fleet2';
  const table = document.createElement('table');
  table.className = 'missionSelection';
  // Plain elements — happy-dom has no table API (`insertRow` / `rows`).
  const row = document.createElement('tr');
  table.appendChild(row);
  for (const m of missions) {
    const wrap = document.createElement('div');
    const a = document.createElement('a');
    a.className = `missionIcon mission${m}`;
    a.setAttribute('ago-data', JSON.stringify({ mission: m }));
    wrap.appendChild(a);
    const td = document.createElement('td');
    td.appendChild(wrap);
    row.appendChild(td);
  }
  panel.appendChild(table);
  document.body.appendChild(panel);
  // happy-dom does no layout, so `offsetParent` (the feature's visibility
  // probe) reads null for everything — pin it to "rendered".
  Object.defineProperty(table, 'offsetParent', { get: () => panel, configurable: true });
  return table;
};

/** Paint AGR's fleet1 routine strip with routine 6 (Fleet save) on or off. */
const paintFsRoutine = (/** @type {boolean} */ active) => {
  const holder = document.createElement('div');
  if (active) holder.className = 'selected';
  const a = document.createElement('a');
  a.id = 'ago_routine_6';
  holder.appendChild(a);
  document.body.appendChild(holder);
};

/**
 * Fire a target check and let the feature's async handler settle.
 *
 * @param {{ position: number, orders: Record<string, boolean> }} detail
 */
const checkTarget = async (detail) => {
  document.dispatchEvent(new CustomEvent(CHECK_TARGET_RESULT_EVENT, {
    detail: { galaxy: 8, system: 84, type: 1, errorCode: 0, ...detail },
  }));
  await new Promise((r) => setTimeout(r, 0));
};

/** @param {ParentNode} root @returns {HTMLElement | null} */
const ours = (root) => /** @type {HTMLElement | null} */ (root.querySelector('.oge-travel'));

/**
 * Record the mission of every click reaching the bar — what AGR's own
 * delegated handler would act on.
 *
 * @param {HTMLElement} bar
 * @returns {number[]}
 */
const recordPicks = (bar) => {
  /** @type {number[]} */
  const picks = [];
  bar.addEventListener('click', (e) => {
    const icon = /** @type {Element} */ (e.target).closest('.missionIcon');
    if (icon) picks.push(JSON.parse(icon.getAttribute('ago-data') || '{}').mission);
  });
  return picks;
};

const TRAVEL_OK = { '15': true, '16': true };

beforeEach(() => {
  location.search = '?page=ingame&component=fleetdispatch';
  installTravelMission();
});

afterEach(() => {
  _resetTravelMissionForTest();
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

describe('the Travel cell', () => {
  it('is added to AGR\'s bar as a mission-16 cell AGR\'s handler understands', async () => {
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    const cell = ours(bar);
    expect(cell).not.toBeNull();
    expect(cell?.classList.contains('missionIcon')).toBe(true);
    expect(cell?.classList.contains('mission16')).toBe(true);
    expect(JSON.parse(cell?.getAttribute('ago-data') || '{}')).toEqual({ mission: 16 });
    expect(bar.querySelectorAll('td').length).toBe(AGR_MISSIONS.length + 1);
  });

  it('is lit only while the game allows Travel for the target', async () => {
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(ours(bar)?.classList.contains('on')).toBe(true);
    await checkTarget({ position: 14, orders: { '15': false, '16': false } });
    expect(ours(bar)?.classList.contains('on')).toBe(false);
  });

  it('is added once, however many target checks arrive', async () => {
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(bar.querySelectorAll('.oge-travel').length).toBe(1);
  });

  it('carries the game\'s localized mission name as its tooltip', async () => {
    const li = document.createElement('li');
    li.id = 'button16';
    const label = document.createElement('span');
    label.className = 'textlabel';
    label.textContent = 'Podróż';
    li.appendChild(label);
    document.body.appendChild(li);
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(ours(bar)?.title).toBe('Podróż');
  });

  it('falls back to a labelled text tile when the native sprite is unreadable', async () => {
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(ours(bar)?.classList.contains('oge-travel-text')).toBe(true);
    expect(ours(bar)?.textContent).toBe('Travel');
  });

  it('starts selected when the page was opened with mission=16', async () => {
    location.search = '?page=ingame&component=fleetdispatch&mission=16';
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(ours(bar)?.classList.contains('selected')).toBe(true);
  });

  it('follows the mission picked in the bar', async () => {
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    const cell = /** @type {HTMLElement} */ (ours(bar));
    cell.click();
    expect(cell.classList.contains('selected')).toBe(true);
    /** @type {HTMLElement} */ (bar.querySelector('.mission15')).click();
    expect(cell.classList.contains('selected')).toBe(false);
  });
});

describe('the Fleet save substitution', () => {
  it('picks Travel once when AGR\'s Fleet save routine aims at position 16', async () => {
    paintFsRoutine(true);
    const bar = paintBar();
    const picks = recordPicks(bar);
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(picks).toEqual([16]);
    expect(ours(bar)?.classList.contains('selected')).toBe(true);
    // A later target check on the same panel must not re-pick.
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(picks).toEqual([16]);
  });

  it('does not override a mission picked after the automatic one', async () => {
    paintFsRoutine(true);
    const bar = paintBar();
    const picks = recordPicks(bar);
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    /** @type {HTMLElement} */ (bar.querySelector('.mission15')).click();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(picks).toEqual([16, 15]);
    expect(ours(bar)?.classList.contains('selected')).toBe(false);
  });

  it('leaves the mission alone without the Fleet save routine', async () => {
    paintFsRoutine(false);
    const bar = paintBar();
    const picks = recordPicks(bar);
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(picks).toEqual([]);
  });

  it('leaves the mission alone for a target other than position 16', async () => {
    paintFsRoutine(true);
    const bar = paintBar();
    const picks = recordPicks(bar);
    await checkTarget({ position: 8, orders: TRAVEL_OK });
    expect(picks).toEqual([]);
  });

  it('leaves the mission alone when the game refuses Travel', async () => {
    paintFsRoutine(true);
    const bar = paintBar();
    const picks = recordPicks(bar);
    await checkTarget({ position: 16, orders: { '15': true } });
    expect(picks).toEqual([]);
  });

  it('does not click again when the panel already opened on Travel', async () => {
    location.search = '?page=ingame&component=fleetdispatch&mission=16';
    paintFsRoutine(true);
    const bar = paintBar();
    const picks = recordPicks(bar);
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(picks).toEqual([]);
  });
});

describe('standing down for an AGR that knows mission 16', () => {
  it('adds no cell of its own next to AGR\'s Travel cell', async () => {
    const bar = paintBar([...AGR_MISSIONS, 16]);
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(ours(bar)).toBeNull();
    expect(bar.querySelectorAll('td').length).toBe(AGR_MISSIONS.length + 1);
  });

  it('removes its own cell once AGR\'s appears on the same bar', async () => {
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(ours(bar)).not.toBeNull();
    const a = document.createElement('a');
    a.className = 'missionIcon mission16';
    a.setAttribute('ago-data', JSON.stringify({ mission: 16 }));
    const td = document.createElement('td');
    td.appendChild(a);
    bar.querySelector('tr')?.appendChild(td);
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(ours(bar)).toBeNull();
    expect(bar.querySelectorAll('.mission16').length).toBe(1);
  });

  it('routes the Fleet save substitution through AGR\'s cell', async () => {
    paintFsRoutine(true);
    const bar = paintBar([...AGR_MISSIONS, 16]);
    const picks = recordPicks(bar);
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(picks).toEqual([16]);
  });

  it('does nothing when AGR has already picked Travel itself', async () => {
    paintFsRoutine(true);
    const bar = paintBar([...AGR_MISSIONS, 16]);
    bar.querySelector('.mission16')?.classList.add('selected');
    const picks = recordPicks(bar);
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(picks).toEqual([]);
  });
});

describe('install', () => {
  it('is idempotent and stops reacting after dispose', async () => {
    const dispose = installTravelMission();
    expect(installTravelMission()).toBe(dispose);
    dispose();
    const bar = paintBar();
    await checkTarget({ position: 16, orders: TRAVEL_OK });
    expect(ours(bar)).toBeNull();
  });
});
