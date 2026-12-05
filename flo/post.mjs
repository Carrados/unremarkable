// Takes Flo's finished flow, pushes it and hands it in to be put live. No model runs here.
//
// Flo (the agent) works in one job of .github/workflows/flo.yml. She holds no key that can change anything.
// When a piece of flow is done she leaves two files in flo-out/: her branch as a git bundle (request-<id>.bundle)
// and a hand-in file (posted-<id>.json). This script runs afterwards, in a job of its own on a fresh machine,
// in the flo-post environment, and is the only thing that holds the push key. For each hand-in it:
//
//   1. reads her branch out of the bundle, and refuses it unless every file it changes is inside the site's
//      flow folders (`flow` in dancer/sites.js); while flow is off for a site, that refuses everything
//   2. pushes it to flo/request-<id>, and to no other branch, and opens the pull request
//   3. calls `posted`. The Worker asks GitHub which files the pull request changes, checks them against the
//      same folders, and merges exactly that commit, which puts it live
//
// Everything Flo wrote (the hand-in, the bundle) is treated as data, and nothing from her branch is run.
// If any step fails, the request is marked stuck with the reason, so the owner hears and nothing is left hanging.
//
//   WORK         [{"id": 12, "site": "unremarkable.me", "repo": "Carrados/unremarkable"}], from the claim step
//   HANDIN_DIR   where the hand-in files were downloaded to
//   PUSH_TOKEN   pushes the branch and opens the pull request (PHIX_GITHUB_TOKEN). Nothing here merges.

import { readFileSync, existsSync, statSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SITES, flowOn, inFlow } from '../dancer/sites.js';
import { checkPull, liveOn } from '../dancer/flo.js';
import { api, gh, git, push, machinery } from '../dancer/preview.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'api.mjs');
const SHA = /^[0-9a-f]{40}$/;
const MAX_BUNDLE = 100 * 1024 * 1024;
const text = (v, n) => String(v ?? '').trim().slice(0, n);

// The hand-in, as plain checked values. Throws with words for the owner when it can't be used.
export function readPosted(raw, id, site) {
  let h;
  try { h = JSON.parse(raw); } catch { throw new Error('The hand-in file was not valid JSON.'); }
  const understood = text(h.understood, 2000), did = text(h.did, 3000), wrote = text(h.wrote, 3000);
  if (!understood || !did) throw new Error('The hand-in file did not say what was understood and what was done.');
  const live = liveOn(site, h.live_url);
  if (!live) throw new Error(`The hand-in file did not give the https address on ${site} where it will be.`);
  const title = text(h.title, 120).replace(/\s+/g, ' ') || 'a new piece';
  return { id, understood, did, wrote, title, live_url: live.href };
}

// The first changed file that flow may not touch on this site, or ''. Every file must be in a flow folder, and
// none may be part of the machinery, whatever the folders say.
export function outsideFlow(site, files) {
  return files.find(f => !inFlow(site, f)) || machinery(files) || '';
}

async function one({ id, site, repo }, env) {
  const file = join(env.HANDIN_DIR, `posted-${id}.json`), bundle = join(env.HANDIN_DIR, `request-${id}.bundle`);
  if (!existsSync(file)) { console.log(`Request ${id}: nothing handed in to post.`); return; }
  if (!SITES[site] || SITES[site].repo !== repo) throw new Error('The request is for a site Flo may not change.');
  if (!flowOn(site)) throw new Error(`Flow is off for ${site}, so nothing was posted.`);
  if (statSync(file).size > 65536) throw new Error('The hand-in file was too big.');
  const h = readPosted(readFileSync(file, 'utf8'), id, site);
  if (!existsSync(bundle)) throw new Error('The piece itself was not handed in (no bundle file).');
  if (statSync(bundle).size > MAX_BUNDLE) throw new Error('The piece handed in was too big.');
  const branch = `flo/request-${id}`, token = env.PUSH_TOKEN;
  const main = (await gh(token, 'GET', `/repos/${repo}`)).default_branch;

  // Main from GitHub and her branch from the bundle, in a new empty folder: no hooks, no settings of the agent's.
  const dir = mkdtempSync(join(tmpdir(), `flo-${id}-`));
  git(dir, 'init', '-q');
  git(dir, 'fetch', '-q', `https://github.com/${repo}`, `refs/heads/${main}`);
  const mainSha = git(dir, 'rev-parse', 'FETCH_HEAD').trim();
  try { git(dir, '-c', 'fetch.fsckObjects=true', 'fetch', '-q', bundle, `refs/heads/${branch}`); }
  catch { throw new Error(`The bundle handed in did not hold the branch ${branch}.`); }
  const sha = git(dir, 'rev-parse', 'FETCH_HEAD').trim();
  if (!SHA.test(sha) || sha === mainSha) throw new Error('The piece handed in had nothing in it.');
  let from;
  try { from = git(dir, 'merge-base', mainSha, sha).trim(); } catch { throw new Error(`The piece handed in was not made from ${main}.`); }
  const files = git(dir, 'diff', '--name-only', '-z', '--no-renames', from, sha).split('\0').filter(Boolean);
  const outside = outsideFlow(site, files);
  if (outside) throw new Error(`The piece changes ${outside}, which is outside ${site}'s flow folders. It needs doing as design work, on a preview copy.`);

  // Her branch, to its own name and nowhere else. Never forced: a retry adds to what is there.
  try { push(dir, repo, sha, branch, token); }
  catch (e) { console.error(String(e.stderr || '')); throw new Error('GitHub would not take the branch. Unremarkable has the details.'); }
  const owner = repo.split('/')[0];
  const open = await gh(token, 'GET', `/repos/${repo}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`);
  const made = open[0] || await gh(token, 'POST', `/repos/${repo}/pulls`, {
    title: `Flo: ${h.title} (request ${id})`, head: branch, base: main,
    body: `What I understood: ${h.understood}\n\nWhat I did: ${h.did}`,
  });
  const pull = await gh(token, 'GET', `/repos/${repo}/pulls/${made.number}`);
  const bad = checkPull(pull, repo, id, 'flo');
  if (bad) throw new Error(bad);
  if (pull.head.sha !== sha) throw new Error('The pull request is not at the commit that was handed in.');

  api('posted', { id, understood: h.understood, did: h.did, wrote: h.wrote || undefined, pr_url: `https://github.com/${repo}/pull/${pull.number}`, live_url: h.live_url }, CLI);
  console.log(`Request ${id}: posted (commit ${sha}).`);
}

async function main() {
  const env = process.env;
  for (const k of ['WORK', 'HANDIN_DIR', 'PUSH_TOKEN']) {
    if (!env[k]) { console.error(`${k} is not set.`); process.exit(2); }
  }
  const work = JSON.parse(env.WORK).filter(w => Number.isInteger(w.id) && w.id > 0 && typeof w.site === 'string' && typeof w.repo === 'string');
  let failed = false;
  for (const w of work) {
    try { await one(w, env); } catch (e) {
      failed = true;
      console.error(`Request ${w.id}: ${e.message}`);
      // Tell the owner. If the request is no longer hers to mark (she already said fabric or stuck), the API says so.
      try { api('stuck', { id: w.id, reason: `The piece was made, but it could not be posted. ${e.message}` }, CLI); } catch { /* already said above */ }
    }
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
