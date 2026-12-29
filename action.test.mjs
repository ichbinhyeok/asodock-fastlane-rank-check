import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canComment, publishComment, report } from './action.mjs';

test('reports the observed rank, depth, source and time', () => {
  const body = report({
    result: 'ranked-term-needs-review', appId: '1499198946', country: 'US',
    checks: [{ keyword: 'daily planner', missingTokens: ['planner'], rank: 1,
      dataStatus: 'observed', observedDepth: 10, source: 'Apple App Store', checkedAt: '2026-12-28T18:31:09.997Z' }]
  }, 'https://github.com/owner/repo/actions/runs/1');
  assert.match(body, /\| daily planner \| planner \| #1 of 10 results \| Apple App Store \| 2026-12-28T18:31:09.997Z \|/);
});

test('labels unavailable evidence without claiming a rank', () => {
  const body = report({
    result: 'ranking-evidence-needs-review', appId: '1499198946', country: 'US',
    checks: [{ keyword: 'daily planner', missingTokens: ['planner'], rank: null, dataStatus: 'missing' }]
  }, 'https://github.com/owner/repo/actions/runs/1');
  assert.match(body, /Unavailable \(missing\)/);
  assert.doesNotMatch(body, /#\d/);
});

test('creates one bot comment and updates it when coverage is restored', async () => {
  const marker = '<!-- asodock-fastlane-rank-review -->';
  const comments = [{ id: 9, user: { login: 'reviewer' }, body: marker + '\nmanual' }];
  const writes = [];
  const request = async (url, method = 'GET', data) => {
    if (method === 'GET') return comments;
    writes.push([method, url, data]);
    if (method === 'POST') {
      comments.push({ id: 10, user: { login: 'github-actions[bot]' }, body: data.body });
    } else {
      comments.find(comment => comment.id === 10).body = data.body;
    }
  };
  const body = marker + '\nrank evidence';
  await publishComment({ request, number: 7, body, hasFinding: false });
  await publishComment({ request, number: 7, body, hasFinding: true });
  await publishComment({ request, number: 7, body, hasFinding: true });
  const cleared = marker + '\nNo protected term lost coverage';
  await publishComment({ request, number: 7, body: cleared, hasFinding: false });
  assert.deepEqual(writes, [
    ['POST', '/issues/7/comments', { body }],
    ['PATCH', '/issues/comments/10', { body: cleared }]
  ]);
});

test('only attempts a comment for a same-repo PR with a token', () => {
  const event = { pull_request: { head: { repo: { full_name: 'owner/repo' } } } };
  assert.equal(canComment(event, 'owner/repo', 'token'), true);
  assert.equal(canComment(event, 'upstream/repo', 'token'), false);
  assert.equal(canComment(event, 'owner/repo', ''), false);
});

test('honors a short Retry-After and preserves the separately sourced fallback rank', t => {
  const temp = mkdtempSync(join(tmpdir(), 'asodock-test-'));
  const [before, after, config] = ['before.json', 'after.json', 'scope.json'].map(name => join(temp, name));
  const fixture = { title: 'Structured', subtitle: 'Daily Planner', keywordField: 'schedule,time block' };
  const scope = { appUrl: 'https://apps.apple.com/us/app/id1499198946', country: 'US', protectedKeywords: ['daily planner'] };
  writeFileSync(before, JSON.stringify(fixture));
  writeFileSync(after, JSON.stringify({ ...fixture, subtitle: 'Daily Organizer' }));
  writeFileSync(config, JSON.stringify(scope));
  t.after(() => {
    for (const path of [before, after, config]) unlinkSync(path);
    rmdirSync(temp);
  });
  const storefront = {
    id: '1499198946', store: 'ios', country: 'US', observations: [{
      keyword: 'daily planner', dataStatus: 'deferred', fallback: 'catalog',
      catalog: { dataStatus: 'observed', rank: 3, observedDepth: 200, source: 'Apple iTunes Search',
        checkedAt: '2026-12-28T18:31:09.997Z', basis: 'retained-catalog' }
    }]
  };
  function mockFetch(expected) {
    let calls = 0;
    globalThis.fetch = async (url, { body }) => {
      if (url !== 'https://asodock.com/api/v1/public/ranks' || JSON.parse(body).appleCatalogFallback !== true) {
        throw new Error('Expected an ASODock storefront request with the documented fallback enabled.');
      }
      if (++calls === 1) return new Response('{}', { status: 429, headers: { 'Retry-After': '1' } });
      if (calls !== 2) throw new Error('Expected one retry.');
      return Response.json(expected);
    };
  }
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + mockFetch + ')(' + JSON.stringify(storefront) + ')');
  const child = spawnSync(process.execPath, ['--import', preload, 'check.mjs', before, after, config],
    { encoding: 'utf8', timeout: 5000 });
  assert.equal(child.status, 1, child.stdout || child.stderr);
  const review = JSON.parse(child.stdout);
  assert.deepEqual(review.checks[0], {
    keyword: 'daily planner', missingTokens: ['planner'], rank: 3, dataStatus: 'observed',
    source: 'Apple iTunes Search', checkedAt: '2026-12-28T18:31:09.997Z',
    observedDepth: 200, basis: 'retained-catalog'
  });
  assert.match(report(review, 'https://github.com/owner/repo/actions/runs/1'), /#3 of 200 results \| Apple iTunes Search \(retained\)/);
});
