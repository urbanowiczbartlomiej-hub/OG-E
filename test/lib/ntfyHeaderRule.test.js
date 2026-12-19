// The declarativeNetRequest rule that lets OG-E publish to ntfy.sh (see the
// "Publishing needs no web origin" note in src/sync/ntfyReconciler.js) is a
// static JSON file wired through the manifest and the build's copy step. None
// of that is exercised by a unit test of the code, so this guards the wiring:
// a typo in any of the three places fails silently in the browser (the rule
// just does not load, and every reminder is refused again).
//
// @ts-check

import { describe, it, expect } from 'vitest';
// @ts-ignore -- the project ships no @types/node; vitest itself runs on Node.
import { readFileSync } from 'node:fs';
import manifest from '../../manifest.json';
import rules from '../../src/dnr/ntfy.json';

const RULE_SRC = 'src/dnr/ntfy.json';
/** The build step that must carry the rule file into dist/. */
const copyStatic = /** @type {string} */ (
  readFileSync(new URL('../../scripts/copy-static.mjs', import.meta.url), 'utf8')
);

describe('the ntfy.sh header rule', () => {
  it('is declared in the manifest with the host-scoped permission', () => {
    expect(manifest.permissions).toContain('declarativeNetRequestWithHostAccess');
    expect(manifest.permissions).not.toContain('declarativeNetRequest');
    expect(manifest.host_permissions).toContain('https://ntfy.sh/*');
    expect(manifest.declarative_net_request.rule_resources).toEqual([
      { id: 'ntfy', enabled: true, path: 'dnr/ntfy.json' },
    ]);
  });

  it('is copied by the build to the path the manifest names', () => {
    const [{ path }] = manifest.declarative_net_request.rule_resources;
    expect(copyStatic).toContain(`copy('${RULE_SRC}', 'dist/${path}')`);
  });

  it('only removes the cross-site request headers — nothing is blocked or redirected', () => {
    expect(rules).toHaveLength(1);
    const [{ action }] = rules;
    expect(action.type).toBe('modifyHeaders');
    expect(Object.keys(action).sort()).toEqual(['requestHeaders', 'type']);
    expect(action.requestHeaders).toEqual([
      { header: 'origin', operation: 'remove' },
      { header: 'referer', operation: 'remove' },
      { header: 'sec-fetch-site', operation: 'remove' },
      { header: 'sec-fetch-mode', operation: 'remove' },
      { header: 'sec-fetch-dest', operation: 'remove' },
    ]);
  });

  it('matches write requests to ntfy.sh only, and not ntfy\'s own pages', () => {
    const [{ condition }] = rules;
    expect(condition.urlFilter).toBe('|https://ntfy.sh/');
    expect([...condition.requestMethods].sort()).toEqual(['delete', 'post', 'put']);
    expect(condition.resourceTypes).toEqual(['xmlhttprequest']);
    expect(condition.excludedInitiatorDomains).toEqual(['ntfy.sh']);
  });
});
