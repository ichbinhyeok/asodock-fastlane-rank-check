'use strict';
const words = s=>s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) || [];
const fieldNames=['title','subtitle','keyword field'];
const distinct = a=>[...new Set(a)];
const labels={lost:'Review removal',kept:'Words kept',moved:'Moved',order:'Order changed',added:'New coverage',absent:'Missing before',unknown:'Incomplete fields',manual:'Manual review',invalid:'Invalid'};
const manualScript=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/u;
function compareFields(before,after,phrases,play=false) {
  const fieldNames=play?['title','short description','full description']:['title','subtitle','keyword field'];
  // Keep field boundaries. A comma joins separate keywords, never a literal phrase.
  const normalized=distinct(phrases.map(s=>s.trim().toLowerCase()).filter(Boolean));
  if(!normalized.length||normalized.length>5||normalized.some(s=>s.length>80))return [];
  const groups=values=>values.map((value,i)=>(!play&&i===2?(value??'').split(','):[value??'']).map(words));
  const old=groups(before), next=groups(after);
  const has=(set,word)=>set.flat().includes(word);
  const missingInputs=[before,after].flatMap((side,n)=>side.flatMap((field,i)=>field==null?[(n?'proposed ':'current ')+fieldNames[i]]:[]));
  return normalized.map(keyword=>{
    const sequence=words(keyword),terms=distinct(sequence);
    const exact=fields=>fields.some(parts=>parts.some(tokens=>tokens.some((_,i)=>sequence.every((word,j)=>tokens[i+j]===word))));
    const missing=terms.filter(word=>!next.some(field=>has(field,word)));
    const prior=terms.filter(word=>!old.some(field=>has(field,word)));
    const removed=missing.filter(word=>!prior.includes(word));
    const moves=terms.flatMap(word=>{
      const where=fields=>fieldNames.filter((_,i)=>has(fields[i],word));
      const src=where(old),dst=where(next);
      return dst.length&&src.length&&src.every(s=>!dst.includes(s))?[word+' · '+src.join(', ')+' → '+dst.join(', ')]:[];
    });
    const was=exact(old), now=exact(next);
    const sameField=next.some(parts=>parts.some(tokens=>terms.every(word=>tokens.includes(word))));
    let state;
    if(!terms.length)state='invalid';
    else if(manualScript.test(keyword))state='manual';
    else if(missingInputs.length)state='unknown';
    else if(prior.length)state=missing.length?'absent':'added';
    else if(removed.length)state='lost';
    else if(moves.length)state='moved';
    else if(was&&!now&&sameField)state='order';
    else state='kept';
    const note={
      lost:'The proposed fields no longer contain “'+removed.join('”, “')+'”. Check the earlier search before accepting this edit.',
      moved:'Every word remains. '+moves.join('. ')+'. Check placement separately. A move can change visibility.',
      order:'Every word remains in one field, in a different order. Read the new phrase aloud.',
      kept:'Every word remains. Verify that the wording still fits the listing.',
      absent:'The original missed “'+prior.join('”, “')+'”. The proposal lacks “'+missing.join('”, “')+'”.'+(removed.length?' It also removes “'+removed.join('”, “')+'”.':'')+' Review the gaps separately.',
      added:'All words are now present. Previously missing: '+prior.join(', ')+'. Check the published wording after release.',
      unknown:'Supply '+missingInputs.join(', ')+' before deciding whether a word disappeared.',
      manual:'Word boundaries need a human review. Compare both versions in the original script.',
      invalid:'Enter a phrase containing letters or numbers.'
    }[state];
    const match=(found,fields)=>found?'yes':fields.includes(null)?'unknown':'no';
    const detail=state==='manual'||state==='invalid'?note:note+' Exact phrase · '+match(was,before)+' → '+match(now,after)+'.'+
      (state!=='moved'&&moves.length?' Moved: '+moves.join('. ')+'.':'')+
      (missingInputs.length&&state!=='unknown'?' Unspecified fields · '+missingInputs.join(', ')+'.':'');
    const positions=fields=>fields.flatMap((parts,i)=>parts.some(tokens=>tokens.some((_,j)=>sequence.every((w,k)=>tokens[j+k]===w)))?[fieldNames[i]]:[]);
    const locations=play&&state!=='manual'?' Phrase location · '+(positions(old).join(', ')||(before.includes(null)?'unknown':'not found'))+' → '+(positions(next).join(', ')||(after.includes(null)?'unknown':'not found'))+'.':'';
    return {keyword,state,missing,removed,moves,was,now,detail:detail+locations};
  });
}

