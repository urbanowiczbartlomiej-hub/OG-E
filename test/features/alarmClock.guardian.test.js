// @vitest-environment happy-dom
//
// Behavioral tests for the fleet GUARDIAN surface
// (`src/features/alarmClock/guardian.js`).
//
// The guardian is the loud half of the post-landing watch: while the unified
// fleet-reminder store (`state/fleetReminders.js`) holds the armed set, the
// guardian floats ONE warning button on the unified FAB —
//   • tap        → off a fleetdispatch screen this is two-step: the 1st tap
//                  ACKs ("I'm here" — silences the pulse, stays put) and the
//                  2nd navigates to the body to re-save;
//   • long-press → clear this reminder (via the producer's dismiss command).
// It also rides the FAB's `fabBtnSize` setting live (no visibility gate —
// the guardian is a safety prompt).
//
// We mock the heavy *view* (`shared/button.js` + `shared/buttonChrome.js`) so we
// can capture the button config and drive its `onTap`/`onHold` directly, and we
// mock the reminder store's read (`readFleetReminders`). The real
// `settingsStore` (defaults to fabBtnSize:320) is used — happy-dom gives us a
// working `localStorage`.
//
// @ts-check

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mock the shared button view ────────────────────────────────────────────
// `createButton` records every config it was given and returns a fake Button
// whose methods are spies. `labelLines` is kept faithful (guardian.js calls it
// to build the label) so we can still assert the rendered text.
const buttonMock = vi.hoisted(() => {
  /** @type {any[]} */
  const created = [];
  /** @type {{ value: any }} */
  const last = { value: null };
  return { created, last };
});

vi.mock('../../src/features/shared/button.js', () => ({
  /** @param {{ main: string, sub?: string, hint?: string }} parts */
  labelLines: ({ main, sub, hint }) => {
    /** @type {{ text: string }[]} */
    const lines = [{ text: main }];
    if (sub) lines.push({ text: sub });
    if (hint) lines.push({ text: hint });
    return lines;
  },
  /** @param {any} cfg */
  createButton: (cfg) => {
    const btn = {
      cfg,
      el: document.createElement('div'),
      paintLines: vi.fn(),
      setProgress: vi.fn(),
      resize: vi.fn(),
      dispose: vi.fn(),
    };
    buttonMock.created.push(btn);
    buttonMock.last.value = btn;
    return btn;
  },
}));

const installButtonChrome = vi.hoisted(() => vi.fn());
vi.mock('../../src/features/shared/buttonChrome.js', () => ({ installButtonChrome }));

// ── Mock the fleet-reminder store's read ───────────────────────────────────
/** @typedef {{ bodyKey: string, landedAt: number }} Reminder */
const readFleetReminders = vi.hoisted(() =>
  vi.fn(/** @returns {Reminder[]} */ () => []),
);
vi.mock('../../src/state/fleetReminders.js', () => ({ readFleetReminders }));

import { installGuardian, _resetGuardianForTest } from '../../src/features/alarmClock/guardian.js';
import { EVENT_BOX_LOADED_EVENT, FLEET_REMINDER_CHANGED_EVENT } from '../../src/lib/ogeEvents.js';
import { settingsStore } from '../../src/state/settings.js';

/**
 * One armed reminder as the store surfaces it — just its body and landing time.
 *
 * @param {{ bodyKey: string, landedAt?: number }} o
 * @returns {Reminder}
 */
const landed = ({ bodyKey, landedAt = 1000 }) => ({ bodyKey, landedAt });

/** The most-recently created fake button (or null). */
const lastBtn = () => buttonMock.last.value;

/** The single zone config of the live button. */
const zone = () => lastBtn().cfg.zones[0];

/**
 * Paint the left planet list so `navigateToBody` can resolve a coords → href.
 *
 * @param {{ coords: string, planetHref?: string, moonHref?: string }} o
 * @returns {void}
 */
const paintPlanetList = ({ coords, planetHref, moonHref }) => {
  const moon = moonHref
    ? `<a class="moonlink" href="${moonHref}"></a>`
    : '';
  document.body.innerHTML = `
    <div id="planetList">
      <div class="smallplanet" id="planet-3">
        <a class="planetlink" href="${planetHref || '#'}">
          <span class="planet-koords">[${coords}]</span>
        </a>
        ${moon}
      </div>
    </div>`;
};

beforeEach(() => {
  document.body.innerHTML = '';
  // Reset the URL query: a prior tap test navigates to a gameforge
  // fleetdispatch URL, and that lingering `component=fleetdispatch` would push
  // later cases onto the guardian's on-dispatch branch. (happy-dom 14 honours a
  // direct `location.search =` write — the same workaround the recorder test uses.)
  location.search = '';
  readFleetReminders.mockReturnValue([]);
  installButtonChrome.mockClear();
  buttonMock.created.length = 0;
  buttonMock.last.value = null;
  // Known FAB state: size 320 (the schema default, but assert it).
  settingsStore.set({ ...settingsStore.get(), fabBtnSize: 320 });
});

