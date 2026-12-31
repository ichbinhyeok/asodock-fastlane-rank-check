import { phraseReview } from './phrases.mjs';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const [beforePath, afterPath, scopePath, ...options] = process.argv.slice(2);
const API = 'https://asodock.com/api/v1/public/ranks';
const fields = ['title', 'subtitle', 'keywordField'];
const output = result => console.log(JSON.stringify(result, null, 2));
const readJson = async path => {
  try { return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/u, '')); }
  catch { throw Error('Expected a readable UTF-8 JSON file.'); }
};
const words = value => value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

const fastlaneNames = { title: 'name.txt', subtitle: 'subtitle.txt', keywordField: 'keywords.txt' };

function git(args, maxBuffer = 64 * 1024) {
  return execFileSync('git', ['--literal-pathspecs', ...args], { encoding: 'utf8', timeout: 5000, maxBuffer,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'] });
}

function readFastlaneMetadata(commit, settings, sources) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(commit)) {
    throw new Error('Fastlane mode requires full Git commit IDs.');
  }
  git(['rev-parse', '--verify', '--end-of-options', commit + '^{commit}']);
  const { locale = 'en-US', metadataPath = 'fastlane/metadata' } = settings ?? {};
  const root = typeof metadataPath === 'string' ? metadataPath.replace(/\/+$/u, '') : '';
  if (typeof locale !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/iu.test(locale) ||
      typeof metadataPath !== 'string' || /[:\\\x00-\x1f]/u.test(root) ||
      root.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Use a Fastlane locale and a repository-relative metadata directory.');
  }
  const options = Object.entries(fastlaneNames).map(([field, filename]) =>
    [field, [root + '/' + locale + '/' + filename, root + '/default/' + filename]]);
  const paths = options.flatMap(([, candidates]) => candidates);
  const entries = git(['ls-tree', '-rz', '--full-tree', commit, '--', ...paths]).split('\0').filter(Boolean);
  const modes = new Map(entries.map(entry => {
    const [metadata, path] = entry.split('\t');
    return [path, metadata.split(' ')[0]];
  }));
  return Object.fromEntries(options.map(([field, candidates]) => {
    const file = candidates.find(path => modes.has(path));
    if (!file) throw new Error('Fastlane metadata is incomplete at ' + commit.slice(0,12) + ': ' + candidates[0]);
    if (!['100644','100755'].includes(modes.get(file))) throw new Error('Expected a committed text file at ' + file);
    if (sources) sources.push(file);
    return [field, git(['show', commit + ':' + file]).trim()];
  }));
}

function metadataTokens(metadata) {
  if (!fields.every(field => typeof metadata?.[field] === 'string')) {
    throw new Error('Metadata must supply title, subtitle and keywordField as strings.');
  }
  return new Set(fields.flatMap(field => words(metadata[field])));
}

async function directCatalogEvidence(appId, country, keywords) {
  const observations = [];
  const signal = AbortSignal.timeout(15_000);
  for (const keyword of keywords) {
    const url = new URL('https://itunes.apple.com/search');
    url.search = new URLSearchParams({ term: keyword, country, media: 'software', entity: 'software', limit: '200' });
    const response = await fetch(url, { signal });
    if (!response.ok) {
      if (observations.length === 0) throw new Error('iTunes Search returned HTTP ' + response.status + '.');
      break;
    }
    const { results } = await response.json();
    if (!Array.isArray(results) || results.length > 200 || !results.every(row => Number.isSafeInteger(row?.trackId))) {
      throw new Error('iTunes Search did not return a valid app result set.');
    }
    const index = results.findIndex(row => String(row.trackId) === appId);
    observations.push({
      keyword, rank: index === -1 ? null : index + 1,
      dataStatus: index === -1 ? 'outside-observed-range' : 'observed',
      source: 'iTunes Search (direct)', checkedAt: new Date().toISOString(), observedDepth: results.length
    });
  }
  return { store: 'ios', id: appId, country, observations };
}

async function storefrontEvidence(scope, appId, keywords) {
  const request = () => fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify({ appUrl: 'https://apps.apple.com/' + scope.country.toLowerCase() + '/app/id' + appId, country: scope.country, keywords, appleCatalogFallback: true }),
    signal: AbortSignal.timeout(15_000)
  });
  let response = await request();
  const delaySeconds = Number(response.headers.get('Retry-After'));
  if (response.status === 429 && Number.isInteger(delaySeconds) && delaySeconds >= 1 && delaySeconds <= 10) {
    await response.body?.cancel();
    await delay(delaySeconds * 1000);
    response = await request();
  }
  const result = await response.json().catch(()=>null);
  if (!response.ok) {
    if (response.status === 429 && result?.retryScope === 'service' && scope.appleCatalogOnServiceLimit === true) {
      return directCatalogEvidence(appId, scope.country, keywords);
    }
    const retry = Number(response.headers.get('Retry-After') ?? result?.retryAfterSeconds);
    if (Number.isSafeInteger(retry) && retry > 0) {
      return {id:appId, country:scope.country,store:'ios',retryAfterSeconds:retry,
        observations:keywords.map(keyword=>({keyword,dataStatus:'deferred',rank:null}))};
    }
    throw new Error('Public rank lookup returned HTTP ' + response.status + '.');
  }
  return result;
}

