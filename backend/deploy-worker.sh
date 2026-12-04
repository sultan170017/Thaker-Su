#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

config=$(mktemp "$PWD/.worker-deploy.XXXXXX.json")
trap 'rm -f "$config"' EXIT

# Dashboard variables are authoritative. Only send code, its runtime config,
# and the existing D1 binding in the new version.
python3 - "$config" <<'PY'
import json
import sys
import tomllib

with open("wrangler.toml", "rb") as source:
    configuration = tomllib.load(source)
configuration.pop("vars", None)
with open(sys.argv[1], "w", encoding="utf-8") as output:
    json.dump(configuration, output)
PY

wrangler=./node_modules/.bin/wrangler
export WRANGLER_SEND_METRICS=false

if [[ ${1:-} == --dry-run ]]; then
    "$wrangler" versions upload --config "$config" --keep-vars --dry-run
    exit
fi

: "${CLOUDFLARE_ACCOUNT_ID:?Add CLOUDFLARE_ACCOUNT_ID to GitHub Actions secrets.}"
: "${CLOUDFLARE_API_TOKEN:?Add CLOUDFLARE_API_TOKEN to GitHub Actions secrets.}"
: "${GITHUB_RUN_ID:?Use the GitHub Actions deployment workflow.}"
: "${GITHUB_RUN_ATTEMPT:?Use the GitHub Actions deployment workflow.}"
: "${GITHUB_SHA:?Use the GitHub Actions deployment workflow.}"

node --input-type=module - "$config" <<'JS'
import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
const url = 'https://api.cloudflare.com/client/v4/accounts/' +
  encodeURIComponent(account) + '/workers/scripts/' + encodeURIComponent(config.name) + '/settings';
const response = await fetch(url, {
  redirect: 'error',
  headers: { Authorization: 'Bearer ' + token },
  signal: AbortSignal.timeout(15000)
});
if (!response.ok) throw new Error(`Could not read the existing Worker settings (HTTP ${response.status}).`);
const { success, result } = await response.json();
if (!success || !Array.isArray(result?.bindings)) throw new Error('Cloudflare did not return the existing Worker bindings.');

const bindings = new Map(result.bindings.map(binding => [binding.name, binding]));
const db = bindings.get('DB');
const expectedD1 = config.d1_databases.find(binding => binding.binding === 'DB');
if (db?.type !== 'd1' || (db.id ?? db.database_id) !== expectedD1.database_id) {
  throw new Error('The existing Worker must already have the configured thaker-su D1 database bound as DB.');
}
for (const name of ['GEMINI_API_KEY', 'PASSWORD_VERIFIER']) {
  if (bindings.get(name)?.type !== 'secret_text') throw new Error(`The existing Worker is missing Secret ${name}.`);
}
for (const name of ['APP_ORIGIN', 'DAILY_LIMIT', 'MINUTE_LIMIT', 'ALLOWED_MODELS']) {
  if (!['plain_text', 'json', 'secret_text'].includes(bindings.get(name)?.type)) {
    throw new Error(`The existing Worker is missing variable ${name}.`);
  }
}
const preservedTypes = new Set(['plain_text', 'json', 'secret_text', 'secret_key']);
if (result.bindings.some(binding => binding !== db && !preservedTypes.has(binding.type))) {
  throw new Error('The Worker has additional resource bindings. Review them before replacing its code.');
}
console.log('Verified the existing Worker, D1 binding and required variable and secret names.');
JS

tag="github-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
"$wrangler" versions upload --config "$config" --keep-vars --tag "$tag" --message "GitHub ${GITHUB_SHA}"
"$wrangler" versions deploy --config "$config" --version-tag "$tag@100" --message "GitHub ${GITHUB_SHA}" --yes
