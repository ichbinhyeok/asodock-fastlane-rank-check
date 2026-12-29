import assert from 'node:assert/strict';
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
