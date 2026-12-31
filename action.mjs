import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const marker = '<!-- asodock-fastlane-rank-review -->';
const bot = 'github-actions[bot]';
const checker = fileURLToPath(new URL('./check.mjs', import.meta.url));
const noLoss = 'no-covered-term-lost';
const ranked = 'ranked-term-needs-review';
const unavailable = 'ranking-evidence-needs-review';
const observationBasis = new Map([
  ['memory-cache', 'cached'], ['shared-cache', 'cached'],
  ['retained-web', 'retained'], ['retained-catalog', 'retained']
]);

function markdown(value) {
  return String(value ?? '—').replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[@|*\x60_\[\]\\]/g, char => '&#' + char.charCodeAt(0) + ';');
}

// Keep the comment useful even if the public lookup was unavailable.
// Never include draft metadata, git identifiers or other protected phrases.
function recheckUrl(review, keyword) {
  const { country, appId } = review;
  if (!/^[A-Z]{2}$/.test(country ?? '') || !/^\d+$/.test(appId ?? '') ||
      typeof keyword !== 'string' || !keyword.trim() || keyword.length > 80 ||
      /[\u0000-\u001f\u007f]/u.test(keyword)) return null;
  const url = new URL('https://asodock.com/tools/app-store-keyword-rank-checker');
  url.search = new URLSearchParams({
    app: 'https://apps.apple.com/' + country.toLowerCase() + '/app/id' + appId,
    country, keyword, utm_source: 'github', utm_medium: 'action', utm_campaign: 'rank_review'
  }).toString();
  if (appId === '1499198946' && country === 'US' && keyword === 'daily planner') {
    url.searchParams.set('sample', '1');
  }
  return url.href;
}

export function nextRelease(review, env) {
  if (env.INPUT_ALLOW_PUBLIC !== 'true' || review.evidence !== 'public-api' ||
      review.store !== 'ios' || !/^[A-Z]{2}$/.test(review.country) || !/^\d+$/.test(review.appId)) return '';
  const approved = new Set((env.INPUT_NEXT_RELEASE_PHRASES || '').split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(Boolean));
  const rows = [];
  for (const row of review.checks || []) {
    if (!approved.has(row.keyword) || row.dataStatus !== 'observed' ||
        !Number.isSafeInteger(row.rank) || row.rank <= 0 || !Number.isSafeInteger(row.observedDepth) ||
        row.rank > row.observedDepth || !row.source?.trim() || !Number.isFinite(Date.parse(row.checkedAt))) continue;
    const url = env.INPUT_INCLUDE_RECHECK_LINKS === 'true' && recheckUrl(review, row.keyword);
    const label = 'Recheck “' + markdown(row.keyword) + '”';
    rows.push('- [ ] ' + (url ? '[' + label + '](' + url + ')' : label) +
      ' · #' + row.rank + '/' + row.observedDepth + ' · ' + markdown(row.source) +
      ' · ' + markdown(row.language || 'language unknown') + ' · ' + new Date(row.checkedAt).toISOString() +
      ' · ' + (observationBasis.get(row.basis) || 'dated observation'));
  }
  if (!rows.length) return '';
  return ['### Next release · iOS · ' + review.country + ' · ' + review.appId, '',
    ...rows, '', 'After publication, check the same source, language and depth at a later time. The draft has no measured effect.'].join('\n');
}

