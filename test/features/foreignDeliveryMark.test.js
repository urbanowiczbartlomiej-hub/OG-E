// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import {
  installForeignDeliveryMark,
  _resetForeignDeliveryMarkForTest,
} from '../../src/features/foreignDeliveryMark.js';

/** @param {{ src?: string, dst?: string, type?: string, id?: string }} [o] */
const msgHtml = ({ src = '101179', dst = '100431', type = '33', id = '1' } = {}) => `
  <div class="msg" data-msg-id="${id}">
    <div class="rawMessageData" data-raw-messagetype="${type}"
      data-raw-sourceplayerid="${src}" data-raw-sourceplayername="Sender"
      data-raw-sourceplanetcoordinates="5:249:10"
      data-raw-targetplayerid="${dst}" data-raw-targetplanetcoordinates="5:470:14"
      data-raw-cargo='{"metal":1000000,"crystal":0,"deuterium":2500,"food":0}'></div>
    <div class="msgHead">head</div>
  </div>`;

const flush = () => new Promise((r) => setTimeout(r, 0));
const strips = () => [...document.querySelectorAll('.oge-foreign-delivery-strip')];

afterEach(() => {
  _resetForeignDeliveryMarkForTest();
  document.body.innerHTML = '';
});

describe('foreign delivery marker', () => {
  it('marks a delivery from another player with a keyword strip', () => {
    document.body.innerHTML = msgHtml();
    installForeignDeliveryMark();
    const row = document.querySelector('.msg');
    expect(row?.classList.contains('oge-foreign-delivery')).toBe(true);
    expect(strips()).toHaveLength(1);
    const text = strips()[0].textContent ?? '';
    expect(text).toContain('Foreign delivery');
    expect(text).toContain('Sender');
    expect(text).toContain('[5:249:10] → [5:470:14]');
    expect(text).toContain('M 1M · D 2.5k');
  });

  it('leaves the player\'s own transport and other messages alone', () => {
    document.body.innerHTML = msgHtml({ src: '100431', id: '1' }) + msgHtml({ type: '32', id: '2' });
    installForeignDeliveryMark();
    expect(strips()).toHaveLength(0);
    expect(document.querySelector('.oge-foreign-delivery')).toBeNull();
  });

  it('marks messages loaded later, once each', async () => {
    installForeignDeliveryMark();
    installForeignDeliveryMark(); // idempotent
    const box = document.createElement('div');
    box.innerHTML = msgHtml();
    document.body.appendChild(box);
    await flush();
    expect(strips()).toHaveLength(1);
    box.appendChild(document.createElement('span')); // unrelated mutation
    await flush();
    expect(strips()).toHaveLength(1);
  });

  it('renders the sender name as text, never as markup', () => {
    document.body.innerHTML = msgHtml().replace('data-raw-sourceplayername="Sender"',
      'data-raw-sourceplayername="&lt;img src=x onerror=1&gt;"');
    installForeignDeliveryMark();
    expect(strips()[0].querySelector('img')).toBeNull();
    expect(strips()[0].textContent).toContain('<img src=x onerror=1>');
  });
});