async function review() {
  const fastlane = options[0] === '--fastlane';
  const flags = fastlane ? options.slice(1) : options;
  const allowPublic = flags.length === 1 && flags[0] === '--allow-public';
  const [option,evidencePath,...extra] = allowPublic ? [] : flags;
  const preflight = fastlane && option === '--preflight' && beforePath === afterPath && !evidencePath;
  if (!beforePath || !afterPath || !scopePath || (!preflight && option && (option !== '--evidence' || !evidencePath)) || extra.length) {
    throw new Error('Usage: node check.mjs BEFORE.json AFTER.json SCOPE.json [--evidence SAVED.json | --allow-public]\n' +
      '   or: node check.mjs BASE_COMMIT CANDIDATE_COMMIT SCOPE.json --fastlane [--evidence SAVED.json | --allow-public]');
  }
  const scope = await readJson(scopePath);
  const sources = [];
  const [before,after] = fastlane
    ? [readFastlaneMetadata(beforePath,scope.fastlane,preflight ? sources : undefined),preflight ? null : readFastlaneMetadata(afterPath,scope.fastlane)]
    : await Promise.all([readJson(beforePath),readJson(afterPath)]);
  const app = new URL(scope.appUrl);
  const appId = /\/id(\d+)\/?$/.exec(app.pathname)?.[1];
  const { country, protectedKeywords } = scope;
  if (app.protocol !== 'https:' || app.host !== 'apps.apple.com' || app.username || app.password || !appId ||
      typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)) {
    throw new Error('Use a public iOS App Store URL and a two-letter uppercase country.');
  }
  if (!Array.isArray(protectedKeywords) || protectedKeywords.length < 1 || protectedKeywords.length > 5 ||
      !protectedKeywords.every(term => typeof term === 'string' && term === term.trim() && term.length <= 80 &&
        !/[\r\n]/u.test(term) && words(term).length)) {
    throw new Error('Provide one to five trimmed, nonempty exact phrases in protectedKeywords.');
  }
  const baseline = metadataTokens(before);
  const phrases = [...new Set(protectedKeywords.map(term => term.toLowerCase()))];
  if (preflight) {
    // A dry run reads just the selected commit. Never make a request or output draft text.
    const coverage = phrases.map(keyword => ({
      keyword, missingTokens: [...new Set(words(keyword).filter(word => !baseline.has(word)))]
    }));
    const ready = coverage.every(row => !row.missingTokens.length);
    output({ result: ready ? 'setup-ready' : 'setup-incomplete', country, appId, coverage, sources });
    return ready ? 0 : 2;
  }
  const proposal = metadataTokens(after);
  const wording = phraseReview(before,after,phrases);
  const checks = phrases.flatMap(keyword => {
    const tokens = words(keyword);
    const missingTokens = [...new Set(tokens.filter(word => !proposal.has(word)))];
    return tokens.every(word => baseline.has(word)) && missingTokens.length ? [{ keyword, missingTokens }] : [];
  });
  if (!checks.length) {
    output({ result: 'no-covered-term-lost', country, checks: [], wording });
    return 0;
  }
  if (!evidencePath && !allowPublic) {
    output({ result: 'coverage-review', appId, country, checks, wording });
    return 0;
  }
  let evidence;
  try {
    evidence = evidencePath ? await readJson(evidencePath) : await storefrontEvidence(scope, appId, checks.map(check => check.keyword));
  } catch (error) {
    output({
      result: 'ranking-evidence-needs-review', appId, country, wording, error: error.message,
      checks: checks.map(check => ({ ...check, rank: null, dataStatus: 'lookup-unavailable' }))
    });
    return 2;
  }
  if (evidence?.id !== appId || evidence?.store !== 'ios' || evidence?.country !== country || !Array.isArray(evidence.observations)) {
    throw new Error('Evidence does not match the iOS app and country in the scope.');
  }
  const results = checks.map(check => {
    const matches = evidence.observations.filter(row => row?.keyword === check.keyword);
    const primary = matches.length === 1 ? matches[0] : undefined;
    const fallback = ['retained', 'catalog'].includes(primary?.fallback) ? primary[primary.fallback] : null;
    const observation = fallback?.dataStatus === 'observed' && primary.dataStatus !== 'observed' ? fallback : primary;
    const observed = observation?.dataStatus === 'observed';
    const validRank = observed && [primary, observation].every(row =>
      (row.id == null || row.id === appId) && (row.store == null || row.store === 'ios') &&
      (row.country == null || row.country === country) && (row.keyword == null || row.keyword === check.keyword)) && Number.isInteger(observation.rank) && observation.rank > 0 &&
      Number.isInteger(observation.observedDepth) && observation.observedDepth >= observation.rank &&
      typeof observation.source === 'string' && observation.source.trim() && Number.isFinite(Date.parse(observation.checkedAt));
    const rank = validRank ? observation.rank : null;
    return {
      ...check, rank, dataStatus: observed && !validRank ? 'invalid-observation' : (observation?.dataStatus ?? 'missing'),
      source: observation?.source ?? null,
      checkedAt: observation?.checkedAt ?? null, observedDepth: observation?.observedDepth ?? null,
      ...(observation?.pageLanguage?.reported || observation?.locale ? {language:observation.pageLanguage?.reported ?? observation.locale} : {}),
      basis: observation?.basis ?? null
    };
  });
  const ranked = results.some(row => row.rank !== null);
  output({
    result: ranked ? 'ranked-term-needs-review' : 'ranking-evidence-needs-review',
    appId, country, wording, store:'ios', metadataLocale:fastlane?(scope.fastlane?.locale ?? 'en-US'):null, evidence: evidencePath ? 'saved' : 'public-api', checks: results,
    ...(evidence.retryAfterSeconds > 0 ? { retryAfterSeconds: evidence.retryAfterSeconds } : {})
  });
  return ranked ? 1 : 2;
}

try {
  process.exitCode = await review();
} catch (error) {
  output({ result: 'ranking-evidence-needs-review', error: error.message });
  process.exitCode = 2;
}
