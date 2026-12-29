import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {relative,resolve,sep,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import core from './comparison.cjs';

const {compareFields,parseExpo,parsePlay,compareRelease,recordedReading,playListing,publicApp}=core;
const max=512*1024, plain=x=>x&&typeof x==='object'&&!Array.isArray(x);
const slot=/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const utf=b=>new TextDecoder('utf8',{fatal:true}).decode(b);
const requireValid=ok=>{if(!ok)throw Error('Invalid review files or scope.');};
function source(root,git){
  if(git){
    requireValid(/^[0-9a-f]{40}$/.test(root));
    execFileSync('git',['cat-file','-e',root+'^{commit}'],{stdio:'ignore'});
  }else root=fs.realpathSync(root);
  return name=>{
    requireValid(typeof name==='string'&&name.length<260&&name.split('/').every(p=>/^[\w-]+(?:\.[\w-]+)*$/.test(p)));
    if(git){
      const run=args=>execFileSync('git',args,{maxBuffer:max,stdio:['ignore','pipe','ignore']});
      const entry=utf(run(['ls-tree',root,'--',name]));
      if(!entry)return null;
      requireValid(/^100[67][45][45] blob /.test(entry));
      return utf(run(['show',root+':'+name]));
    }
    const path=resolve(root,name);
    if(!fs.existsSync(path))return null;
    const rel=relative(root,fs.realpathSync(path));
    requireValid(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel)&&fs.statSync(path).size<=max);
    return utf(fs.readFileSync(path));
  };
}
function extract(read,config,locale,side){
  const {format,path}=config;
  if(format==='expo'||format==='play-json'){
    requireValid(typeof path==='string'&&path.endsWith('.json'));
    const text=read(path);if(text===null)return null;
    const data=(format==='expo'?parseExpo:parsePlay)(text);
    requireValid(!data.error);
    return data.locales.get(locale)?.fields??null;
  }
  if(format==='android'||format==='fastlane'){
    const names=format==='android'?['title','short_description','full_description']:['name','subtitle','keywords'];
    return names.map(k=>read(path+'/'+locale+'/'+k+'.txt')?.trimEnd()??null);
  }
  if(format==='asc'){
    const version=config[side+'Version']||config.version;
    requireValid(/^\d+(\.\d+){0,3}$/.test(version));
    const info=JSON.parse(read(path+'/app-info/'+locale+'.json'));
    const row=JSON.parse(read(path+'/version/'+version+'/'+locale+'.json'));
    return [info?.name,info?.subtitle,row?.keywords].map(v=>typeof v==='string'?v:null);
  }
  requireValid(format==='fields'&&Object.keys(config.locales).length===1);
  const row=JSON.parse(read(path));
  if(row?.locale&&row.locale!==locale)return null;
  return [row?.title,row?.subtitle,row?.keywordField].map(v=>typeof v==='string'?v:null);
}
function comparisonLink(app,country,keyword,play){
  const url=new URL(play?'https://asodock.com/tools/google-play-keyword-rank-checker':'https://asodock.com/tools/app-store-keyword-rank-checker');
  url.search=new URLSearchParams({app,country,keyword,via:'release_check'});return url.href;
}
function renderRow(row){
  const {locale,country,keyword,state,removed,moves,prior,current,link,decision,releaseStatus,gain}=row;
  const safe=phrase=>phrase.replace(/[^\p{L}\p{N}\p{M} .-]/gu,c=>'&#'+c.codePointAt(0)+';');
  const show=x=>x?'#'+x.rank+'/'+x.observedDepth+' '+x.source+' '+(x.language||'language unknown')+' '+x.checkedAt:'—';
  const change=gain>0?'up '+gain:gain<0?'down '+(-gain):'held';
  return [row.format+' · '+locale+' / '+country,safe(keyword),(row.localeState||state)+(removed.length?' · '+removed.map(safe).join(', '):'')+
    (moves.length?' · '+moves.map(safe).join(', '):''),show(prior),current?show(current)+' · '+change:releaseStatus,decision+(link?' · [Recheck]('+link+')':'')].join(' | ');
}
export function run(args){
  const git=args[0]==='--git', [base,head,scope]=git?args.slice(1):args;
  const old=source(base,git),next=source(head,git);
  const plan=JSON.parse(git?old('aso/release-scope.json'):fs.readFileSync(scope,'utf8'));
  const reviews=plan?.reviews??[plan],rows=[],controls=[];
  requireValid(Array.isArray(reviews)&&reviews.length>0&&reviews.length<=10);
  let unresolved=false,ranked=false;
  for(const cfg of reviews){
  requireValid(plain(cfg)&&plain(cfg.locales)&&Object.keys(cfg.locales).length>0&&Object.keys(cfg.locales).length<=100);
  const play=cfg.format==='android'||cfg.format==='play-json';
  for(const [locale,spec] of Object.entries(cfg.locales)){
    requireValid(slot.test(locale)&&locale.length<=35&&plain(spec)&&/^[A-Z]{2}$/.test(spec.country)&&Array.isArray(spec.keywords)&&
      spec.keywords.every(q=>typeof q==='string'&&!/[\x00-\x1f\x7f]/.test(q)));
    const {country,keywords,before,after,releaseUTC}=spec;
    const app=(play?playListing:publicApp)(cfg.appUrl||'',country);
    const id=!app?'':play?new URL(app).searchParams.get('id'):app.split('/id').at(-1);
    const a=extract(old,cfg,locale,'before')||[null,null,null],b=extract(next,cfg,locale,'after')||[null,null,null];
    const localeState=!a.some(x=>x!==null)&&b.some(x=>x!==null)?'Added locale':!b.some(x=>x!==null)&&a.some(x=>x!==null)?'Removed locale':'';
    const result=compareFields(a,b,keywords,play);
    requireValid(result.length>0&&result.length===keywords.length&&result.every(r=>r.state!=='invalid'));
    for(const {keyword,state,removed,moves,was,now,detail} of result){
      const scope={store:play?'android':'ios',country,id,keyword};
      const lost=state==='lost',hold=['unknown','manual'].includes(state);
      let prior=lost||after?recordedReading(before,scope):null;
      if(releaseUTC&&!(Date.parse(prior?.checkedAt)<Date.parse(releaseUTC)))prior=null;
      const post=after?compareRelease(scope,before,releaseUTC,after):null;
      const current=post?.after||null;
      const decision=hold?'Review inputs':lost?prior?'Review ranked removal':'Need baseline':state==='moved'?'Words kept · review placement':'No removal warning';
      if(lost&&prior)ranked=true;
      if(hold||(lost&&!prior))unresolved=true;
      const link=lost&&app&&cfg.includeRecheckLinks===true?comparisonLink(app,country,keyword,play):null;
      const publicOK=Array.isArray(spec.shareApproved)&&spec.shareApproved.includes(keyword);
      const releaseStatus=post?.status||'Pending';
      rows.push({format:cfg.format,locale,localeState,...scope,state,removed,moves,was,now,detail,prior,current,releaseStatus,gain:post?.gain??null,link,decision,publicOK,indexing:'unconfirmed'});
      if(cfg.controls===true&&current&&prior){
        for(const [label,override] of [['same timestamp',{checkedAt:prior.checkedAt}],['shallower list',{observedDepth:current.observedDepth-1}]]){
          const changed={...after,observations:after.observations.map(r=>r.keyword===keyword?{...r,...override}:r)};
          const verdict=compareRelease(scope,before,releaseUTC,changed);
          controls.push(label+' → '+verdict.status);
        }
      }
    }
  }
  }
  const code=unresolved?2:ranked?1:0;
  const summary=['## ASODock release review','',...(plan.demonstration===true?['**Demo** · Fictional listing edits. Historical checks do not establish the effect of an edit.','']:[]),
    'Listing edits and observed searches are separate. No live rank requested. Indexing is unconfirmed.','',
    'Locale / market | Phrase | Edit | Earlier search | After release | Decision',
    '---|---|---|---|---|---',...rows.map(renderRow),'',
    ...(controls.length?['Synthetic controls · '+controls.join(' / '),'']:[]),
    'Removal warnings · '+rows.filter(r=>r.state==='lost').length+' · Review inputs · '+rows.filter(r=>['unknown','manual'].includes(r.state)).length,'',
    'Status '+code+' · 0 clear / 1 ranked removal / 2 needs evidence or input. No attribution to an edit.'].join('\n');
  return {code,summary,rows,controls};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    const args=process.argv.slice(2),result=run(args);
    if(args.includes('--handoff')){
      const safe=result.rows.filter(r=>r.publicOK).map(r=>({keyword:r.keyword,code:r.state.toUpperCase()}));
      process.stdout.write(JSON.stringify(safe)+'\n');
      process.exitCode=0;
    }else{
    process.stdout.write((args.includes('--json')?JSON.stringify(result,null,2):result.summary)+'\n');
    if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,result.summary+'\n');
    if(!args.includes('--advisory'))process.exitCode=result.code;
    }
  }catch{
    process.stderr.write('Review failed. Verify paths, revisions, exact locales, approved phrases and UTF-8 JSON. No rank conclusion.\n');
    process.exitCode=3;
  }
}
