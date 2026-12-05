// The sites Cloud Dancer may change, and where each one lives. Who owns a site is in the database (owners), not here.
//
// `worker` is the name of the site's Worker on Cloudflare (`name` in its wrangler.jsonc): a preview copy of
// request 12 can only be at dancer-12-<worker>.<PREVIEW_DOMAIN>.
//
// `flow` is the list of folders Flo may change on that site. Empty means flow is off: Cloud Dancer can't hand
// a request to Flo, and Flo's `posted` is refused, so nothing goes live without the owner's "publish". Turn it on
// for a site only once its FLOW.md has a shape, and list only the folders that shape uses, the built output's
// included (for example 'src/news' and 'site/news'). Before merging, the Worker asks GitHub which files the pull
// request changes and refuses it if any is outside these folders.
export const SITES = {
  'unremarkable.me': { name: 'Unremarkable', repo: 'Carrados/unremarkable', worker: 'unremarkable', flow: [] },
  'tka.unremarkable.me': { name: 'The Talking Kettle Association', repo: 'Carrados/tka', worker: 'tka', flow: [] },
};

// Whether flow is on for a site. Checked by the Worker, not left to the agents' judgement.
export const flowOn = site => (SITES[site]?.flow || []).length > 0;

// Whether a file (a path from the repo's root) is inside one of the site's flow folders.
export function inFlow(site, file) {
  const f = String(file || '');
  if (!f || f.startsWith('/') || f.split('/').some(p => p === '..' || p === '.' || p === '')) return false;
  return (SITES[site]?.flow || []).some(dir => f.startsWith(`${String(dir).replace(/\/+$/, '')}/`));
}

// Preview copies live on the account's own workers.dev address. No other address is taken as a preview.
export const PREVIEW_DOMAIN = 'charlijotyrer.workers.dev';

// The one host a request's preview copy can be on: the alias the preview job uploads (dancer-<id>) on the site's
// own Worker. Worked out here, never taken from whoever calls `ready`.
export const previewHost = (site, id) => SITES[site]?.worker && Number.isInteger(id) && id > 0
  ? `dancer-${id}-${SITES[site].worker}.${PREVIEW_DOMAIN}` : null;

// The file the preview job adds to a preview copy, holding the commit it was made from. Never in the repo.
export const VERSION_FILE = 'dancer-commit.txt';

// The address of a page on one of the owner's sites, or null. `site` is the host it must be on.
export function pageOn(site, raw) {
  try {
    const u = new URL(String(raw || '').trim().slice(0, 500));
    return u.protocol === 'https:' && u.hostname.replace(/^www\./, '') === site ? u : null;
  } catch { return null; }
}

export function previewUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim().slice(0, 500));
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && u.hostname.endsWith(`.${PREVIEW_DOMAIN}`) ? u : null;
  } catch { return null; }
}