afterEach(() => {
  _resetGuardianForTest();
});

describe('installGuardian — mounting', () => {
  it('mounts no button when the reminder set is empty', () => {
    installGuardian({});
    expect(lastBtn()).toBeNull();
    expect(installButtonChrome).not.toHaveBeenCalled();
  });

  it('mounts one warning button when a reminder is armed and the FAB is on', () => {
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({});
    expect(lastBtn()).not.toBeNull();
    expect(installButtonChrome).toHaveBeenCalledTimes(1);
    // Built on the unified FAB at the settings-driven size.
    expect(lastBtn().cfg.module.id).toBe('guard');
    expect(lastBtn().cfg.size).toBe(320);
  });

  it('is idempotent — a second install does not build a second button', () => {
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    const dispose1 = installGuardian({});
    const dispose2 = installGuardian({});
    expect(dispose2).toBe(dispose1);
    expect(buttonMock.created).toHaveLength(1);
  });
});

describe('installGuardian — label', () => {
  it('paints the single coords as the subtitle for one bare fleet', () => {
    readFleetReminders.mockReturnValue([landed({ bodyKey: '4:115:8:1' })]);
    installGuardian({});
    const lines = lastBtn().paintLines.mock.calls.at(-1)[1];
    const texts = lines.map(/** @param {{ text: string }} l */ (l) => l.text);
    // What happens (the ring time), where, and what a tap / hold does.
    expect(texts[0]).toMatch(/^(Rings|Rang) [0-9]/);
    expect(texts).toContain('4:115:8');
    expect(texts.at(-1)).toContain('hold cancel');
  });

  it('summarises the overflow as "coords +N" for multiple bare fleets', () => {
    readFleetReminders.mockReturnValue([
      landed({ bodyKey: '1:2:3:1' }),
      landed({ bodyKey: '4:5:6:3' }),
      landed({ bodyKey: '7:8:9:1' }),
    ]);
    installGuardian({});
    const texts = lastBtn().paintLines.mock.calls
      .at(-1)[1].map(/** @param {{ text: string }} l */ (l) => l.text);
    expect(texts).toContain('1:2:3 +2');
  });
});

describe('installGuardian — tap (ack + navigate)', () => {
  it('acks the primary body then navigates to its planet fleetdispatch page', () => {
    const ack = vi.fn();
    paintPlanetList({
      coords: '1:2:3',
      planetHref: 'https://s1.ogame.gameforge.com/game/index.php?page=ingame&component=overview&cp=33',
    });
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({ ack });

    // First tap ACKs only — silences the pulse, snoozes the push, stays put.
    zone().onTap();
    expect(ack).toHaveBeenCalledWith('1:2:3:1');
    expect(window.location.href).not.toContain('component=fleetdispatch');

    // Second tap (while still armed) navigates to the body's fleetdispatch.
    zone().onTap();
    expect(window.location.href).toContain('component=fleetdispatch');
    expect(window.location.href).toContain('cp=33');
  });

  it('follows the MOON link when the body type is 3', () => {
    const ack = vi.fn();
    paintPlanetList({
      coords: '1:2:3',
      planetHref: 'https://s1.ogame.gameforge.com/game/index.php?page=ingame&cp=33',
      moonHref: 'https://s1.ogame.gameforge.com/game/index.php?page=ingame&cp=44',
    });
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:3' })]);
    installGuardian({ ack });

    // First tap ACKs; the second navigates — to the MOON link for a type-3 body.
    zone().onTap();
    zone().onTap();

    expect(window.location.href).toContain('cp=44');
    expect(window.location.href).toContain('component=fleetdispatch');
  });
});