const maxBytes=512*1024;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const localePattern=/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
function parseExpo(raw){
  if(!raw.trim())return {error:'Add a static JSON file or paste its contents.'};
  if(raw.length>maxBytes || new TextEncoder().encode(raw).length>maxBytes)return {error:'File exceeds 512 KiB.'};
  let config;
  try{config=JSON.parse(raw.replace(/^\uFEFF/,''));}
  catch{return {error:'Invalid static JSON. JavaScript and TypeScript are never executed.'};}
  if(!object(config)||config.configVersion!==0)return {error:'Use the numeric configVersion 0.'};
  const info=config.apple?.info;
  if(!object(info))return {error:'Expected an apple.info object. Only Apple listings are supported.'};
  const locales=new Map();
  if(Object.keys(info).length>100)return {error:'Review up to 100 locales per file.'};
  for(const [locale,row] of Object.entries(info)){
    if(!localePattern.test(locale)||locale.length>35)return {error:'Check the spelling of the Apple locale keys.'};
    const get=k=>Object.hasOwn(row,k)?row[k]:undefined;
    if(!object(row)){locales.set(locale,{error:'Expected an object for this locale.'});continue;}
    const values=[get('title'),get('subtitle'),get('keywords')];
    const invalid=values.findIndex((v,i)=>v!==undefined && (i===2? !Array.isArray(v)||v.some(k=>typeof k!=='string') : typeof v!=='string'));
    if(invalid>=0){locales.set(locale,{error:invalid===2?'keywords must be an array of strings.':fieldNames[invalid]+' must be a string.'});continue;}
    const fields=values.map((value,i)=>value===undefined?null:i===2?value.join(','):value);
    locales.set(locale,{fields});
  }
  const other=Object.keys(config).some(k=>!['configVersion','apple','version'].includes(k));
  return {locales,notice:locales.size+' Apple locales.'+(other?' Other sections were skipped.':'')};
}
function expoComparisons(before,after,phrases,play=false){
  if(before.error||after.error)return [];
  return distinct([...before.locales.keys(),...after.locales.keys()]).map(locale=>{
    const a=before.locales.get(locale),b=after.locales.get(locale);
    const status=!a?'Added locale':!b?'Removed locale':'';
    const errors=[status,a?.error&&'Current '+a.error,b?.error&&'Proposed '+b.error].filter(Boolean);
    if(errors.length)return {locale,error:errors.join('. ')};
    const items=compareFields(a.fields,b.fields,typeof phrases==='function'?phrases(locale):phrases,play);
    const changes=(play?playFields:fieldNames).flatMap((label,i)=>a.fields[i]==null||b.fields[i]==null?[label+' omitted']:
      a.fields[i]===b.fields[i]?[]:[label+(b.fields[i]===''?' cleared':' changed')]);
    return {locale,before:a.fields,after:b.fields,items,change:changes.join(', ')||'Same text'};
  });
}
const playFields=['title','short_description','full_description'];
function parsePlay(text){
  if(text.length>maxBytes || new TextEncoder().encode(text).length>maxBytes)return {error:'File exceeds 512 KiB.'};
  let input;
  try{input=JSON.parse(text);}catch{return {error:'Choose an Android folder or paste a static JSON export.'};}
  if(input?.store!=='android'||!object(input.listings))return {error:'Use a Play export with store android and a listings object.'};
  const locales=new Map(),keys=Object.keys(input.listings);
  if(keys.length>100)return {error:'Review up to 100 locales per file.'};
  for(const locale of keys){
    if(!localePattern.test(locale)||locale.length>35)return {error:'Invalid locale. Keep the original locale folder names.'};
    const row=input.listings[locale];
    if(!object(row)||playFields.some(k=>Object.hasOwn(row,k)&&typeof row[k]!=='string')){
      locales.set(locale,{error:'Use strings for title, short_description and full_description.'});continue;
    }
    locales.set(locale,{fields:playFields.map(k=>row[k]??null)});
  }
  return {locales,notice:keys.length+' Play locales. Only title and descriptions reviewed.'};
}
function playListing(value,country){
  if(!/^[A-Z]{2}$/.test(country))return '';
  let id=value.trim();
  if(id.startsWith('https:')){
    try{
      const u=new URL(id);
      if(u.hostname!=='play.google.com'||u.pathname!=='/store/apps/details'||u.username||u.password||u.port||u.searchParams.getAll('id').length!==1)return '';
      id=u.searchParams.get('id');
    }catch{return '';}
  }
  return /^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(id)?'https://play.google.com/store/apps/details?id='+id+'&gl='+country:'';
}
function recordedReading(saved,scope){
  if(!saved||!scope.id||!['store','country','id'].every(k=>saved[k]===scope[k])||!Array.isArray(saved.observations))return null;
  const matching=saved.observations.filter(row=>row?.keyword===scope.keyword);
  if(matching.length!==1)return null;
  const r=matching[0],{rank,observedDepth,source,checkedAt}=r;
  const language=r.language||r.locale||saved.language;
  if(r.pageLanguage?.state==='different'||(r.appId&&r.appId!==scope.id))return null;
  if(['store','country','id'].some(k=>k in r&&r[k]!==scope[k])||
    !Number.isSafeInteger(rank)||!Number.isSafeInteger(observedDepth)||rank<1||observedDepth<rank||r.dataStatus!=='observed'||
    typeof source!=='string'||!(scope.store==='android'?/^(?:Google Play web(?: · [\w-]+)?|Play Store on device)$/.test(source):
      ['Apple App Store web','Apple iTunes Search','iTunes Search','iPhone App Store search','Apple App Store native search'].includes(source))||
    typeof checkedAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(checkedAt)||!(Date.parse(checkedAt)<=Date.now())||
    new Date(checkedAt).toISOString().slice(0,19)!==checkedAt.slice(0,19))return null;
  return {rank,observedDepth,source,checkedAt,language:typeof language==='string'&&localePattern.test(language)?language:''};
}
function compareRelease(scope,prior,release,latest,previous){
  const before=recordedReading(prior,scope);
  if(!before)return {status:'No matched baseline'};
  const at=Date.parse(release);
  if(typeof release!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z$/.test(release)||
    !Number.isFinite(at)||new Date(at).toISOString().slice(0,16)!==release.slice(0,16)||at>Date.now()||Date.parse(before.checkedAt)>=at)return {status:'Verify the release UTC time'};
  const after=recordedReading(latest,scope);
  if(!after)return {status:'No matching new rank'};
  if(!after.language||before.language!==after.language||before.source!==after.source||before.observedDepth!==after.observedDepth)
    return {status:'Different source, language or depth'};
  if(Date.parse(after.checkedAt)<=Date.parse(previous?.checkedAt||before.checkedAt))return {status:'Duplicate or older observation'};
  if(Date.parse(after.checkedAt)<=at)return {status:'Observation must follow release'};
  return {status:'accepted',after,gain:before.rank-after.rank};
}
function evidenceFor(saved,app,country,keyword,live){
  const play=app?.startsWith('https://play.google.com/');
  const id=!app?'':play?new URL(app).searchParams.get('id'):app.split('/id').at(-1);
  const base=recordedReading(saved,{id,country,keyword,store:play?'android':'ios'});
  if(!base||live&&!(Date.parse(base.checkedAt)<Date.parse(live+'Z')))return '';
  return 'Ranked #'+base.rank+' of '+base.observedDepth+' · '+(play?'Android ':'iOS ')+id+' · '+country+' · '+(base.language?base.language+' · ':'')+base.source+' · '+base.checkedAt;
}
function publicApp(raw,country){
  if(!/^[A-Z]{2}$/.test(country))return '';
  const s=raw.trim();
  let id=s.match(/^(?:id)?(\d{5,15})$/)?.[1];
  if(!id){
    try{
      const u=new URL(s);
      if(u.origin!=='https://apps.apple.com'||u.username||u.password)return '';
      id=u.pathname.match(/^(?:\/[a-z]{2})?\/app\/(?:[^/]+\/)?id(\d{5,15})\/?$/i)?.[1];
    }catch{return '';}
  }
  return id?'https://apps.apple.com/'+country.toLowerCase()+'/app/id'+id:'';
}
function recheck(app,country,keyword,sample){
  const u=new URL(app.startsWith('https://play.google.com/')?'/tools/google-play-keyword-rank-checker':'/tools/app-store-keyword-rank-checker',location.origin);
  u.search=new URLSearchParams({app,country,keyword,via:'release_check',...(sample?{sample:'1'}:{})});
  return u.href;
}
// The downloadable Node checker uses these same pure functions in a .cjs copy.
if(typeof module!=='undefined')module.exports={compareFields,parseExpo,parsePlay,expoComparisons,recordedReading,compareRelease,playListing,publicApp};
if(typeof document!=='undefined'){
const el=id=>document.getElementById(id);
const fields=['app','country','locale','title','nexttitle','sub','nextsub','keys','nextkeys','phrases'];
const sample=['1499198946','US','en-US','Structured','Structured','Daily Planner','Daily Organizer','schedule,time block','schedule,time block','daily planner\nschedule'];
const sides=['before','after'];
const changed={before:0,after:0,prior:0,afterEvidence:0};
let android=false,translated=false,expo=false,reviewed=false,prior=null,example=true,scopeMode='';
const parsed={}, fileErrors={};
function child(parent,tag,txt,cn){
  const node=document.createElement(tag);node.textContent=txt;
  if(cn)node.className=cn;parent.append(node);return node;
}

const followups=new Map();
function clearAfter(){
  changed.afterEvidence++;
  followups.clear();el('postStatus').textContent='';el('afterEvidence').value='';
}
function localScope(app,country,keyword){
  return {country,store:android?'android':'ios',id:!app?'':android?new URL(app).searchParams.get('id'):app.split('/id').at(-1),keyword};
}
function addAfter(record){
  const p=inspect(),notes=[];
  if(!p.validTerms||!el('firstLive').value)notes.push('Choose listing, phrases and release time first.');
  else for(const {keyword} of p.items){
    const list=followups.get(keyword)||[];
    const next=compareRelease(localScope(p.app,p.country,keyword),prior,el('firstLive').value+'Z',record,list.at(-1)?.after);
    if(next.status==='accepted'){
      const {gain,after}=next;
      const label='#'+after.rank+' of '+after.observedDepth+' · '+(gain>0?'up '+gain:gain<0?'down '+(-gain):'unchanged')+
        ' from baseline · '+after.language+' · '+after.source+' · '+after.checkedAt;
      followups.set(keyword,[...list,{after,label}]);
    }
    notes.push(keyword+' · '+next.status);
  }
  el('postStatus').textContent=notes.join(' / ');
  render();
}
function archived(){
  setMode(false,true,'release');
  const {prior:base,after,release,version}=JSON.parse(el('seed-release').value);
  const arr=[base.id,base.country,'en-US','Evernote','Evernote','Note Taking App','Capture Notes','journal,ideas','journal,ideas',base.observations[0].keyword];
  fields.forEach((id,i)=>el(id).value=arr[i]);
  prior=base;el('scenario').value='own';el('releaseVersion').value=version;
  el('archiveNote').hidden=false;
  el('firstLive').value=release.slice(0,-1);el('firstLive').oninput();
  addAfter(after);emit('sample_review',true);
}
async function loadFolder(side){
  const version=++changed[side],files=[...el('dir-'+side).files];
  if(!files.length)return;
  reset();example=false;translated=false;dropPrior();el('file-'+side).value='';
  el('text-'+side).value='';fileErrors[side]='Reading folder…';parseSide(side);render();
  const listings=Object.create(null);
  let bytes=0,problem='';
  try{
    for(const file of files.sort((a,b)=>a.webkitRelativePath.localeCompare(b.webkitRelativePath,'en'))){
      const parts=file.webkitRelativePath.split('/');
      if(parts.length!==3)continue;
      const [,locale,name]=parts;
      if(!localePattern.test(locale)||!playFields.some(k=>name===k+'.txt'))continue;
      bytes+=file.size;
      if(bytes>maxBytes)throw Error('Selected listing text exceeds 512 KiB.');
      const row=listings[locale]??=Object.create(null),field=name.slice(0,-4);
      if(Object.hasOwn(row,field))throw Error('Duplicate listing file. Choose one root directory.');
      const data=await file.arrayBuffer();
      if(version!==changed[side])return;
      row[field]=new TextDecoder('utf-8',{fatal:true}).decode(data).trimEnd();
    }
    if(!Object.keys(listings).length)throw Error('Choose the android directory directly above the locale folders.');
  }catch(e){problem=e instanceof TypeError?'Use UTF-8 listing files.':e.message;}
  if(version!==changed[side])return;
  fileErrors[side]=problem;
  el('text-'+side).value=problem?'':JSON.stringify({store:'android',listings},null,2);
  parseSide(side);render();reviewedNow();
}
const translations={'en-US':'daily planner','es-MX':'agenda diaria','fr-FR':'agenda quotidien'};

function reset(){
  clearAfter();el('archiveNote').hidden=true;el('releaseVersion').value='';
  el('consent').checked=false;el('firstLive').value='';el('firstLive').setCustomValidity('');
  el('includeDraft').checked=false;
  el('liveHint').textContent='Wait until the update is visible. No checks scheduled.';
}
function dropPrior(){
  clearAfter();changed.prior++;prior=null;el('prior').value='';el('priorStatus').textContent='';
}
function sampleConfig(side){return el((android?'play-':'seed-')+side).value.trim();}
function sampleMatches(side){
  if(!android)return el('text-'+side).value.trim()===sampleConfig(side);
  const expected=parsePlay(sampleConfig(side)).locales;
  const actual=parsed[side]?.locales;
  return actual?.size===expected?.size&&!!expected&&[...expected].every(([key,row])=>
    row.fields.every((text,i)=>actual.get(key)?.fields?.[i]===text));
}
function parseSide(side){
  parsed[side]=fileErrors[side]?{error:fileErrors[side]}:(android?parsePlay:parseExpo)(el('text-'+side).value);
  el('state-'+side).textContent=parsed[side].error||parsed[side].notice;
}
function setMode(useExpo,demo,scenario='lost',play=android&&useExpo){
  android=play;translated=demo&&android;
  el('part-3').hidden=android;
  el('listingLabel').textContent=android?'Google Play URL or package ID':'Public App Store URL or numeric ID';
  el('app').placeholder=android?'com.example.app':'https://apps.apple.com/…';
  el('expoHelp').hidden=android;el('playHelp').hidden=!android;
  el('android').setAttribute?.('aria-pressed',String(android));
  for(const side of sides){
    el('folder-'+side).hidden=!android;
    el('dir-'+side).value='';
    el('label-'+side).textContent=(side==='before'?'Current':'Proposed')+(android?' JSON export':' store.config.json');
  }
  example=demo;expo=useExpo;reviewed=false;scopeMode='';
  el('locale').readOnly=expo;
  el('fieldInputs').hidden=expo;el('expoInputs').hidden=!expo;
  el('fieldsMode').setAttribute?.('aria-pressed',String(!expo));
  el('expo').setAttribute?.('aria-pressed',String(expo&&!android));
  el('try').textContent=expo?'Use my files':'Use my app';
  el('restart').textContent=expo?'Compare my own files':'Compare my own draft';
  const data=demo?[...sample]:fields.map(id=>id==='country'?'US':id==='locale'?'en-US':'');
  if(demo&&scenario==='moved')data[8]+=',planner';
  if(demo&&scenario==='absent')data[5]='Daily Schedule';
  if(demo&&scenario==='order')data[6]='Planner Daily';
  if(expo){data[0]='';data[1]='';data[9]=demo?'daily planner':'';}
  fields.forEach((id,i)=>el(id).value=data[i]);
  el('emptyFields').checked=demo;
  el('scenario').value=demo?scenario:'own';
  el('expoLocale').value='';
  for(const side of sides){
    changed[side]++;fileErrors[side]='';
    el('file-'+side).value='';
    el('text-'+side).value=expo&&demo?sampleConfig(side):'';
    if(expo)parseSide(side);
  }
  reset();dropPrior();render();
}
function inspect(){
  const [input,region,manualLocale,a,b,c,d,e,f,g]=fields.map(id=>el(id).value.trim());
  const country=region.toUpperCase(), app=(android?playListing:publicApp)(input,country);
  const phrases=g.split(/\r?\n/);
  const group=expo?expoComparisons(parsed.before,parsed.after,translated?locale=>[translations[locale]||'']:phrases,android):[];
  const selected=group.find(row=>row.locale===el('expoLocale').value)??group[0];
  const take=x=>(x||el('emptyFields').checked)?x:null;
  const before=expo?selected?.before:[a,c,e].map(take);
  const after=expo?selected?.after:[b,d,f].map(take);
  const locale=expo?selected?.locale||'':manualLocale;
  const items=expo?selected?.items||[]:compareFields(before,after,phrases);
  const validTerms=items.length>0&&items.length<=5&&items.every(row=>row.keyword.length<=80&&row.state!=='invalid'&&!/[\u0000-\u001f\u007f]/.test(row.keyword));
  const validText=!!(before?.some(x=>x!=null)&&after?.some(x=>x!=null)&&[...before,...after].some(Boolean));
  const sampleID=!!app?.endsWith('/id1499198946');
  const demo=example||sampleID||!!app?.endsWith('/id281796108')&&c==='Note Taking App'||(expo?sides.every(sampleMatches):a==='Structured'&&b==='Structured'&&c==='Daily Planner');
  const data={country,app,locale,items,demo,sampleID,validTerms,validText,before,after,group,selected};
  for(const row of items){
    row.evidence=evidenceFor(prior,app,country,row.keyword,el('firstLive').value);
    row.history=(followups.get(row.keyword)||[]).map(entry=>entry.label);
    if(!row.evidence&&!prior&&!expo&&sampleID&&country==='US'&&row.keyword==='daily planner'&&(!el('firstLive').value||Date.parse(el('firstLive').value+'Z')>Date.parse('2026-12-29T03:25:16.724Z'))){
      row.evidence='Ranked #1 of 10 · iOS 1499198946 · US · Apple App Store web · 2026-12-29T03:25:16.724Z · cached';
    }
  }
  return data;
}
function emit(event,demo){
  document.dispatchEvent(new CustomEvent('asodock:distribution',{detail:{event,demo,method:android?'android':expo?'expo':'fields'}}));
}
function reviewedNow(){
  const p=inspect();
  if(!reviewed&&p.validTerms&&p.validText&&!p.demo&&p.before.some((value,i)=>value!==p.after[i])){
    reviewed=true;emit('draft_review',false);
  }
}
function showLocales({group,selected}){
  const summary=el('localeSummary'),select=el('expoLocale');
  summary.hidden=!expo;summary.replaceChildren();
  if(!expo)return;
  select.disabled=!group.length;
  const stamp=JSON.stringify(group.map(row=>row.locale));
  if(stamp!==scopeMode){
    scopeMode=stamp;select.replaceChildren();
    for(const row of group)child(select,'option',row.locale).value=row.locale;
  }
  select.value=selected?.locale||'';
  el('locale').value=select.value;
  el('expoStatus').textContent=selected?.error||selected?.change||'Choose two files with at least one listing locale.';
  for(const entry of group){
    const line=child(summary,'button',entry.locale+' · '+(entry.error||distinct(entry.items.map(r=>labels[r.state])).join(', ')||entry.change),'locale-line');
    line.type='button';line.setAttribute('aria-pressed',String(entry===selected));
    line.onclick=()=>{select.value=entry.locale;select.onchange();select.focus();};
  }
}
function render(){
  const p=inspect(),{country,app,locale,items,demo,sampleID,validTerms,validText}=p;
  showLocales(p);
  const ready=validText&&validTerms;
  const sampleProof=!expo&&sampleID&&country==='US'&&!prior&&items.some(r=>r.evidence);
  el('demo').hidden=!sampleProof;
  el('kind').textContent=(expo&&locale?locale+' · ':'')+(demo?'Example review':'Local review');
  el('scope').disabled=android||!(ready&&app&&localePattern.test(locale));
  el('save').disabled=!ready;
  el('consent').disabled=!(ready&&app);
  const review=items.filter(r=>['lost','unknown','manual'].includes(r.state)).length;
  el('count').textContent=ready?review+' to review':'Waiting for input';
  el('jumpToReview').hidden=!ready;
  el('jumpToReview').textContent=ready?'View review · '+items[0].keyword+' · '+labels[items[0].state]+' ↓':'View review';
  el('approval').textContent=ready&&app?'Public searches · '+app+' · '+country+' · '+items.map(r=>'“'+r.keyword+'”').join(', '):'No public searches selected.';
  el('hint').textContent=android?'Enter a Play package and a two-letter sales country to enable individual rechecks. The folder language does not determine the country.':!app?'For rank links or Fastlane export, enter a published iOS URL or numeric ID and a two-letter country. A locale does not set your market.':
    sampleID?'This is the Structured example ID. Replace it for your own app.':
    'Review your public listing and sales country. Use only search phrases you may share.';
  const box=el('results');box.replaceChildren();
  if(!ready){
    child(box,'p',!validText?p.selected?.error||'Enter both versions of the listing.':'Use 1–5 distinct phrases, up to 80 characters each. Include a letter or number.','note');
  }else{
    for(const r of items){
      const line=child(box,'div','','result'),top=child(line,'div','','row');
      child(top,'strong',r.keyword);
      child(top,'span',labels[r.state],['lost','unknown','manual'].includes(r.state)?'alert':'good');
      const text=child(line,'div','','small');
      child(text,'p',r.detail);
      child(text,'p',r.evidence||'Text change only','note');
      for(const label of r.history)child(text,'p','After release · '+label,'note');
      if(app&&el('consent').checked){
        const a=child(line,'a','Open '+country+' rank check ↗','small');
        a.href=recheck(app,country,r.keyword,demo);a.target='_blank';a.rel='noreferrer noopener';
      }
    }
  }
  if(prior)el('priorStatus').textContent=items.some(r=>r.evidence)?'Verified saved position for a matching search.':'No single matching position. Check the scope, timestamp and depth.';
}
function download(name,mime,content){
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([content],{type:mime}));
  a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function checklist(){
  const live=el('firstLive').value,time=Date.parse(live+'Z');
  if(!live)return [];
  if(!Number.isFinite(time)||time>Date.now())return null;
  return [1,3,7].map(d=>'Day '+d+' · '+new Date(time+d*86400000).toISOString());
}
el('save').onclick=()=>{
  const p=inspect();if(!p.validText||!p.validTerms)return;
  const days=checklist();
  if(!days){el('firstLive').setCustomValidity('Use the first time you actually saw the update, in UTC.');el('firstLive').reportValidity();return;}
  reviewedNow();
  const drafts=el('includeDraft').checked?['PRIVATE · Do not forward',...(android?playFields:fieldNames).flatMap((label,i)=>[
    label+' before: '+(p.before[i]??'[omitted]'),label+' proposed: '+(p.after[i]??'[omitted]')]),'']:[];
  const lines=[android?'ASODock • Google Play release review':'ASODock • iOS release review','Version: '+(el('releaseVersion').value||'unconfirmed'),p.app||'No listing selected',(p.country||'Market pending')+' / '+p.locale,...drafts,
    'Generated '+new Date().toISOString(),p.demo?'Illustrative edit':'Local text check','',
    ...p.items.flatMap(r=>[r.keyword+' — '+labels[r.state],r.detail,r.evidence||'Text change only',...r.history.map(x=>'After release · '+x)]),
    '','No live rank was fetched. Record the search source, depth, UTC time and position on each side of the release.',
    'First seen live (UTC): '+(el('firstLive').value||'pending · wait for live listing'),
    ...days.map(day=>day+' | source / depth / observed UTC / rank or reason unavailable:'),
    'No checks scheduled. Compare only the same app, storefront, language, phrase and source. A change alone does not show cause.','Decision:'];
  download('release-review.txt','text/plain;charset=utf-8',lines.join('\n'));
};
el('scope').onclick=()=>{
  const p=inspect();if(el('scope').disabled)return;
  reviewedNow();
  download('rank-scope.json','application/json',JSON.stringify({appUrl:p.app,country:p.country,protectedKeywords:p.items.map(r=>r.keyword),fastlane:{locale:p.locale,metadataPath:'fastlane/metadata'}},null,2)+'\n');
  emit('scope_download',p.demo);
};
const useOwn=()=>{setMode(expo,false);el(expo?'file-before':'title').focus();};
el('jumpToReview').onclick=()=>{el('part-2').focus();el('part-2').scrollIntoView({block:'start'});};
el('try').onclick=useOwn;el('restart').onclick=useOwn;
el('example').onclick=()=>{setMode(expo,true);emit('sample_review',true);};
el('scenario').onchange=()=>{setMode(false,true,el('scenario').value);emit('sample_review',true);};
el('fieldsMode').onclick=()=>{if(expo)setMode(false,true);};
el('expo').onclick=()=>{if(!expo||android)setMode(true,true,'lost',false);};
el('android').onclick=()=>{if(!android)setMode(true,true,'lost',true);};
el('release').onclick=()=>{
  if(!example&&!window.confirm('Replace the current review with the historical example? Save your local record first.'))return;
  archived();
};
el('releaseVersion').oninput=()=>{clearAfter();el('archiveNote').hidden=true;render();};
el('expoLocale').onchange=()=>{
  if(translated)el('phrases').value=translations[el('expoLocale').value]||'';
  reset();dropPrior();render();
};
el('firstLive').oninput=()=>{
  clearAfter();
  el('firstLive').setCustomValidity('');
  const days=checklist();
  el('liveHint').textContent=!days?'Use a time that has already passed.':days.length?days.join(' · ')+' · No checks scheduled.':'Wait until the update is visible. No checks scheduled.';
  render();
};
for(const id of [...fields,'emptyFields']){
  el(id).oninput=()=>{
    reset();
    if(id==='app'||id==='country'||id==='locale')dropPrior();
    if(id==='phrases')translated=false;
    if(!expo&&[...fields.slice(3,9),'emptyFields'].includes(id)){el('scenario').value='own';example=false;}
    render();
  };
  el(id).onchange=reviewedNow;
}
el('consent').onchange=render;
el('clearPrior').onclick=()=>{dropPrior();render();};
async function loadFile(side){
  const rank=side==='prior', input=el(rank?'prior':'file-'+side),file=input.files[0];
  if(!file)return;
  const version=++changed[side];
  if(rank)el('consent').checked=false;
  else{reset();example=false;translated=false;el('dir-'+side).value='';dropPrior();}
  if(rank){clearAfter();prior=null;el('priorStatus').textContent='Reading saved evidence…';}
  else{el('text-'+side).value='';fileErrors[side]='Reading file…';parseSide(side);}
  render();
  let problem='',raw='';
  if(!/\.json$/i.test(file.name))problem='Choose a static .json file. Scripts are never run.';
  else if(file.size>maxBytes)problem='File exceeds 512 KiB.';
  else try{raw=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());}
  catch{problem='Unable to read UTF-8 JSON.';}
  if(version!==changed[side])return;
  if(rank){
    if(!problem)try{prior=JSON.parse(raw);if(!object(prior))problem='Invalid saved evidence.';}catch{problem='Invalid saved evidence.';}
    if(problem)prior=null;
    el('priorStatus').textContent=problem;
  }else{
    el('text-'+side).value=raw;fileErrors[side]=problem;parseSide(side);
  }
  render();reviewedNow();
}
el('prior').onchange=()=>loadFile('prior');
el('afterEvidence').onchange=async()=>{
  const file=el('afterEvidence').files[0];if(!file)return;
  const version=++changed.afterEvidence;el('afterEvidence').value='';
  try{
    if(file.size>maxBytes||!/\.json$/i.test(file.name))throw Error();
    const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));
    if(version===changed.afterEvidence)addAfter(data);
  }catch{if(version===changed.afterEvidence)el('postStatus').textContent='Choose UTF-8 JSON up to 512 KiB.';}
};
for(const side of sides){
  el('dir-'+side).onchange=()=>loadFolder(side);
  el('file-'+side).onchange=()=>loadFile(side);
  el('text-'+side).oninput=()=>{
    changed[side]++;fileErrors[side]='';el('file-'+side).value='';example=false;translated=false;el('dir-'+side).value='';reset();dropPrior();parseSide(side);render();
  };
  el('text-'+side).onchange=reviewedNow;
  el('example-'+side).onclick=()=>download(android?'play-'+side+'.json':'expo-'+side+'.store.config.json','application/json',sampleConfig(side)+'\n');
}
const hash=location.hash;
if(hash==='#release')archived();
else if(hash==='#android')setMode(true,true,'lost',true);
else setMode(hash==='#expo'||hash==='#expo-own',hash!=='#own'&&hash!=='#expo-own');
if(hash==='#example'||hash==='#expo')emit('sample_review',true);
}
