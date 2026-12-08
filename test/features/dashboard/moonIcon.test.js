// @vitest-environment happy-dom

// @ts-check
import { describe, it, expect } from 'vitest';
import { moonIcon, fillMoonIcons } from '../../../src/features/dashboard/moonIcon.js';
import { MOON_ICON_URL } from '../../../src/lib/gameDom.js';

describe('moonIcon', () => {
  it('builds an inline <img> of the game moon picture at the given size', () => {
    const img = moonIcon(13);
    expect(img.tagName).toBe('IMG');
    expect(img.getAttribute('src')).toBe(MOON_ICON_URL);
    expect(img.alt).toBe('moon');
    expect(img.style.width).toBe('13px');
  });
});

describe('fillMoonIcons', () => {
  it('fills every data-moon-icon placeholder with the picture', () => {
    document.body.innerHTML = '<button><img data-moon-icon alt=""> moons</button><img data-moon-icon>';
    fillMoonIcons();
    const imgs = document.querySelectorAll('img[data-moon-icon]');
    expect(imgs.length).toBe(2);
    for (const img of imgs) expect(img.getAttribute('src')).toBe(MOON_ICON_URL);
    // An explicit empty alt (decorative, the button says "moons") is kept.
    expect(imgs[0].getAttribute('alt')).toBe('');
    expect(imgs[1].getAttribute('alt')).toBe('moon');
    document.body.innerHTML = '';
  });
});
