// Local advisory only. No draft strings or protected queries in the return value.
const words = value => value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
function exactFields(metadata, keyword) {
  const phrase = ' '+words(keyword).join(' ')+' ';
  return ['title','subtitle','keywordField'].filter(field=>
    (field==='keywordField' ? metadata[field].split(',') : [metadata[field]])
      .some(text=>(' '+words(text).join(' ')+' ').includes(phrase)));
}

export function phraseReview(before,after,phrases) {
  const next = new Set([after.title,after.subtitle,after.keywordField].flatMap(words));
  return phrases.map((keyword,index)=>{
    const initial = exactFields(before,keyword);
    const final = exactFields(after,keyword);
    const retained = words(keyword).every(word=>next.has(word));
    let coverage;
    if (final.length) {
      coverage = !initial.length ? 'added' : final.some(f=>initial.includes(f)) ? 'exact' : 'moved';
    } else if (!initial.length) coverage = 'no-exact-baseline';
    else if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(keyword)) coverage = 'unknown';
    else coverage = retained ? 'words' : 'lost';
    return {phrase:index+1,coverage,exactLoss:coverage==='words'||coverage==='lost'};
  });
}