export function report(review, runUrl, { includeLinks = false } = {}) {
  const lines = [marker, '### ASODock Fastlane rank review', ''];
  if (review.skipped) {
    lines.push('Release notes only. Metadata coverage was skipped. No public lookup was sent.');
  } else if (review.result === noLoss) {
    lines.push('No previously covered phrase lost a component word across the title, subtitle and keyword field.');
  } else if (review.result === 'coverage-review') {
    lines.push('A protected phrase lost coverage. Recheck after release. No public lookup was authorized.',
      '', ...review.checks.map(row => '- ' + markdown(row.keyword) + ' · missing ' + markdown(row.missingTokens.join(', '))),
      '', 'A missing word alone cannot establish a rank change.');
  } else if (!review.checks?.length) {
    lines.push('The review could not obtain verified storefront evidence.',
      '', markdown(review.error ?? 'No observation was returned.'));
  } else {
    lines.push('**iOS App Store · ' + markdown(review.country) + ' · app ID ' + markdown(review.appId) + '**', '',
      review.result === ranked
        ? 'Review the missing metadata words before merging.'
        : 'A protected term lost coverage, and the lookup did not return a verified position.',
      '', '| Search term | Missing metadata words | Observed position | Source | Observed at (UTC) |',
      '| --- | --- | --- | --- | --- |');
    for (const row of review.checks) {
      const position = row.rank !== null
        ? '#' + row.rank + ' of ' + row.observedDepth + ' results'
        : 'Unavailable (' + markdown(row.dataStatus) + ')';
      const depth = row.rank==null && Number.isSafeInteger(row.observedDepth) && row.observedDepth>0 ? ' · depth ' + row.observedDepth : '';
      const basis = observationBasis.get(row.basis);
      const source = markdown(row.source) + (basis ? ' (' + basis + ')' : '');
      lines.push('| ' + [markdown(row.keyword), markdown(row.missingTokens.join(', ')),
        position + depth, source, markdown(row.checkedAt)].join(' | ') + ' |');
    }
    if (includeLinks) {
      const links = review.checks.flatMap(row => {
        const url = recheckUrl(review, row.keyword);
        return url ? ['- [Recheck “' + markdown(row.keyword) + '”](' + url + ')'] : [];
      });
      if (links.length) lines.push('', 'Open the public checker after release. Match sources before comparing positions.', '', ...links);
    }
    if (review.metadataLocale) lines.push('', 'Metadata locale · ' + markdown(review.metadataLocale));
    for(const [index,row] of review.checks.entries()) {
      lines.push('', 'Result '+(index+1)+' · search language '+markdown(row.language||'unknown')+' · '+markdown(row.dataStatus));
    }
    if (Number.isSafeInteger(review.retryAfterSeconds) && review.retryAfterSeconds>0) {
      lines.push('', 'Wait at least '+review.retryAfterSeconds+' seconds before retrying the same public scope.');
    }
    if (review.error) lines.push('', markdown(review.error));
    lines.push('', 'The position describes a public storefront observation. The metadata proposal has no measured rank yet.');
  }
  const notices = {
    words:'Exact phrase removed. Its words remain in a different order or across fields. Review locally.',
    moved:'The exact phrase moved to another field.',
    unknown:'Review word boundaries manually. Literal matching may be incomplete.'
  };
  for (const row of review.wording ?? []) {
    if (Object.hasOwn(notices,row.coverage)) lines.push('', 'Protected phrase '+row.phrase+' · '+notices[row.coverage]);
  }
  lines.push('', '[Workflow run](' + runUrl + ') · [ASODock](https://asodock.com)', '');
  return lines.join('\n');
}

export function canComment(event, repository, token) {
  return Boolean(token && event.pull_request.head.repo?.full_name === repository);
}

export async function publishComment({ request, number, body, hasFinding }) {
  const issueComments = '/issues/' + number + '/comments';
  for (let page = 1; ; page++) {
    const comments = await request(issueComments + '?per_page=100&page=' + page);
    const existing = comments.find(comment => comment.user?.login === bot && comment.body?.startsWith(marker + '\n'));
    if (existing) {
      if (existing.body !== body) {
        await request('/issues/comments/' + existing.id, 'PATCH', { body });
      }
      return;
    }
    if (comments.length < 100) break;
  }
  if (hasFinding) await request(issueComments, 'POST', { body });
}

function githubRequest(env, token) {
  const root = env.GITHUB_API_URL + '/repos/' + env.GITHUB_REPOSITORY;
  return async (endpoint, method = 'GET', body) => {
    const response = await fetch(root + endpoint, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) throw new Error('GitHub PR comments returned HTTP ' + response.status + '.');
    return response.json();
  };
}

