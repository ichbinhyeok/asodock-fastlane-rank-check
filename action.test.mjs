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

function runChecker(t, mockFetch, response, scopeOptions = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'asodock-test-'));
  const [before, after, config] = ['before.json', 'after.json', 'scope.json'].map(name => join(temp, name));
  const fixture = { title: 'Structured', subtitle: 'Daily Planner', keywordField: 'schedule,time block' };
  const scope = {
    appUrl: 'https://apps.apple.com/us/app/id1499198946', country: 'US', protectedKeywords: ['daily planner'], ...scopeOptions
  };
  writeFileSync(before, JSON.stringify(fixture));
  writeFileSync(after, JSON.stringify({ ...fixture, subtitle: 'Daily Organizer' }));
  writeFileSync(config, JSON.stringify(scope));
  t.after(() => {
    for (const path of [before, after, config]) unlinkSync(path);
    rmdirSync(temp);
  });
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + mockFetch + ')(' + JSON.stringify(response) + ')');
  return spawnSync(process.execPath, ['--import', preload, 'check.mjs', before, after, config, '--allow-public'],
    { encoding: 'utf8', timeout: 5000 });
}

test('honors a short Retry-After and preserves the separately sourced fallback rank', t => {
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
  const child = runChecker(t, mockFetch, storefront);
  assert.equal(child.status, 1, child.stdout || child.stderr);
  const review = JSON.parse(child.stdout);
  assert.deepEqual(review.checks[0], {
    keyword: 'daily planner', missingTokens: ['planner'], rank: 3, dataStatus: 'observed',
    source: 'Apple iTunes Search', checkedAt: '2026-12-28T18:31:09.997Z',
    observedDepth: 200, basis: 'retained-catalog'
  });
  assert.match(report(review, 'https://github.com/owner/repo/actions/runs/1'), /#3 of 200 results \| Apple iTunes Search \(retained\)/);
});

test('uses direct Apple evidence with opt-in only on an ASODock service limit', t => {
  function mockFetch(retryScope) {
    globalThis.fetch = async url => {
      const target = new URL(url);
      if (target.hostname === 'asodock.com') return Response.json({ retryScope }, { status: 429 });
      if (target.hostname !== 'itunes.apple.com' || target.pathname !== '/search' ||
        target.searchParams.get('term') !== 'daily planner' || target.searchParams.get('country') !== 'US') {
        throw new Error('Unexpected rank lookup.');
      }
      return Response.json({ results: [{ trackId: 77 }, { trackId: 1499198946 }] });
    };
  }
  const child = runChecker(t, mockFetch, 'service', { appleCatalogOnServiceLimit: true });
  assert.equal(child.status, 1, child.stdout || child.stderr);
  const [match] = JSON.parse(child.stdout).checks;
  assert.equal(match.source, 'iTunes Search (direct)');
  assert.equal(match.rank, 2);
  assert.equal(match.observedDepth, 2);
  const storeLimit = runChecker(t, mockFetch, 'store', { appleCatalogOnServiceLimit: true });
  assert.equal(storeLimit.status, 2, storeLimit.stdout || storeLimit.stderr);
  assert.equal(JSON.parse(storeLimit.stdout).checks[0].rank, null);
  const noOptIn = runChecker(t, mockFetch, 'service');
  assert.equal(noOptIn.status, 2, noOptIn.stdout || noOptIn.stderr);
  assert.equal(JSON.parse(noOptIn.stdout).checks[0].rank, null);
});

const sample = {result:'ranked-term-needs-review', appId:'1499198946', country:'GB',
  checks:[{keyword:'plan & work (day) + 일상', missingTokens:['plan'], rank:2,
    source:'Apple App Store web', checkedAt:'2026-12-29T00:00:00Z', observedDepth:10}]};
const run = 'https://github.com/example/project/actions/runs/1';
const targets = body => [...body.matchAll(/\]\((https:\/\/asodock\.com\/tools\/[^)]+)\)/g)].map(m => new URL(m[1]));
test('existing workflows do not put terms in URLs', () => {
  assert.equal(targets(report(sample,run)).length,0);
});
test('opt-in links keep a single phrase and a normalized public listing per row', () => {
  const second = { keyword:'night](@#|*', missingTokens:['night'], rank:null, dataStatus:'outside-depth' };
  const text = report({...sample, checks:[sample.checks[0],second]},run,{includeLinks:true});
  const urls=targets(text);
  assert.equal(urls.length,2);
  assert.ok(!text.includes('night](@'));
  for (const [i,u] of urls.entries()){
    assert.equal(u.origin+u.pathname,'https://asodock.com/tools/app-store-keyword-rank-checker');
    assert.equal(u.searchParams.get('app'),'https://apps.apple.com/gb/app/id1499198946');
    assert.equal(u.searchParams.get('country'),'GB');
    assert.deepEqual(u.searchParams.getAll('keyword'),[i ? second.keyword : sample.checks[0].keyword]);
    assert.deepEqual([...u.searchParams.keys()],['app','country','keyword','utm_source','utm_medium','utm_campaign']);
    assert.equal(u.searchParams.get('utm_source'),'github');
    assert.equal(u.searchParams.get('utm_medium'),'action');
    assert.equal(u.searchParams.get('utm_campaign'),'rank_review');
  }
});
test('no links for no loss, invalid app, missing scope, or malformed keyword',()=>{
  for(const change of [{result:'no-covered-term-lost'},{appId:'1/2'}, {country:'USA'}, {checks:[]},
    {checks:[{keyword:'a\nb',missingTokens:[],rank:null}]}]){
    assert.equal(targets(report({...sample,...change},run,{includeLinks:true})).length,0);
  }
});
test('an unavailable check can be retried without inventing a rank',()=>{
  const msg=report({...sample,result:'ranking-evidence-needs-review',checks:[
    {keyword:'daily planner',rank:null,dataStatus:'lookup-unavailable',missingTokens:['planner']}]},run,{includeLinks:true});
  assert.equal(targets(msg).length,1);
  assert.doesNotMatch(msg,/#\d/);
});

test('only the bundled Structured scope is marked as the example', () => {
  const review = { ...sample, country: 'US', checks: [
    { ...sample.checks[0], keyword: 'daily planner' }, sample.checks[0]
  ] };
  const links = input => targets(report(input, run, { includeLinks: true }));
  assert.deepEqual(links(review).map(url => url.searchParams.get('sample')), ['1', null]);
  for (const scope of [{ appId: '123456789' }, { country: 'CA' }]) {
    assert.ok(links({ ...review, ...scope }).every(url => !url.searchParams.has('sample')));
  }
});
