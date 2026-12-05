import { describe, it, expect } from 'vitest';
import {
  foreignDeliveryFromBag,
  parseCargo,
  compactAmount,
  cargoSummary,
} from '../../src/domain/foreignDelivery.js';

/** @param {Record<string, string>} [o] */
const bag = (o = {}) => ({
  messagetype: '33',
  sourceplayerid: '101179',
  sourceplayername: 'Sender',
  sourceplanetcoordinates: '5:249:10',
  targetplayerid: '100431',
  targetplanetcoordinates: '5:470:14',
  cargo: '{"metal":1000000,"crystal":1000000,"deuterium":1000000,"food":0}',
  timestamp: '1796484995',
  ...o,
});

describe('foreignDeliveryFromBag', () => {
  it('reads a type-33 delivery from another player', () => {
    expect(foreignDeliveryFromBag(bag())).toEqual({
      sourcePlayerId: '101179',
      sourcePlayerName: 'Sender',
      sourceCoords: '5:249:10',
      targetCoords: '5:470:14',
      metal: 1e6, crystal: 1e6, deuterium: 1e6, food: 0,
      timestamp: 1796484995,
    });
  });

  it('ignores the player\'s own transport and other message types', () => {
    expect(foreignDeliveryFromBag(bag({ sourceplayerid: '100431' }))).toBeNull();
    expect(foreignDeliveryFromBag(bag({ messagetype: '32' }))).toBeNull();
  });

  it('needs both player ids to tell it apart from own logistics', () => {
    expect(foreignDeliveryFromBag(bag({ sourceplayerid: '' }))).toBeNull();
    expect(foreignDeliveryFromBag(bag({ targetplayerid: '' }))).toBeNull();
    expect(foreignDeliveryFromBag(bag({ sourceplayerid: '0' }))).toBeNull();
  });

  it('still flags it with a malformed cargo or timestamp', () => {
    const d = foreignDeliveryFromBag(bag({ cargo: 'not json', timestamp: 'x' }));
    expect(d).toMatchObject({ metal: 0, crystal: 0, deuterium: 0, food: 0, timestamp: null });
  });
});

describe('cargo formatting', () => {
  it('parseCargo drops negatives and junk', () => {
    expect(parseCargo('{"metal":-5,"crystal":"12","deuterium":null}'))
      .toEqual({ metal: 0, crystal: 12, deuterium: 0, food: 0 });
    expect(parseCargo(undefined)).toEqual({ metal: 0, crystal: 0, deuterium: 0, food: 0 });
  });

  it('compactAmount uses k / M / G with at most two decimals', () => {
    expect(compactAmount(950)).toBe('950');
    expect(compactAmount(12_500)).toBe('12.5k');
    expect(compactAmount(1_000_000)).toBe('1M');
    expect(compactAmount(2_340_000_000)).toBe('2.34G');
  });

  it('cargoSummary leaves out empty resources', () => {
    const d = /** @type {any} */ (foreignDeliveryFromBag(bag({ cargo: '{"metal":1000000,"deuterium":5000}' })));
    expect(cargoSummary(d)).toBe('M 1M · D 5k');
    expect(cargoSummary({ ...d, metal: 0, deuterium: 0 })).toBe('');
  });
});