export function inlineScope(env) {
  const id = env.INPUT_APP_ID?.trim();
  const country = env.INPUT_COUNTRY?.trim().toUpperCase();
  const keywords = env.INPUT_KEYWORDS?.trim();
  const locale = env.INPUT_LOCALE?.trim();
  const metadataPath = env.INPUT_METADATA_PATH?.trim();
  if (!id && !country && !keywords && !locale && !metadataPath) return null;
  if (env.INPUT_SCOPE_PATH?.trim() && env.INPUT_SCOPE_PATH.trim() !== 'aso/rank-scope.json') {
    throw new Error('Choose inline inputs or a custom scope_path, not both.');
  }
  if (!/^[1-9]\d{0,19}$/.test(id ?? '') || !/^[A-Z]{2}$/.test(country ?? '') || !keywords) {
    throw new Error('Inline setup needs a numeric app_id, two-letter country and one to five keywords, one per line.');
  }
  return {
    appUrl: 'https://apps.apple.com/' + country.toLowerCase() + '/app/id' + id,
    country,
    protectedKeywords: keywords.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
    fastlane: { locale: locale || 'en-US', metadataPath: metadataPath || 'fastlane/metadata' }
  };
}

export function setupReport(review) {
  const lines = ['### ASODock · Fastlane setup', '', 'No rank lookup or PR comment was made.', ''];
  if (!review.coverage?.length) {
    lines.push('**Setup needs attention.**', '', markdown(review.error ?? 'Could not read the selected commit.'),
      '', 'Check the checkout, storefront, locale and metadata directory. Commit name.txt, subtitle.txt and keywords.txt in the locale or default folder.');
  } else {
    lines.push('**' + markdown(review.country) + ' · app ID ' + markdown(review.appId) + '**', '',
      '| Protected phrase | Current metadata coverage |', '| --- | --- |');
    for (const { keyword, missingTokens } of review.coverage) {
      lines.push('| ' + markdown(keyword) + ' | ' +
        (missingTokens.length ? 'Missing: ' + markdown(missingTokens.join(', ')) : 'Covered') + ' |');
    }
    lines.push('', '**Files used for this check**', '', ...review.sources.map(file => '- ' + markdown(file)));
    lines.push('', review.result === 'setup-ready'
      ? 'Ready. Open a metadata pull request to check any phrase that loses a word.'
      : 'Only fully covered phrases can lose coverage. Check the missing words, locale and phrase list, then run setup again.');
  }
  return lines.join('\n') + '\n';
}

async function compare(base, candidate, scopePath, cwd, inline, preflight = false, allowPublic = false) {
  if (![base, candidate].every(sha => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha))) {
    throw new Error('Check out the default pull_request merge commit and fetch its base.');
  }
  if (scopePath.split('/').some(part => !part || part === '.' || part === '..') || /[:\\\x00-\x1f]/u.test(scopePath)) {
    throw new Error('scope_path must be a repository-relative file path.');
  }
  const gitOptions = { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024, stdio: ['ignore', 'pipe', 'pipe'] };
  let scope;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', base, candidate], gitOptions);
    if (!preflight) try {
      const changed = execFileSync('git',['diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,candidate,'--'],gitOptions)
        .split(String.fromCharCode(0)).filter(Boolean);
      if (changed.length && changed.every(p => ['release_notes.txt','whats_new.txt'].includes(p.split('/').at(-1)))) {
        return {result:noLoss,skipped:true};
      }
    } catch { /* Large or unreadable diff. Fall through to the full metadata review. */ }
    scope = inline ? JSON.stringify(inline) : execFileSync('git', ['show', base + ':' + scopePath], gitOptions);
  } catch {
    const checkout = preflight ? 'Check out the selected commit.' : 'Check out the PR merge commit with fetch-depth: 2.';
    return { result: unavailable, error: inline ? checkout : checkout + ' Commit ' + scopePath + ' to the ' +
      (preflight ? 'selected' : 'base') + ' branch, or set app_id, country and keywords together.' };
  }
  const temp = await mkdtemp(join(tmpdir(), 'asodock-rank-'));
  const config = join(temp, 'scope.json');
  try {
    await writeFile(config, scope, 'utf8');
    const args = [checker, base, candidate, config, '--fastlane'];
    if (preflight) args.push('--preflight');
    else if (allowPublic) args.push('--allow-public');
    const childEnv = { ...process.env };
    delete childEnv.INPUT_TOKEN;
    const result = spawnSync(process.execPath, args,
      { cwd, env: childEnv, encoding: 'utf8', timeout: 70_000, maxBuffer: 64 * 1024 });
    if (result.error) throw result.error;
    if (![0, 1, 2].includes(result.status) || !result.stdout) throw new Error('The metadata checker did not return a review.');
    return JSON.parse(result.stdout);
  } finally {
    await rm(config, { force: true });
    await rmdir(temp);
  }
}

