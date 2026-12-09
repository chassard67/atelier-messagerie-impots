#!/usr/bin/env node
// Construit le dossier dist/ publié sur GitHub Pages :
//   dist/manifest.json        → liste des modules (lue par l'extension)
//   dist/lib/atm-runtime.js   → runtime commun
//   dist/<module>.js          → un fichier par module (copie de scripts/)
//   dist/atelier-messagerie-impots-extension.zip (si --zip) → la coquille à installer
//
// Les métadonnées viennent de l'en-tête ==UserScript== de chaque module
// (@name, @version, @description, @match, @exclude-match, @run-at, @connect,
// @noframes) — même format que Tampermonkey, rien à maintenir en double.
//
// Usage : node tools/build.mjs [--zip]

import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'scripts');
const DIST = path.join(ROOT, 'dist');
const RUNTIME = 'lib/atm-runtime.js';

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const globRe = (g) => '^' + g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$';
function garde(code, inclus, exclus) {
  const re = (l) => '[' + l.map((g) => JSON.stringify(globRe(g))).join(',') + ']';
  return (
    `(function () {\n` +
    `var __u = location.href, __t = function (r) { return new RegExp(r).test(__u); };\n` +
    `if (!${re(inclus)}.some(__t) || ${re(exclus)}.some(__t)) return;\n` +
    code +
    `\n}).call(window);\n`
  );
}