describe('installGuardian — active-body gate (on fleetdispatch)', () => {
  /** Stamp the page's own-body meta tags (what `readCurrentBody` reads).
   * @param {string} coords @param {'planet'|'moon'} type */
  const setBodyMeta = (coords, type) => {
    document.querySelectorAll('meta[name^="ogame-planet"]').forEach((m) => m.remove());
    document.head.insertAdjacentHTML(
      'beforeend',
      `<meta name="ogame-planet-coordinates" content="${coords}">`
      + `<meta name="ogame-planet-type" content="${type}">`,
    );
  };
  afterEach(() => {
    document.querySelectorAll('meta[name^="ogame-planet"]').forEach((m) => m.remove());
  });

  /** The texts of the most recent paint. @returns {string[]} */
  const paintedTexts = () => lastBtn().paintLines.mock.calls
    .at(-1)[1].map(/** @param {{ text: string }} l */ (l) => l.text);

  it("promises 'Fleet save' only on a bare body's OWN fleetdispatch", () => {
    location.search = '?page=ingame&component=fleetdispatch';
    setBodyMeta('1:2:3', 'planet');
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({});
    expect(paintedTexts()).toContain('Fleet save');
  });

  it("a DIFFERENT body's fleetdispatch reads as away (no 'Fleet save'), and the tap ACKS instead of saving", () => {
    location.search = '?page=ingame&component=fleetdispatch';
    setBodyMeta('2:2:2', 'planet'); // standing on planet B's fleet page
    const ack = vi.fn();
    paintPlanetList({
      coords: '1:2:3',
      planetHref: 'https://s1.ogame.gameforge.com/game/index.php?page=ingame&component=overview&cp=33',
    });
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({ ack });
    expect(paintedTexts()[0]).toMatch(/^(Rings|Rang) [0-9]/); // the "away" face, not 'Fleet save'

    // First tap = ACK only — it must NOT drive a fleet-save from planet B.
    zone().onTap();
    expect(ack).toHaveBeenCalledWith('1:2:3:1');
    expect(window.location.href).not.toContain('cp=33');

    // Second tap navigates to the bare body's fleetdispatch.
    zone().onTap();
    expect(window.location.href).toContain('cp=33');
    expect(window.location.href).toContain('component=fleetdispatch');
  });

  it('MOON A does not pass for bare PLANET A — same coords, different body', () => {
    location.search = '?page=ingame&component=fleetdispatch';
    setBodyMeta('1:2:3', 'moon'); // we're on the MOON at those coords
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({});
    expect(paintedTexts()[0]).toMatch(/^(Rings|Rang) [0-9]/); // the "away" face, not 'Fleet save'
  });
});

describe('installGuardian — long-press (dismiss)', () => {
  it('calls the injected dismiss with the primary body, then drops it from the set', () => {
    const dismiss = vi.fn();
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1', landedAt: 555 })]);
    installGuardian({ dismiss });

    // After the producer command lands (FR tombstone written), the entry is
    // gone on the next read.
    dismiss.mockImplementation(() => readFleetReminders.mockReturnValue([]));
    zone().onHold();

    expect(dismiss).toHaveBeenCalledWith('1:2:3:1');
    // Re-read empties the set → button torn down.
    expect(lastBtn().dispose).toHaveBeenCalled();
  });

  it('wires the deliberate hold duration onto the button', () => {
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({});
    expect(lastBtn().cfg.holdMs).toBe(1500);
  });
});

describe('installGuardian — reactivity', () => {
  it('re-reads the reminder set on every eventbox refresh', () => {
    installGuardian({});
    expect(lastBtn()).toBeNull();

    // A fleet lands; the next eventbox load surfaces the button.
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    document.dispatchEvent(new CustomEvent(EVENT_BOX_LOADED_EVENT));
    expect(lastBtn()).not.toBeNull();
  });

  it('re-reads the reminder set on a reminder-changed event (chip / producer arm)', () => {
    installGuardian({});
    expect(lastBtn()).toBeNull();

    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    document.dispatchEvent(new CustomEvent(FLEET_REMINDER_CHANGED_EVENT));
    expect(lastBtn()).not.toBeNull();
  });

  it('live-resizes the mounted button when fabBtnSize changes', () => {
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({});
    settingsStore.set({ ...settingsStore.get(), fabBtnSize: 96 });
    expect(lastBtn().resize).toHaveBeenCalledWith(96);
  });
});

describe('installGuardian — progress arc', () => {
  it('setProgress is called on mount with elapsed/interval fraction', () => {
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({});
    // pulseTick fires immediately on render(); setProgress must have been called.
    expect(lastBtn().setProgress).toHaveBeenCalled();
    const [pct] = lastBtn().setProgress.mock.calls.at(-1);
    expect(pct).toBeGreaterThanOrEqual(0);
    expect(pct).toBeLessThanOrEqual(1);
  });

  it('resets progress to 0 when the player acks (taps off-fleetdispatch)', () => {
    const ack = vi.fn();
    paintPlanetList({ coords: '1:2:3', planetHref: 'https://s1.ogame.gameforge.com/?cp=1' });
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    installGuardian({ ack });

    lastBtn().setProgress.mockClear();
    zone().onTap(); // first tap = ackPresence
    expect(lastBtn().setProgress).toHaveBeenCalledWith(0);
  });
});

describe('installGuardian — teardown', () => {
  it('dispose() tears down the button, the listeners and the settings sub', () => {
    readFleetReminders.mockReturnValue([landed({ bodyKey: '1:2:3:1' })]);
    const dispose = installGuardian({});
    const btn = lastBtn();
    dispose();

    expect(btn.dispose).toHaveBeenCalled();

    // Listeners gone: later events must not rebuild a button.
    buttonMock.last.value = null;
    document.dispatchEvent(new CustomEvent(EVENT_BOX_LOADED_EVENT));
    document.dispatchEvent(new CustomEvent(FLEET_REMINDER_CHANGED_EVENT));
    expect(lastBtn()).toBeNull();

    // Settings sub gone: a size poke must not rebuild a button either.
    settingsStore.set({ ...settingsStore.get(), fabBtnSize: 111 });
    settingsStore.set({ ...settingsStore.get(), fabBtnSize: 320 });
    expect(lastBtn()).toBeNull();
  });
});
