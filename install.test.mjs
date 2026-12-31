import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inlineScope } from './action.mjs';

const inputs = { INPUT_APP_ID: '1499198946', INPUT_COUNTRY: 'US', INPUT_KEYWORDS: 'daily planner' };
test('inline scope is explicit, normalizes country and splits lines, not commas', () => {
  assert.equal(inlineScope({ INPUT_SCOPE_PATH: 'my/scope.json' }), null);
  assert.deepEqual(inlineScope({ ...inputs, INPUT_COUNTRY: 'fr', INPUT_KEYWORDS: ' budget, planner\r\n tracker ',
    INPUT_LOCALE: 'fr-FR', INPUT_METADATA_PATH: 'ios/fastlane/metadata' }), {
    country: 'FR', appUrl: 'https://apps.apple.com/fr/app/id1499198946',
    protectedKeywords: ['budget, planner', 'tracker'],
    fastlane: { locale: 'fr-FR', metadataPath: 'ios/fastlane/metadata' }
  });
  for (const env of [{ INPUT_COUNTRY: 'US' }, { ...inputs, INPUT_SCOPE_PATH: 'custom.json' },
    { ...inputs, INPUT_APP_ID: '1?x=2' }, { ...inputs, INPUT_COUNTRY: 'USA' }]) {
    assert.throws(() => inlineScope(env));
  }
});

function fixture(t,notesOnly=false) {
  const dir = mkdtempSync(join(tmpdir(), 'asodock-quickstart-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = () => {
    git('add', '.');
    git('-c','user.name=Test','-c','user.email=check@example.invalid','-c','commit.gpgsign=false','commit','-qm','test');
    return git('rev-parse', 'HEAD');
  };
  const put = (file, text) => writeFileSync(join(dir, file), text);
  mkdirSync(join(dir, 'fastlane/metadata/default'), { recursive: true });
  mkdirSync(join(dir, 'fastlane/metadata/en-US'));
  mkdirSync(join(dir, 'aso'));
  put('fastlane/metadata/default/name.txt', 'Sensitive listing title');
  put('fastlane/metadata/en-US/keywords.txt', 'budget,calendar');
  put('fastlane/metadata/en-US/subtitle.txt', 'Daily Planner');
  put('aso/rank-scope.json', JSON.stringify(inlineScope(inputs)));
  const base = commit();
  if (notesOnly) put('fastlane/metadata/en-US/release_notes.txt','A smaller update.');
  else put('fastlane/metadata/en-US/subtitle.txt', 'Daily Organizer');
  if (!notesOnly) put('aso/rank-scope.json', '{}');
  const head = commit();
  put('event.json', JSON.stringify({pull_request:{number:1,base:{sha:base},head:{repo:{full_name:'example/app'}}}}));
  const run = (event, env, allow = false) => {
    const summary = join(dir,'summary.md'), output = join(dir,'output.txt');
    put('summary.md',''); put('output.txt','');
    const options = { GITHUB_EVENT_NAME:event,GITHUB_EVENT_PATH:join(dir,'event.json'),
      GITHUB_WORKSPACE:dir,GITHUB_SHA:event === 'pull_request'?head:base,GITHUB_REPOSITORY:'example/app',
      GITHUB_SERVER_URL:'https://github.com',GITHUB_RUN_ID:'123',GITHUB_STEP_SUMMARY:summary,GITHUB_OUTPUT:output };
    const childEnv = { ...process.env };
    for (const k of Object.keys(childEnv)) if (/^(INPUT_|GITHUB_|GH_TOKEN|NODE_OPTIONS)/i.test(k)) delete childEnv[k];
    const hook = `
      import fs from 'node:fs';
      globalThis.fetch=async (url,opts)=>{
        fs.appendFileSync(process.env.GITHUB_WORKSPACE+'/requests',JSON.stringify([url,opts.body])+'\\n');
        if (!${allow}) throw Error('Unexpected network request');
        return Response.json({store:'ios',id:'1499198946',country:'US',observations:[{keyword:'daily planner',rank:4,
          observedDepth:10,source:'Test fixture',dataStatus:'observed',checkedAt:'2026-12-29T05:00:00Z'}]});
      };`;
    put('requests','');
    const child = spawnSync(process.execPath, ['action.mjs'], {encoding:'utf8',timeout:15000,
      env:{...childEnv,...options,INPUT_SHOW_PUBLIC_PHRASES:'true',...env,NODE_OPTIONS:'--import=data:text/javascript;base64,'+Buffer.from(hook).toString('base64')}});
    return {code:child.status,stderr:child.stderr,summary:readFileSync(summary,'utf8'),result:readFileSync(output,'utf8').trim(),
      calls:readFileSync(join(dir,'requests'),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))};
  };
  return {run,head};
}

