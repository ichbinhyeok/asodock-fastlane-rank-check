import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { report } from './action.mjs';

const fields=(title,subtitle,keywordField='notes')=>({title,subtitle,keywordField});
const baseline=fields('Example','Daily Planner');
const cases=[
  ['last word removed',baseline,fields('Example','Daily Organizer'),'lost'],
  ['words split across fields',baseline,fields('Daily Notes','Organizer','planner'),'words'],
  ['words reversed',baseline,fields('Example','Planner Daily'),'words'],
  ['phrase moved',baseline,fields('Daily Planner','Organizer'),'moved'],
  ['punctuation and case',baseline,fields('Example','DAILY — PLANNER'),'exact'],
  ['no prior phrase',fields('Example','Organizer'),fields('Example','Daily Organizer'),'no-exact-baseline']
];
for(const [name,before,after,coverage] of cases) {
  test(name+' / '+coverage,t=>{
    const folder=mkdtempSync(join(tmpdir(),'asodock-wording-'));
    t.after(()=>rmSync(folder,{recursive:true,force:true}));
    const put=(file,data)=>{const path=join(folder,file); writeFileSync(path,JSON.stringify(data)); return path;};
    const config=put('scope.json',{appUrl:'https://apps.apple.com/us/app/id123456789',country:'US',protectedKeywords:['daily planner']});
    const child=spawnSync(process.execPath,['--import','data:text/javascript,globalThis.fetch%3D()%3D%3Eprocess.exit(91)',
      'check.mjs',put('before.json',before),put('after.json',after),config,...(coverage==='lost'?[]:['--allow-public'])],
      {encoding:'utf8',timeout:8000});
    assert.equal(child.status,0,child.stderr);
    const review=JSON.parse(child.stdout);
    assert.deepEqual(review.wording,[{phrase:1,coverage,exactLoss:coverage==='lost'||coverage==='words'}]);
    assert.equal(review.checks.length,coverage==='lost'?1:0);
    assert.equal(review.result,coverage==='lost'?'coverage-review':'no-covered-term-lost');
    const summary=report(review,'https://github.com/example/repo/actions/runs/1');
    if (coverage==='words') assert.match(summary,/Exact phrase removed/);
    if (coverage==='moved') assert.match(summary,/exact phrase moved/);
    assert.doesNotMatch(summary,/Daily Organizer|Daily Notes|Planner Daily/);
  });
}