export function parseHeader(src, file, defaults = {}) {
  const block = src.match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  if (!block) throw new Error(`${file} : en-tête ==UserScript== introuvable`);
  const meta = { match: [], 'exclude-match': [], connect: [] };
  for (const line of block[1].split(/\r?\n/)) {
    const m = line.match(/^\s*\/\/\s*@([\w-]+)(?:\s+(.*?))?\s*$/);
    if (!m) continue;
    const [, key, value = ''] = m;
    if (Array.isArray(meta[key])) meta[key].push(value);
    else if (!(key in meta)) meta[key] = value; // 1re occurrence (description multi-ligne)
  }
  for (const k of ['name', 'version']) {
    if (!meta[k]) throw new Error(`${file} : @${k} manquant`);
  }
  if (!meta.match.length) meta.match = [...(defaults.matches || [])];
  if (!meta.match.length) throw new Error(`${file} : au moins un @match est requis`);
  if (/require\(['"]electron['"]\)/.test(src)) {
    throw new Error(`${file} : contient encore require('electron') — utiliser ATM.call()/ATM.http()`);
  }
  return meta;
}

export function build({ zip = false } = {}) {
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(path.join(DIST, 'lib'), { recursive: true });

  const runtimeSrc = fs.readFileSync(path.join(SRC, RUNTIME), 'utf8');
  fs.writeFileSync(path.join(DIST, RUNTIME), runtimeSrc);

  const extManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
  const cfgPath = path.join(ROOT, 'publish.json');
  const publishCfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {};

  const scripts = [];
  const connect = new Set(publishCfg.connect || []);
  // Ordre d'exécution = publish.json "order" (ordre des require() du preload
  // Electron : premium.js définit window.TMBC avant les autres modules), puis
  // les modules non listés par ordre alphabétique.
  const order = publishCfg.order || [];
  const rank = (f) => {
    const i = order.indexOf(path.basename(f, '.js'));
    return i === -1 ? order.length : i;
  };
  const files = fs
    .readdirSync(SRC)
    .filter((f) => f.endsWith('.js'))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const missing = order.filter((id) => !files.includes(id + '.js'));
  const required = new Set(publishCfg.required || []);

  for (const file of files) {
    const brut = fs.readFileSync(path.join(SRC, file), 'utf8');
    const meta = parseHeader(brut, file, { matches: publishCfg.defaultMatches });
    // La coquille injecte tous les modules dans un seul enregistrement (union des @match) :
    // chaque module est donc enveloppé d'un garde qui ne l'exécute que sur ses propres @match / hors @exclude-match.
    const src = garde(brut, meta.match, meta['exclude-match'] || []);
    meta.connect.forEach((h) => connect.add(h));
    fs.writeFileSync(path.join(DIST, file), src);
    scripts.push({
      id: path.basename(file, '.js'),
      name: meta.name,
      version: meta.version,
      description: meta.description || '',
      file,
      sha256: sha256(src),
      matches: meta.match,
      excludeMatches: meta['exclude-match'],
      runAt: meta['run-at'] || 'document-idle',
      noframes: 'noframes' in meta,
      required: required.has(path.basename(file, '.js')),
    });
  }

  let commit = process.env.GITHUB_SHA || '';
  if (!commit) {
    try {
      commit = execSync('git rev-parse HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim();
    } catch {
      commit = 'local';
    }
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13); // AAAAMMJJTHHMM
  const manifest = {
    format: 1,
    build: `${stamp}-${commit.slice(0, 7)}`,
    generatedAt: new Date().toISOString(),
    // Version minimale de la coquille requise par ces modules : à monter
    // dans publish.json quand un module utilise une nouveauté de l'extension.
    minExtensionVersion: publishCfg.minExtensionVersion || '1.0.0',
    latestExtensionVersion: extManifest.version,
    connect: [...connect].sort(),
    runtime: { file: RUNTIME, sha256: sha256(runtimeSrc) },
    licenceRequired: publishCfg.licenceRequired !== false,
    // Lus par la coquille 2.x : sites où injecter le pont et les modules, réglages distants, annonce.
    appMatches: [...new Set([...(publishCfg.defaultMatches || []), ...scripts.flatMap((x) => x.matches)])],
    config: publishCfg.config || {},
    announcement: publishCfg.announcement || null,
    release: publishCfg.release || null,
    versions: publishCfg.versions || [],
    dependencies: publishCfg.dependencies || {},
    catalog: publishCfg.catalog || [],
    scripts,
  };
  // Cohérence du catalogue : chaque module cité doit exister.
  const ids = new Set(scripts.map((s) => s.id));
  for (const g of manifest.catalog) {
    for (const it of g.items || []) {
      if (it.type === 'module' && !ids.has(it.id)) throw new Error(`publish.json : module « ${it.id} » du catalogue introuvable dans scripts/`);
    }
  }
  // Licences : seules les empreintes (SHA-256 des clés) sont publiées.
  const licPath = path.join(ROOT, 'licences.json');
  const lic = fs.existsSync(licPath) ? JSON.parse(fs.readFileSync(licPath, 'utf8')) : { licences: [] };
  fs.writeFileSync(
    path.join(DIST, 'licences.json'),
    JSON.stringify(
      {
        format: 1,
        // Échéance : une licence dont la date est passée est publiée « expired »
        // (la coquille la traite comme suspendue). Une publication quotidienne
        // automatique (workflow, cron) applique les échéances sans push.
        licences: lic.licences.map(({ hash, client, status, expires }) => ({
          hash,
          client,
          status: status === 'active' && expires && expires < new Date().toISOString().slice(0, 10) ? 'expired' : status,
          ...(expires ? { expires } : {}),
        })),
      },
      null,
      2
    )
  );
  fs.writeFileSync(path.join(DIST, 'manifest.json'), JSON.stringify(manifest, null, 2));

  // Page d'accueil = guide d'installation (site/index.html), avec substitution des
  // versions. Repli sur une page minimale si le modèle est absent.
  const rows = scripts
    .map((s) => `<tr><td>${s.name}</td><td><code>${s.version}</code></td></tr>`)
    .join('');
  const tpl = path.join(ROOT, 'site', 'index.html');
  if (fs.existsSync(tpl)) {
    const html = fs
      .readFileSync(tpl, 'utf8')
      .replaceAll('{{EXT_VERSION}}', extManifest.version)
      .replaceAll('{{RELEASE}}', manifest.release ? manifest.release.version : extManifest.version)
      .replaceAll('{{BUILD}}', manifest.build)
      .replaceAll('{{MODULE_ROWS}}', rows)
      .replaceAll('{{VERSIONS}}', (publishCfg.versions || []).map((v) => `<li><b>${v.version}</b> <span class="muted">(${v.date})</span><ul>${v.notes.map((n) => `<li>${n.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</li>`).join('')}</ul></li>`).join(''));
    fs.writeFileSync(path.join(DIST, 'index.html'), html);
    // Copie des éventuelles ressources du site (captures, images…).
    for (const f of fs.readdirSync(path.join(ROOT, 'site'))) {
      if (f === 'index.html') continue;
      const src = path.join(ROOT, 'site', f);
      if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(DIST, f));
    }
  } else {
    fs.writeFileSync(
      path.join(DIST, 'index.html'),
      `<!doctype html><meta charset="utf-8"><title>Atelier Messagerie impôts</title>
<p><a href="atelier-messagerie-impots-extension.zip">Télécharger l'extension</a> (v${extManifest.version})</p><table>${rows}</table>`
    );
  }

  if (zip) {
    const out = path.join(DIST, 'atelier-messagerie-impots-extension.zip');
    execSync(`cd "${path.join(ROOT, 'extension')}" && zip -qr "${out}" . -x ".*" -x "maj/maj.log"`);
  }

  manifest.missing = missing;
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const m = build({ zip: process.argv.includes('--zip') });
  console.log(`dist/ construit — publication ${m.build}`);
  for (const s of m.scripts) console.log(`  • ${s.id.padEnd(24)} v${s.version.padEnd(12)}${s.required ? ' (obligatoire)' : ''}`);
  console.log(`  hôtes @connect : ${m.connect.join(', ') || '(aucun)'}`);
  if (m.missing.length) console.log(`  ⚠ modules listés dans publish.json mais absents : ${m.missing.join(', ')}`);
}