test('manual installation check uses Git fallback files without any lookup or comment', t => {
  const {run}=fixture(t);
  for (const env of [inputs,{}, {...inputs, INPUT_KEYWORDS:'daily planner\nbudget calendar'}]) {
    const x=run('workflow_dispatch',{...env,INPUT_TOKEN:'unused',INPUT_INCLUDE_RECHECK_LINKS:'true'});
    assert.equal(x.code,0,x.stderr+x.summary);
    assert.equal(x.result,'result=setup-ready');
    assert.match(x.summary,/daily planner \| Covered/);
    assert.ok(x.summary.includes('fastlane/metadata/default/name.txt'));
    assert.ok(x.summary.includes('fastlane/metadata/en-US/subtitle.txt'));
    assert.ok(x.summary.includes('fastlane/metadata/en-US/keywords.txt'));
    assert.doesNotMatch(x.summary,/Sensitive|https:|#\d/);
    assert.deepEqual(x.calls,[]);
  }
});

test('no network or false green when setup is incomplete',t=>{
  const {run,head}=fixture(t);
  for(const [env,expect] of [[{...inputs,GITHUB_SHA:head},/Missing: planner/],
    [{...inputs,INPUT_METADATA_PATH:'wrong'},/metadata is incomplete/],
    [{INPUT_APP_ID:'1'},/Inline setup needs/],
    [{...inputs,INPUT_KEYWORDS:'a\nb\nc\nd\ne\nf'},/one to five/],
    [{INPUT_SCOPE_PATH:'missing.json'},/Commit missing/]]) {
    const x=run('workflow_dispatch',env);
    assert.equal(x.code,1,x.stderr);
    assert.equal(x.result,'result=setup-incomplete');
    assert.match(x.summary,expect);
    assert.deepEqual(x.calls,[]);
  }
});

test('inline and base-file PRs request only the lost term and report its observed position',t=>{
  const {run}=fixture(t);
  for(const env of [{},{...inputs,INPUT_KEYWORDS:'daily planner\nbudget\nnever covered'}]){
    const x=run('pull_request',{...env,INPUT_ALLOW_PUBLIC:'true'},true);
    assert.equal(x.code,0,x.stderr+x.summary);
    assert.equal(x.result,'result=ranked-term-needs-review');
    assert.match(x.summary,/daily planner \| planner \| #4 of 10 results/);
    assert.doesNotMatch(x.summary,/Sensitive|Organizer|Recheck|never covered/);
    assert.equal(x.calls.length,1);
    assert.equal(x.calls[0][0],'https://asodock.com/api/v1/public/ranks');
    assert.deepEqual(JSON.parse(x.calls[0][1]),{appUrl:'https://apps.apple.com/us/app/id1499198946',country:'US',
      keywords:['daily planner'],appleCatalogFallback:true});
  }
});

test('default PR reports a recheck without any external transfer', t=>{
  const {run}=fixture(t);
  for (const env of [{},inputs,{...inputs,INPUT_ALLOW_PUBLIC:'yes'}]){
    const x=run('pull_request',env);
    assert.equal(x.code,0,x.stderr);
    assert.equal(x.result,'result=coverage-review');
    assert.deepEqual(x.calls,[]);
    assert.match(x.summary,/daily planner · missing planner/);
    assert.doesNotMatch(x.summary,/Sensitive|Organizer|#\d|keyword=/);
  }
});

test('intact inline coverage sends nothing and the ranked-removal gate remains opt-in', t=>{
  const {run}=fixture(t);
  const covered=run('pull_request',{...inputs,INPUT_KEYWORDS:'budget'});
  assert.equal(covered.result,'result=no-covered-term-lost');
  assert.deepEqual(covered.calls,[]);
  const blocked=run('pull_request',{...inputs,INPUT_ALLOW_PUBLIC:'true',INPUT_FAIL_ON_RANKED_REMOVAL:'true',INPUT_INCLUDE_RECHECK_LINKS:'true'},true);
  assert.equal(blocked.code,1);
  assert.match(blocked.summary,/Recheck/);
  assert.match(blocked.stderr,/removed protected term/);
});

test('skip a notes-only commit even if the requested metadata folder is incomplete',t=>{
  const {run}=fixture(t,true);
  const review=run('pull_request',{...inputs,INPUT_METADATA_PATH:'missing',INPUT_ALLOW_PUBLIC:'true'});
  assert.equal(review.result,'result=no-covered-term-lost');
  assert.match(review.summary,/Release notes only/);
  assert.deepEqual(review.calls,[]);
});
test('default summary omits phrases and draft words for setup, offline and live checks',t=>{
  const {run}=fixture(t);
  for(const [event,live] of [['workflow_dispatch',false],['pull_request',false],['pull_request',true]]){
    const review=run(event,{INPUT_ALLOW_PUBLIC:String(live),INPUT_SHOW_PUBLIC_PHRASES:''},live);
    assert.equal(review.code,0);
    assert.match(review.summary,/Phrase 1/);
    assert.doesNotMatch(review.summary,/daily|planner|organizer/i);
    assert.equal(review.calls.length,Number(live));
  }
});

test('next release output requires a selected public result and keeps private details out', t => {
  const {run}=fixture(t);
  const env={...inputs,INPUT_NEXT_RELEASE_PHRASES:'Daily Planner',INPUT_SHOW_PUBLIC_PHRASES:'false'};
  assert.equal(run('pull_request',env).result,'result=coverage-review');
  env.INPUT_ALLOW_PUBLIC='true';
  const x=run('pull_request',env,true);
  assert.equal(x.code,0);
  assert.match(x.result,/next_release_markdown<<(\S+)\n### Next release · iOS · US · 1499198946\n\n- \[ \] Recheck “daily planner” · #4\/10 · Test fixture.*2026-12-29T05:00:00.000Z[\s\S]*\n\1$/);
  assert.doesNotMatch(x.result,/Organizer|Sensitive|https:|missing/i);
  assert.doesNotMatch(x.summary,/daily planner/);
  assert.equal(run('pull_request',{...env,INPUT_NEXT_RELEASE_PHRASES:'never approved'},true).result,'result=ranked-term-needs-review');
  assert.match(run('pull_request',{...env,INPUT_INCLUDE_RECHECK_LINKS:'true'},true).result,/keyword=daily\+planner/);
});
