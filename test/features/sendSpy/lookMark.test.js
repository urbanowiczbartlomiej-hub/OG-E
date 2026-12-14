// @vitest-environment happy-dom
// @ts-check
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { installLookMark, refreshLookMark, _resetLookMarkForTest } from '../../../src/features/sendSpy/lookMark.js';
import { writeSpyLookMark, readSpyLookMark } from '../../../src/state/spyLookMark.js';

/** Render a 15-row galaxy table for g:s, the way the game re-renders it. */
const renderSystem = (/** @type {number} */ g, /** @type {number} */ s) => {
  /** @type {HTMLInputElement} */ (document.getElementById('galaxy_input')).value = String(g);
  /** @type {HTMLInputElement} */ (document.getElementById('system_input')).value = String(s);
  const content = /** @type {HTMLElement} */ (document.getElementById('galaxyContent'));
  content.innerHTML = Array.from({ length: 15 }, (_, i) => (
    `<div class="galaxyRow ctContentRow" id="galaxyRow${i + 1}"></div>`
  )).join('');
};

const markOf = (/** @type {number} */ p) => document.getElementById(`galaxyRow${p}`)?.getAttribute('data-oge-look') ?? null;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  window.location.href = 'https://s1-en.ogame.gameforge.com/game/index.php?page=ingame&component=galaxy&galaxy=4&system=151';
  document.body.innerHTML = `
    <input id="galaxy_input" value="4"><input id="system_input" value="151">
    <div id="galaxyContent"></div>`;
  renderSystem(4, 151);
});

afterEach(() => _resetLookMarkForTest());

describe('Look row marks', () => {
  it('marks the noted rows when the view shows the noted system; a newcomer wins its slot', () => {
    writeSpyLookMark({
      galaxy: 4, system: 151, at: Date.now(),
      rows: [{ position: 3, kind: 'watch' }, { position: 9, kind: 'watch' }, { position: 9, kind: 'new' }],
    });
    installLookMark();
    expect(markOf(3)).toBe('watch');
    expect(markOf(9)).toBe('new');
    expect(markOf(4)).toBeNull();
  });

  it('re-applies after the game re-renders the table', async () => {
    installLookMark();
    writeSpyLookMark({ galaxy: 4, system: 151, at: Date.now(), rows: [{ position: 5, kind: 'watch' }] });
    refreshLookMark();
    renderSystem(4, 151);
    await flush();
    expect(markOf(5)).toBe('watch');
  });

  it('waits for an in-page hop, then drops the note once the player moves on', async () => {
    installLookMark();
    writeSpyLookMark({ galaxy: 4, system: 200, at: Date.now(), rows: [{ position: 2, kind: 'new' }] });
    refreshLookMark();
    expect(markOf(2)).toBeNull();
    expect(readSpyLookMark()).not.toBeNull(); // not landed yet — kept
    renderSystem(4, 200);
    await flush();
    expect(markOf(2)).toBe('new');
    renderSystem(4, 201);
    await flush();
    expect(markOf(2)).toBeNull();
    expect(readSpyLookMark()).toBeNull();
  });

  it('an expired note never lands', () => {
    writeSpyLookMark({ galaxy: 4, system: 151, at: Date.now() - 11 * 60_000, rows: [{ position: 3, kind: 'watch' }] });
    installLookMark();
    expect(markOf(3)).toBeNull();
    expect(readSpyLookMark()).toBeNull();
  });
});