// A public workflow summary or comment should default to counts and positions.
// Local JSON from check.mjs remains available for a private review.
function forSummary(review, env) {
  if (env.INPUT_SHOW_PUBLIC_PHRASES==='true' || (env.INPUT_INCLUDE_RECHECK_LINKS==='true' && ['ranked-term-needs-review','ranking-evidence-needs-review'].includes(review.result))) return review;
  const hide = (row,i) => ({...row, keyword:'Phrase '+(i+1), missingTokens:row.missingTokens.length ? [row.missingTokens.length+' word(s)'] : []});
  return {...review, checks:review.checks?.map(hide), coverage:review.coverage?.map(hide)};
}

async function main(env) {
  const scopePath = env.INPUT_SCOPE_PATH?.trim() || 'aso/rank-scope.json';
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    let review;
    try {
      review = await compare(env.GITHUB_SHA, env.GITHUB_SHA, scopePath, env.GITHUB_WORKSPACE, inlineScope(env), true);
    } catch (error) {
      review = { error: error.message };
    }
    const ready = review.result === 'setup-ready';
    await appendFile(env.GITHUB_STEP_SUMMARY, setupReport(forSummary(review,env)));
    await appendFile(env.GITHUB_OUTPUT, 'result=' + (ready ? 'setup-ready' : 'setup-incomplete') + '\n');
    if (!ready) throw new Error('Fastlane setup needs attention. See the workflow summary.');
    return;
  }
  if (env.GITHUB_EVENT_NAME !== 'pull_request') {
    throw new Error('Use pull_request for reviews or workflow_dispatch for an offline setup check.');
  }
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
  const pr = event.pull_request;
  if (!Number.isInteger(pr?.number) || pr.number <= 0) throw new Error('No GitHub pull request was found.');
  const review = await compare(pr.base.sha, env.GITHUB_SHA, scopePath, env.GITHUB_WORKSPACE, inlineScope(env), false, env.INPUT_ALLOW_PUBLIC === 'true');
  const body = report(forSummary(review,env), env.GITHUB_SERVER_URL + '/' + env.GITHUB_REPOSITORY + '/actions/runs/' + env.GITHUB_RUN_ID,
    { includeLinks: env.INPUT_INCLUDE_RECHECK_LINKS?.trim() === 'true' });
  await appendFile(env.GITHUB_STEP_SUMMARY, body);
  await appendFile(env.GITHUB_OUTPUT, 'result=' + review.result + '\n');

  const checklist = nextRelease(review, env);
  if (checklist) {
    const delimiter = 'asodock_' + randomUUID();
    await appendFile(env.GITHUB_OUTPUT, 'next_release_markdown<<' + delimiter + '\n' + checklist + '\n' + delimiter + '\n');
  }

  const token = env.INPUT_TOKEN?.trim();
  if (canComment(event, env.GITHUB_REPOSITORY, token)) {
    await publishComment({ request: githubRequest(env, token), number: pr.number, body, hasFinding: review.result !== noLoss });
  }
  if (review.result === ranked && env.INPUT_FAIL_ON_RANKED_REMOVAL?.trim() === 'true') {
    throw new Error('A removed protected term has a storefront observation. See the review summary.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
