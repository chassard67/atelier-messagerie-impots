// ==UserScript==
// @name         Messagerie : messages non lus du portefeuille
// @namespace    https://nicolas.chassard/atelier-messagerie-impots
// @version      1.6.2
// @description  Tableau de bord des demandes avec message non lu (« Mes échanges ») pour une liste de SIREN classés en groupes, téléchargement des conversations (PDF + pièces jointes) dans un dossier du poste, export CSV.
// @author       Nicolas
// @match        https://cfspro.impots.gouv.fr/mire/accueil.do*
// @run-at       document-idle
// @noframes
// ==/UserScript==
// CHANGELOG
//   1.6.1 (2026-12-09) : un seul ascenseur ; panneau de filtres repliable ; Scanner sous les groupes ; « Demande traitée »
//                        fusionné avec « Terminé » ; mention « Résultat du… » retirée ; alerte de session expirée ;
//                        bouton « Messagerie du portefeuille » dans l'en-tête du site (à gauche de « Gérer mon espace »).
//   1.6.0 (2026-12-09) : panneau de filtres à gauche (recherche, groupes, état, statut, dernier message, avec compteurs),
//                        vignettes cliquables qui filtrent, rappel des filtres actifs.
//   1.5.2 (2026-12-09) : vue « En attente de traitement » ; texte d'explication retiré ; fenêtre Paramétrage pleine hauteur.
//   1.5.1 (2026-12-09) : « traité » coché d'office quand le statut est « Terminé » ou « Demande traitée » (modifiable).
//   1.5.0 (2026-12-09) : bouton « Scanner » par société ; fenêtre ⚙ Paramétrage (dossier, CSV, portefeuille, sauvegarde,
//                        historique, versions) ; historique 12 mois + _Atelier/historique.csv ; suivi par demande
//                        (vue, lue, enregistrée, traitée, commentaire) ; sauvegarde automatique des réglages en JSON
//                        dans _Atelier (+ copie du jour) et restauration.
//   1.4.0 (2026-12-08) : vue « Non téléchargés » (dossiers dont des conversations ne sont pas encore enregistrées ou ont
//                        changé depuis) et repère « N à télécharger » par dossier.
//   1.3.0 (2026-12-08) : cases à cocher sur les dossiers et bouton « Télécharger les conversations de la sélection »
//                        (relit les dossiers, enregistre ce qui manque ou a changé ; non lues seulement sur option,
//                        après confirmation, car les ouvrir les marque comme lues).
//   1.2.0 (2026-12-08) : tableau par dossier (non lus, lus, total, dernier message, conversations enregistrées), ligne
//                        dépliable avec toutes les conversations ; « Voir le PDF » et pièces jointes ouverts depuis le
//                        dossier de destination (fichiers reconnus par le n° de demande) ; un seul filtre de groupes
//                        (affichage, CSV et scan, mémorisé) ; vues Tous / Avec non lus / En erreur ; recherche plein texte ;
//                        lecture de toutes les pages de « Mes échanges » (au-delà de 50 demandes) ; CSV par dossier.
//   1.1.0 (2026-12-08) : groupes de sociétés (import SIREN + groupe, scan d'un ou plusieurs groupes, filtre, colonne CSV) ;
//                        dossier de destination choisi une fois (un sous-dossier « Nom - SIREN » par société) ;
//                        au scan, téléchargement des conversations LUES nouvelles ou modifiées (PDF + pièces jointes +
//                        accusés de réception) ; bouton « Télécharger » sur une conversation NON lue, après confirmation
//                        (l'ouvrir la marque comme lue). Bouton flottant remonté pour ne plus chevaucher d'autres boutons.
//   1.0.0 (2026-12-08) : première version. Portefeuille de SIREN, scan manuel dossier par dossier, tableau de bord,
//                        lien direct vers la messagerie du dossier, export CSV.
//
// Fonctionnement (relevé en direct le 08/12/2026) :
//   1. jeton anti-CSRF lu sur /mire/accueil.do (injectTokens("token", "…")) ;
//   2. /mire/afficherSelectionDossier.do?idth=messagerie.gaia2.messagerie&siren=…&token=… → tuile du dossier ;
//   3. /mire/dossierSelect.do?idth=messagerie.gaia2.messagerie&idDossier=…&token=… → la réponse est directement
//      « Mes échanges » (/gaia2-zu-mapi/pages/pro/portailpro.xhtml) du dossier ;
//   4. tableau listeDemandesForm:listeDemandes : une ligne par demande ; une demande avec message non lu porte la
//      classe listeDemandeHeaderDmdWithUnreadMsg (affichée en gras par gaia2.css).
//   Le scan ne déplie aucune conversation non lue : rien n'est marqué comme lu.
//   Téléchargement : « Mes échanges » est chargé dans un cadre caché (même site) ; la ligne est dépliée comme à la main
//   (PrimeFaces), les messages sont lus dans .detailMessageListeDemande ; chaque pièce jointe est un commandLink
//   (…:pjAddedScroller:N:downloadFile, …:getARFile) rejoué en POST du formulaire listeDemandesForm.
//   Le scan change le dossier « en cours » de la session (comme un choix de dossier à la main).

(function () {
  'use strict';

  const BASE = 'https://cfspro.impots.gouv.fr';
  const IDTH = 'messagerie.gaia2.messagerie';
  const K_PORTEFEUILLE = 'ami-portefeuille';
  const K_RESULTATS = 'ami-resultats';
  const K_OPTIONS = 'ami-options';
  const K_TELECHARGES = 'ami-telecharges'; // { siren: { numero: dernierMessage } }
  const K_HISTO = 'ami-historique';
  const K_SUIVI = 'ami-suivi';
  const K_SAUVEGARDE = 'ami-derniere-sauvegarde';
  const VERSION = '1.6.2';
  const PAUSE_MS = 800;
  const MAX_DEMANDES = 1000; // garde-fou : 20 pages de 50
  const PAUSE_PJ_MS = 1500; // le serveur de la messagerie sature si les téléchargements s'enchaînent trop vite
  const HASH = '#atelier-messagerie';
  const HASH_SCAN = '#atelier-messagerie-scan';
  const SANS_GROUPE = '(sans groupe)';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const parse = (h) => new DOMParser().parseFromString(h, 'text/html');
  const txt = (el) => {
    if (!el) return '';
    const c = el.cloneNode(true);
    c.querySelectorAll('script,style').forEach((x) => x.remove());
    return c.textContent.replace(/\s+/g, ' ').trim();
  };
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
  const groupeDe = (p) => (p && p.groupe) || SANS_GROUPE;

  // ---------------------------------------------------------------------------
  // Données (stockage de l'extension, sur ce poste uniquement)
  // ---------------------------------------------------------------------------
  const lirePortefeuille = async () => (await ATM.getValue(K_PORTEFEUILLE, [])) || [];
  const lireResultats = async () => (await ATM.getValue(K_RESULTATS, null)) || { at: null, dossiers: {} };
  const lireOptions = async () => ({ telechargerLus: true, groupesScan: [], ...((await ATM.getValue(K_OPTIONS, null)) || {}) });
  const ecrireOptions = async (o) => set(K_OPTIONS, { ...(await lireOptions()), ...o });

  // Lignes « SIREN [séparateur] groupe » (collage Excel sur 2 colonnes, CSV, liste libre). Le groupe est facultatif.
  function lireLignes(texte) {
    const out = new Map();
    for (const brute of String(texte).split(/\r?\n/)) {
      const ligne = brute.replace(/(\d)[ . ](?=\d)/g, '$1');
      const m = ligne.match(/(?<!\d)(\d{9})(?!\d)/);
      if (!m) continue;
      const reste = ligne.replace(m[1], '').replace(/^[\s;,\t|"]+|[\s;,\t|"]+$/g, '').replace(/[\t;|]+/g, ' ').trim();
      out.set(m[1], reste || null);
    }
    return out; // siren → groupe (null = non précisé)
  }

  // ---------------------------------------------------------------------------
  // Dossier de destination (File System Access API ; handle gardé en IndexedDB du site)
  // ---------------------------------------------------------------------------
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('atelier-messagerie-impots', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idbGet(k) {
    const db = await idb();
    return new Promise((res) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); });
  }
  async function idbSet(k, v) {
    const db = await idb();
    return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); });
  }
  async function choisirDossier() {
    if (!window.showDirectoryPicker) throw new Error('Ce navigateur ne permet pas de choisir un dossier (Chrome ou Edge récents requis).');
    const h = await window.showDirectoryPicker({ id: 'atelier-messagerie', mode: 'readwrite', startIn: 'documents' });
    await idbSet('dest', h);
    return h;
  }
  // demander = true seulement lors d'un clic (Chrome exige une action de l'utilisateur pour redemander l'accès)
  async function dossierDest(demander) {
    const h = await idbGet('dest');
    if (!h) return null;
    let p = await h.queryPermission({ mode: 'readwrite' });
    if (p !== 'granted' && demander) p = await h.requestPermission({ mode: 'readwrite' });
    return p === 'granted' ? h : null;
  }
  const nomFichier = (s, max = 120) => String(s || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, max) || 'sans nom';
  const dateIso = (fr) => { const m = String(fr || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : 'date-inconnue'; };
  // Sous-dossier de la société : un dossier existant dont le nom contient le SIREN, sinon « Nom - SIREN » (créé si creer)
  async function sousDossier(dest, d, creer = true) {
    for await (const [nom, h] of dest.entries()) if (h.kind === 'directory' && nom.includes(d.siren)) return h;
    return creer ? dest.getDirectoryHandle(nomFichier(`${d.nom || 'Dossier'} - ${d.siren}`), { create: true }) : null;
  }
  // Fichiers déjà présents, rattachés à une demande par son n° dans le nom du fichier
  // → { numero: { pdf: nom du PDF de la conversation, pj: [noms des pièces jointes et accusés] } }
  async function indexerSousDossier(dir, numeros) {
    const idx = {};
    for await (const [nom, h] of dir.entries()) {
      if (h.kind !== 'file') continue;
      const num = (nom.match(/\d{6,12}/g) || []).find((n) => numeros.has(n));
      if (!num) continue;
      const e = (idx[num] = idx[num] || { pdf: null, pj: [] });
      const piece = / - PJ - /.test(nom) || /accus[ée] de r[ée]ception/i.test(nom);
      if (!piece && /\.pdf$/i.test(nom) && (!e.pdf || /^\d{4}-\d{2}-\d{2} - /.test(nom))) { if (e.pdf) e.pj.push(e.pdf); e.pdf = nom; }
      else e.pj.push(nom);
    }
    for (const e of Object.values(idx)) e.pj.sort((a, b) => a.localeCompare(b, 'fr'));
    return idx;
  }
  async function existe(dir, nom) {
    try { await dir.getFileHandle(nom); return true; } catch { return false; }
  }
  async function ecrire(dir, nom, donnees) {
    const fh = await dir.getFileHandle(nom, { create: true });
    const w = await fh.createWritable();
    await w.write(donnees);
    await w.close();
  }

  // ---------------------------------------------------------------------------
  // Historique, suivi par demande, sauvegarde des réglages (dossier « _Atelier » du dossier des messages)
  // ---------------------------------------------------------------------------
  const DOSSIER_ATELIER = '_Atelier';
  const FICHIER_REGLAGES = 'atelier-messagerie-reglages.json';
  const DUREE_HISTO = 365 * 86400000; // 12 mois
  const TYPES_HISTO = {
    scan: 'Scan',
    'scan-dossier': 'Scan d’une société',
    'telechargement-selection': 'Téléchargement de sélection',
    telechargement: 'Conversation enregistrée',
    'nouveau-non-lu': 'Nouveau message non lu',
    'devenu-lu': 'Message passé en lu',
    traite: 'Suivi (traité / commentaire)',
    erreur: 'Erreur',
    sauvegarde: 'Sauvegarde',
    restauration: 'Restauration',
    portefeuille: 'Portefeuille modifié',
  };
  const COLS_HISTO = ['Date', 'Type', 'SIREN', 'Dossier', 'N° demande', 'Objet', 'Détail'];
  const ligneHisto = (e) => [fmt(e.t), TYPES_HISTO[e.type] || e.type, e.siren || '', e.nom || '', e.numero || '', e.objet || '', e.detail || ''];
  const celluleCsv = (v) => { const s = String(v ?? ''); return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

  // Écritures en file (pas deux écritures simultanées du même fichier)
  let fileEcriture = Promise.resolve();
  const enFile = (fn) => (fileEcriture = fileEcriture.then(fn, fn).catch((e) => console.warn('[Atelier]', e)));

  let tamponJournal = [];
  let tJournal = null;
  async function journal(type, data = {}) {
    const e = { t: new Date().toISOString(), type, ...data };
    await enFile(async () => {
      const lim = Date.now() - DUREE_HISTO;
      const h = ((await ATM.getValue(K_HISTO, [])) || []).filter((x) => Date.parse(x.t) >= lim);
      h.push(e);
      await ATM.setValue(K_HISTO, h.slice(-20000));
    });
    tamponJournal.push(e);
    clearTimeout(tJournal);
    tJournal = setTimeout(() => enFile(ecrireJournalCsv), 2000);
  }
  async function dossierAtelier(dest) {
    return dest.getDirectoryHandle(DOSSIER_ATELIER, { create: true });
  }
  async function ecrireJournalCsv() {
    if (!tamponJournal.length) return;
    const dest = await dossierDest(false).catch(() => null);
    if (!dest) return; // gardé en mémoire, écrit à la prochaine occasion
    const lignes = tamponJournal;
    tamponJournal = [];
    const fh = await (await dossierAtelier(dest)).getFileHandle('historique.csv', { create: true });
    const taille = (await fh.getFile()).size;
    const w = await fh.createWritable({ keepExistingData: true });
    await w.seek(taille);
    await w.write((taille ? '' : '﻿' + COLS_HISTO.join(';') + '\r\n') + lignes.map((e) => ligneHisto(e).map(celluleCsv).join(';')).join('\r\n') + '\r\n');
    await w.close();
  }

  // Suivi par demande : { siren: { numero: { vu, lu, enr, traite, traiteLe, com } } }
  const lireSuivi = async () => (await ATM.getValue(K_SUIVI, {})) || {};

  // Sauvegarde des réglages : automatique (3 s après un changement) et manuelle
  const CLES_SAUVEGARDE = [K_PORTEFEUILLE, K_OPTIONS, K_TELECHARGES, K_SUIVI, K_HISTO];
  let tSauvegarde = null;
  function planifierSauvegarde() {
    clearTimeout(tSauvegarde);
    tSauvegarde = setTimeout(() => enFile(() => sauvegarder(false)), 3000);
  }
  async function set(k, v) {
    await ATM.setValue(k, v);
    if (CLES_SAUVEGARDE.includes(k)) planifierSauvegarde();
  }
  async function sauvegarder(manuel) {
    const dest = await dossierDest(!!manuel).catch(() => null);
    if (!dest) { if (manuel) throw new Error('Choisissez d’abord le dossier de téléchargement (onglet « Dossier »).'); return null; }
    const dir = await dossierAtelier(dest);
    const date = new Date().toISOString();
    const donnees = {};
    for (const k of CLES_SAUVEGARDE) donnees[k] = await ATM.getValue(k, null);
    const json = JSON.stringify({ application: 'atelier-messagerie-impots', module: VERSION, date, donnees }, null, 1);
    await ecrire(dir, FICHIER_REGLAGES, json);
    await ecrire(await dir.getDirectoryHandle('sauvegardes', { create: true }), `reglages-${date.slice(0, 10)}.json`, json);
    await ATM.setValue(K_SAUVEGARDE, date);
    return date;
  }
  async function lireSauvegardeDuDossier() {
    const dest = await dossierDest(true);
    if (!dest) throw new Error('Choisissez d’abord le dossier de téléchargement.');
    const f = await (await (await dossierAtelier(dest)).getFileHandle(FICHIER_REGLAGES)).getFile();
    return f.text();
  }
  async function restaurer(texte) {
    const s = JSON.parse(texte);
    if (!s || s.application !== 'atelier-messagerie-impots' || !s.donnees) throw new Error('Ce fichier n’est pas une sauvegarde de l’Atelier Messagerie.');
    for (const k of CLES_SAUVEGARDE) if (k in s.donnees && s.donnees[k] !== null) await ATM.setValue(k, s.donnees[k]);
    await journal('restauration', { detail: `sauvegarde du ${fmt(s.date)}` });
    return s;
  }

  // ---------------------------------------------------------------------------
  // Lecture du site
  // ---------------------------------------------------------------------------
  function estConnexion(h) {
    return /cfspro-idp\.impots\.gouv\.fr|Authentification des professionnels/.test(h) && /Mot de passe/.test(h);
  }
  async function lire(url) {
    const r = await fetch(url, { credentials: 'include' });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('Session expirée (HTTP ' + r.status + ')'), { fatal: true });
    if (r.status === 429 || r.status >= 500) throw new Error('Site momentanément indisponible (HTTP ' + r.status + ')');
    const h = await r.text();
    if (estConnexion(h)) throw Object.assign(new Error('Session expirée : reconnectez-vous à l’espace professionnel'), { fatal: true });
    return { h, url: r.url };
  }
  function tokenDuDom() {
    const a = document.querySelector('a[href*="token="]');
    return a ? new URL(a.href).searchParams.get('token') : '';
  }
  async function lireToken() {
    const { h } = await lire(BASE + '/mire/accueil.do');
    const m = h.match(/injectTokens\(\s*"token"\s*,\s*"([\w-]+)"/) || h.match(/[?&](?:amp;)?token=([\w-]{8,})/);
    if (!m) throw Object.assign(new Error('Jeton de session introuvable sur « Mes services »'), { fatal: true });
    if (!/idth=messagerie\.gaia2\.messagerie/.test(h)) throw Object.assign(new Error('Service « Messagerie » absent du menu (droits ?)'), { fatal: true });
    return m[1];
  }

  function nettoyerObjet(objet) {
    // L'infobulle reprend parfois le début tronqué (« … Professionne... ») avant le texte complet,
    // et se termine par le badge « nouveau » du site (repris à part dans nonLu)
    objet = objet.replace(/\s+nouveau$/i, '');
    const m = objet.match(/^(.{8,}?)(?:\.\.\.|…)\s+(.+)$/);
    return m && m[2].startsWith(m[1]) ? m[2] : objet;
  }
  function lireLigne(tr, doc) {
    const td = [...tr.querySelectorAll(':scope > td')];
    const c = (i) => txt(td[i]);
    let objet = c(1);
    const span = td[1] && td[1].querySelector('span[aria-describedby]');
    if (span) {
      const tip = doc.getElementById(span.getAttribute('aria-describedby'));
      if (tip && txt(tip)) objet = txt(tip);
    }
    return {
      numero: (c(0).match(/\d{5,}/) || [c(0)])[0],
      objet: nettoyerObjet(objet),
      service: nettoyerObjet(c(2)),
      canal: c(3),
      statut: c(4),
      dateCreation: c(5),
      dernierMessage: c(6),
      nonLu: tr.classList.contains('listeDemandeHeaderDmdWithUnreadMsg'),
    };
  }
  function lireDemandes(doc) {
    const grid = doc.getElementById('listeDemandesForm:listeDemandes');
    if (!grid) return null;
    return [...grid.querySelectorAll('tbody tr[data-rk]')].map((tr) => lireLigne(tr, doc));
  }

  // Sélectionne le dossier côté serveur et renvoie la page « Mes échanges »
  async function selectionner(token, siren) {
    const rech = await lire(`${BASE}/mire/afficherSelectionDossier.do?idth=${IDTH}&siren=${siren}&token=${encodeURIComponent(token)}`);
    const docR = parse(rech.h);
    const liens = [...docR.querySelectorAll('.fr-tile a[href*="dossierSelect"]')];
    const lien = liens.find((a) => (txt(a.closest('.fr-tile')) || '').includes(siren)) || (liens.length === 1 ? liens[0] : null);
    if (!lien) return { erreur: 'Dossier absent de l’espace professionnel (ou messagerie non habilitée)' };
    const nom = txt(lien);
    const cible = new URL(lien.getAttribute('href'), BASE + '/mire/');
    if (!cible.searchParams.get('token')) cible.searchParams.set('token', token);
    const idDossier = cible.searchParams.get('idDossier') || '';
    let page = await lire(cible.href);
    let doc = parse(page.h);
    if (!doc.getElementById('listeDemandesForm:listeDemandes')) {
      page = await lire(`${BASE}/mire/gestionAccesMessagerie.do?idth=${IDTH}`);
      doc = parse(page.h);
    }
    const affiche = (txt(doc.body).match(/SIREN\s*:\s*(\d{9})/) || [])[1];
    if (affiche !== siren) return { nom, idDossier, erreur: `Le site a affiché un autre dossier (${affiche || 'inconnu'}) : relancer le scan` };
    return { nom, idDossier, page, doc };
  }

  async function scannerDossier(token, siren) {
    const s = await selectionner(token, siren);
    if (s.erreur) return s;
    const demandes = lireDemandes(s.doc);
    if (!demandes) return { nom: s.nom, idDossier: s.idDossier, erreur: 'Tableau « Mes échanges » introuvable' };
    const cw = (s.page.h.match(/id:"listeDemandesForm:listeDemandes"[^]*?rowCount:\d+/) || [''])[0];
    const rowCount = parseInt((cw.match(/rowCount:(\d+)/) || [])[1] || '0', 10);
    const rows = parseInt((cw.match(/rows:(\d+)/) || [])[1] || '50', 10);
    let partiel = rowCount > demandes.length;
    if (partiel) {
      try { await pagesSuivantes(s.page, s.doc, rowCount, rows, demandes); } catch (e) { if (e.fatal) throw e; console.warn('[Atelier] pages suivantes', e); }
      partiel = rowCount > demandes.length;
    }
    return { nom: s.nom, idDossier: s.idDossier, demandes, total: rowCount || demandes.length, partiel };
  }

  // Pages suivantes du tableau « Mes échanges » : requête de pagination PrimeFaces rejouée (comme un clic sur « page suivante »)
  async function pagesSuivantes(page, doc, rowCount, rows, demandes) {
    const form = doc.getElementById('listeDemandesForm');
    if (!form) return;
    const T = 'listeDemandesForm:listeDemandes';
    const action = new URL(form.getAttribute('action'), page.url).href;
    const vu = new Set(demandes.map((x) => x.numero));
    let vs = null;
    for (let first = demandes.length; first < rowCount && first < MAX_DEMANDES; first += rows) {
      const fd = new URLSearchParams(new FormData(form));
      const p = { 'javax.faces.partial.ajax': 'true', 'javax.faces.source': T, 'javax.faces.partial.execute': T, 'javax.faces.partial.render': T,
        'javax.faces.behavior.event': 'page', 'javax.faces.partial.event': 'page', [T + '_pagination']: 'true', [T + '_first']: String(first),
        [T + '_rows']: String(rows), [T + '_skipChildren']: 'true', [T + '_encodeFeature']: 'true' };
      for (const k in p) fd.set(k, p[k]);
      if (vs) fd.set('javax.faces.ViewState', vs);
      const r = await fetch(action, { method: 'POST', credentials: 'include', body: fd.toString(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'Faces-Request': 'partial/ajax', 'X-Requested-With': 'XMLHttpRequest' } });
      if (!r.ok) throw new Error('pagination HTTP ' + r.status);
      const x = await r.text();
      if (estConnexion(x)) throw Object.assign(new Error('Session expirée : reconnectez-vous à l’espace professionnel'), { fatal: true });
      const xml = new DOMParser().parseFromString(x, 'text/xml');
      const maj = [...xml.querySelectorAll('update')];
      const nv = maj.find((u) => /javax\.faces\.ViewState/.test(u.getAttribute('id') || ''));
      if (nv) vs = nv.textContent;
      const u = maj.find((e) => e.getAttribute('id') === T);
      if (!u) return;
      const frag = parse('<table><tbody>' + u.textContent + '</tbody></table>');
      const lignes = [...frag.querySelectorAll('tr[data-rk]')].map((tr) => lireLigne(tr, frag)).filter((l) => !vu.has(l.numero));
      if (!lignes.length) return;
      lignes.forEach((l) => vu.add(l.numero));
      demandes.push(...lignes);
      await sleep(300);
    }
  }

  // ---------------------------------------------------------------------------
  // Téléchargement des conversations (cadre caché sur « Mes échanges » du dossier en cours)
  // ---------------------------------------------------------------------------
  async function ouvrirCadre(siren) {
    document.getElementById('ami-cadre')?.remove();
    const f = document.createElement('iframe');
    f.id = 'ami-cadre';
    f.style.cssText = 'position:fixed;left:-4000px;top:0;width:1200px;height:900px;visibility:hidden';
    f.src = `${BASE}/mire/gestionAccesMessagerie.do?idth=${IDTH}`;
    document.body.appendChild(f);
    await new Promise((res, rej) => { f.onload = res; setTimeout(() => rej(new Error('Délai dépassé au chargement de « Mes échanges »')), 30000); });
    const doc = f.contentDocument;
    const affiche = (txt(doc && doc.body).match(/SIREN\s*:\s*(\d{9})/) || [])[1];
    if (affiche !== siren) { f.remove(); throw new Error(`Le site a affiché un autre dossier (${affiche || 'inconnu'})`); }
    return f;
  }
  const AGENT_TEL = /^0\d(?:[\s.]?\d{2}){4}$/;
  function lireMessages(contenu) {
    return [...contenu.querySelectorAll('.detailMessageListeDemande')].map((panel) => {
      const admin = panel.classList.contains('detailMessageListeDemandeLeft');
      const lignes = panel.querySelectorAll('.ui-panel-titlebar .ui-grid-row');
      let de = '', label = '', date = '', a = '';
      if (lignes[0]) {
        const c = lignes[0].querySelectorAll(':scope > div');
        de = c[0] ? c[0].innerText.replace(/^De\s*:\s*/, '').trim() : '';
        label = c[1] ? c[1].innerText.trim() : '';
        date = c[2] ? c[2].innerText.trim() : '';
      }
      if (lignes[1]) {
        const c2 = lignes[1].querySelectorAll(':scope > div');
        a = c2[0] ? c2[0].innerText.replace(/^A\s*:\s*/, '').trim() : '';
      }
      const corpsEl = panel.querySelector('.ui-panel-content');
      let corps = corpsEl ? corpsEl.innerText.trim() : '';
      let agent = null;
      if (admin) {
        const l = corps.split('\n').map((x) => x.trim()).filter(Boolean);
        if (l.length >= 2 && AGENT_TEL.test(l[l.length - 1]) && l[l.length - 2].length < 60 && !/[.,;:]$/.test(l[l.length - 2])) {
          agent = { nom: l[l.length - 2], tel: l[l.length - 1] };
          corps = l.slice(0, -2).join('\n');
        }
      }
      corps = corps.split('\n').map((x) => x.trim()).filter((x, i, t) => !(x === '' && t[i - 1] === '')).join('\n');
      const pj = [...panel.querySelectorAll('a[id$=":downloadFile"]')].map((el) => ({ id: el.id, nom: el.innerText.trim() }));
      const ar = panel.querySelector('a[id$=":getARFile"]');
      return { admin, de, a, label, date, agent, corps, pj, ar: ar ? ar.id : null };
    });
  }
  // jsPDF (module « jspdf ») : polices standard en WinAnsi, on remplace les caractères hors de ce jeu
  const pdfTxt = (s) => String(s || '').replace(/[’‘]/g, "'").replace(/[“”«»]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/ /g, ' ').replace(/[^\x09\x0a\x0d\x20-\x7e -ÿ€]/g, '');
  function construirePdf(d, dem, messages) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 14, CW = W - 2 * M;
    let y = M;
    const saut = (h) => { if (y + h > H - M) { doc.addPage(); y = M; } };
    doc.setFillColor(0, 0, 145); doc.rect(0, 0, W, 22, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    doc.text(pdfTxt('Messagerie impots.gouv.fr - demande n° ' + dem.numero), M, 10);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    doc.text(pdfTxt(`${d.nom} - SIREN ${d.siren}`), M, 16);
    y = 30;
    doc.setTextColor(20, 20, 20);
    const meta = [['Objet', dem.objet], ['Service', dem.service], ['Canal', dem.canal], ['Statut', dem.statut], ['Créée le', dem.dateCreation], ['Dernier message le', dem.dernierMessage], ['Exporté le', new Date().toLocaleString('fr-FR')]];
    const agents = [...new Map(messages.filter((m) => m.agent).map((m) => [m.agent.nom, m.agent])).values()];
    if (agents.length) meta.push(['Interlocuteur(s)', agents.map((g) => `${g.nom} (${g.tel})`).join(', ')]);
    doc.setFontSize(9);
    for (const [k, v] of meta) {
      const l = doc.splitTextToSize(pdfTxt(v), CW - 40);
      saut(l.length * 4.4 + 1);
      doc.setFont('helvetica', 'bold'); doc.text(pdfTxt(k), M, y);
      doc.setFont('helvetica', 'normal'); doc.text(l, M + 40, y);
      y += l.length * 4.4 + 1;
    }
    y += 4;
    for (const m of messages) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
      const lignes = doc.splitTextToSize(pdfTxt(m.corps), CW - 8);
      const pjs = [...m.pj.map((p) => p.nom), ...(m.ar ? ['Accusé de réception'] : [])];
      saut(Math.min(7 + 6 + lignes.length * 4.6, 60));
      const y0 = y;
      doc.setFillColor(m.admin ? 230 : 238, m.admin ? 230 : 238, m.admin ? 247 : 238);
      doc.rect(M, y, CW, 7, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(50, 50, 50);
      doc.text(pdfTxt('De : ' + m.de + (m.a ? '   ->   A : ' + m.a : '')).slice(0, 110), M + 3, y + 4.5);
      doc.text(pdfTxt(m.date), W - M - 3, y + 4.5, { align: 'right' });
      y += 9;
      if (m.label) { doc.setFont('helvetica', 'italic'); doc.setFontSize(8); doc.setTextColor(100, 100, 100); doc.text(pdfTxt(m.label), M + 3, y); y += 5; }
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(20, 20, 20);
      for (const l of lignes) { saut(5); doc.text(l, M + 3, y); y += 4.6; }
      if (pjs.length) {
        doc.setFontSize(8); doc.setTextColor(60, 60, 60);
        for (const l of doc.splitTextToSize(pdfTxt('[Pièce(s) jointe(s)] ' + pjs.join(', ')), CW - 8)) { saut(5); doc.text(l, M + 3, y); y += 4.2; }
      }
      if (y > y0) { doc.setDrawColor(180, 180, 210); doc.setLineWidth(0.3); doc.rect(M, y0, CW, y - y0 + 1); }
      y += 6;
    }
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(130, 130, 130); doc.text(`Page ${i}/${n}`, W - M, H - 6, { align: 'right' }); }
    return doc.output('arraybuffer');
  }
  async function recupererFichier(cadre, idLien) {
    const fdoc = cadre.contentDocument;
    const form = fdoc.getElementById('listeDemandesForm');
    const corps = new URLSearchParams(new FormData(form));
    corps.append(idLien, idLien);
    const r = await fetch(form.action, { method: 'POST', body: corps, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, credentials: 'include' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const type = r.headers.get('content-type') || '';
    if (/text\/html/.test(type)) throw new Error('le site a renvoyé une page au lieu du fichier');
    const disp = r.headers.get('content-disposition') || '';
    const m = disp.match(/filename\*=UTF-8''([^;]+)/i) || disp.match(/filename="?([^";]+)"?/i);
    let nom = m ? m[1] : '';
    try { nom = decodeURIComponent(nom); } catch { /* nom brut */ }
    return { donnees: await r.arrayBuffer(), nom };
  }
  // Déplie la ligne de la demande dans le cadre et enregistre PDF + pièces jointes. autoriserNonLu : seulement sur demande explicite.
  async function trouverLigne(cadre, numero) {
    const cherche = () => [...cadre.contentDocument.querySelectorAll('tr[data-rk]')].find((tr) => (txt(tr.querySelector('td')) || '').includes(numero));
    let ligne = cherche();
    if (ligne) return ligne;
    const w = cadre.contentWindow;
    let wid = null;
    try { wid = w.PF && w.PF('listeDemandesUsager'); } catch { wid = null; }
    const pag = wid && (wid.getPaginator ? wid.getPaginator() : wid.paginator);
    if (!pag) return null;
    const nbPages = pag.cfg && pag.cfg.pageCount ? pag.cfg.pageCount : Math.ceil((pag.cfg.rowCount || 0) / (pag.cfg.rows || 50));
    for (let p = 1; p < nbPages; p++) {
      const premier = cadre.contentDocument.querySelector('tr[data-rk]');
      pag.setPage(p);
      const t0 = Date.now();
      while (cadre.contentDocument.querySelector('tr[data-rk]') === premier) {
        if (Date.now() - t0 > 15000) return null;
        await sleep(200);
      }
      await sleep(300);
      ligne = cherche();
      if (ligne) return ligne;
    }
    return null;
  }

  async function telechargerConversation(cadre, dest, d, dem, autoriserNonLu, onEtape) {
    const ligne = await trouverLigne(cadre, dem.numero);
    if (!ligne) throw new Error('demande ' + dem.numero + ' introuvable dans « Mes échanges »');
    if (ligne.classList.contains('listeDemandeHeaderDmdWithUnreadMsg') && !autoriserNonLu) throw new Error('demande ' + dem.numero + ' non lue : non ouverte');
    const suivante = () => ligne.nextElementSibling && ligne.nextElementSibling.classList.contains('ui-expanded-row-content') ? ligne.nextElementSibling : null;
    if (!suivante()) {
      const lien = ligne.querySelector('a[title*="ouvrir" i]') || ligne.querySelector('a[id$="_toggler"]') || ligne.querySelector('a');
      const form = lien && lien.closest('form');
      if (form && form.target) form.target = '';
      lien.click();
      const t0 = Date.now();
      while (!suivante()) {
        if (Date.now() - t0 > 15000) throw new Error('la demande ' + dem.numero + ' ne s’ouvre pas');
        await sleep(200);
      }
      await sleep(300);
    }
    const messages = lireMessages(suivante());
    const dir = await sousDossier(dest, d);
    const base = nomFichier(`${dateIso(dem.dateCreation)} - ${dem.numero} - ${dem.objet}`, 150);
    await ecrire(dir, base + '.pdf', construirePdf(d, dem, messages));
    let nbPj = 0, erreursPj = 0;
    const fichiers = [];
    messages.forEach((m, i) => {
      m.pj.forEach((p) => fichiers.push({ id: p.id, nom: p.nom }));
      if (m.ar) fichiers.push({ id: m.ar, nom: `Accusé de réception ${i + 1}.pdf`, ar: true });
    });
    for (const f of fichiers) {
      const nom = nomFichier(`${dateIso(dem.dateCreation)} - ${dem.numero} - ${f.ar ? '' : 'PJ - '}${f.nom}`, 180);
      if (await existe(dir, nom)) continue;
      onEtape && onEtape('pièce jointe ' + f.nom);
      try {
        const r = await recupererFichier(cadre, f.id);
        await ecrire(dir, nom, r.donnees);
        nbPj++;
      } catch (e) {
        erreursPj++;
        console.warn('[Atelier] pièce jointe', f.nom, e);
      }
      await sleep(PAUSE_PJ_MS);
    }
    return { nbPj, erreursPj };
  }

  // ---------------------------------------------------------------------------
  // Scan (portefeuille entier ou groupes choisis)
  // ---------------------------------------------------------------------------
  const SCAN = { running: false, stop: false, fait: 0, total: 0, courant: '', telecharges: 0, erreursTel: 0 };

  // selection : { sirens: [...], inclureNonLus } → relit ces dossiers et enregistre leurs conversations (bouton
  // « Télécharger la sélection ») ; sans selection : scan des groupes cochés.
  async function lancerScan(onProgress, selection = null) {
    if (SCAN.running) return;
    const portefeuille = await lirePortefeuille();
    if (!portefeuille.length) throw new Error('Portefeuille vide : ajoutez des SIREN.');
    const opts = await lireOptions();
    const groupes = new Set(selection ? [] : opts.groupesScan || []);
    const cibles = selection ? portefeuille.filter((p) => selection.sirens.includes(p.siren)) : groupes.size ? portefeuille.filter((p) => groupes.has(groupeDe(p))) : portefeuille;
    if (!cibles.length) throw new Error(selection ? 'Aucun dossier sélectionné.' : 'Aucune société dans les groupes cochés.');
    const inclureNonLus = !!(selection && selection.inclureNonLus);
    // Dossier de destination : obtenu ici, pendant le clic (Chrome peut redemander l'autorisation)
    let dest = null;
    const exigeDest = !!selection && selection.type !== 'scan-dossier';
    if (opts.telechargerLus || exigeDest) dest = await dossierDest(true);
    if (exigeDest && !dest) throw new Error('Choisissez d’abord le dossier de destination (section « Téléchargement des conversations »).');
    Object.assign(SCAN, { running: true, stop: false, fait: 0, total: cibles.length, courant: '', telecharges: 0, erreursTel: 0 });
    const debut = Date.now();
    const precedent = await lireResultats();
    const dejaTel = (await ATM.getValue(K_TELECHARGES, {})) || {};
    const suivi = await lireSuivi();
    const typeScan = selection ? selection.type || 'telechargement-selection' : 'scan';
    let nbNouveaux = 0;
    const res = { at: new Date().toISOString(), enCours: true, dossiers: {}, groupes: [...groupes] };
    let fatal = null;
    try {
      const token = await lireToken();
      for (const d of cibles) {
        if (SCAN.stop) break;
        SCAN.courant = d.nom || d.siren;
        onProgress();
        const avant = precedent.dossiers[d.siren] || {};
        const dejaNonLus = new Set((avant.demandes || []).filter((x) => x.nonLu).map((x) => x.numero));
        let r;
        try {
          r = await scannerDossier(token, d.siren);
        } catch (e) {
          if (e.fatal) { fatal = e; break; }
          await sleep(3000);
          try { r = await scannerDossier(token, d.siren); } catch (e2) { if (e2.fatal) { fatal = e2; break; } r = { erreur: e2.message }; }
        }
        const demandes = (r.demandes || []).map((x) => ({ ...x, nouveau: x.nonLu && !dejaNonLus.has(x.numero) && !!avant.lu }));
        const nomFiche = r.nom || d.nom || avant.nom || '';
        if (r.erreur) await journal('erreur', { siren: d.siren, nom: nomFiche, detail: r.erreur });
        else {
          // Suivi : première vue, passage de non lu à lu
          const sv = (suivi[d.siren] = suivi[d.siren] || {});
          const maintenant = new Date().toISOString();
          for (const x of demandes) {
            const e = (sv[x.numero] = sv[x.numero] || {});
            if (!e.vu) {
              e.vu = maintenant;
              if (x.nonLu && avant.lu) { nbNouveaux++; await journal('nouveau-non-lu', { siren: d.siren, nom: nomFiche, numero: x.numero, objet: x.objet, detail: `${x.service} · dernier message le ${x.dernierMessage}` }); }
            } else if (x.nouveau) {
              nbNouveaux++;
              await journal('nouveau-non-lu', { siren: d.siren, nom: nomFiche, numero: x.numero, objet: x.objet, detail: `nouvelle réponse · dernier message le ${x.dernierMessage}` });
            }
            if (!x.nonLu && dejaNonLus.has(x.numero)) { e.lu = maintenant; await journal('devenu-lu', { siren: d.siren, nom: nomFiche, numero: x.numero, objet: x.objet }); }
          }
        }
        const fiche = {
          siren: d.siren,
          nom: r.nom || d.nom || avant.nom || '',
          groupe: d.groupe || '',
          idDossier: r.idDossier || avant.idDossier || '',
          lu: r.erreur ? avant.lu || null : new Date().toISOString(),
          erreur: r.erreur || null,
          total: r.total || 0,
          partiel: !!r.partiel,
          nonLus: demandes.filter((x) => x.nonLu).length,
          demandes: r.erreur ? avant.demandes || [] : demandes,
        };
        // Conversations lues nouvelles ou modifiées depuis le dernier téléchargement
        if (dest && !r.erreur) {
          const tel = (dejaTel[d.siren] = dejaTel[d.siren] || {});
          const dejaLa = (x) => tel[x.numero] === x.dernierMessage || (!tel[x.numero] && !!(((UI.index[d.siren] || {})[x.numero] || {}).pdf));
          const aTel = demandes.filter((x) => (!x.nonLu || inclureNonLus) && !dejaLa(x));
          if (aTel.length) {
            let cadre = null;
            try {
              cadre = await ouvrirCadre(d.siren);
              for (const x of aTel) {
                if (SCAN.stop) break;
                SCAN.courant = `${fiche.nom} · conversation ${x.numero}`;
                onProgress();
                try {
                  const rt = await telechargerConversation(cadre, dest, fiche, x, inclureNonLus, (e) => { SCAN.courant = `${fiche.nom} · ${e}`; onProgress(); });
                  tel[x.numero] = x.dernierMessage;
                  const e = ((suivi[d.siren] = suivi[d.siren] || {})[x.numero] = (suivi[d.siren] || {})[x.numero] || {});
                  e.enr = new Date().toISOString();
                  if (x.nonLu) { x.nonLu = false; x.nouveau = false; e.lu = e.enr; fiche.nonLus = demandes.filter((y) => y.nonLu).length; }
                  await journal('telechargement', { siren: d.siren, nom: fiche.nom, numero: x.numero, objet: x.objet, detail: `PDF${rt.nbPj ? ` + ${rt.nbPj} fichier(s)` : ''}${rt.erreursPj ? ` · ${rt.erreursPj} pièce(s) jointe(s) en erreur` : ''}` });
                  SCAN.telecharges++;
                  await set(K_TELECHARGES, dejaTel);
                } catch (e) {
                  SCAN.erreursTel++;
                  fiche.erreurTel = e.message;
                  await journal('erreur', { siren: d.siren, nom: fiche.nom, numero: x.numero, objet: x.objet, detail: 'téléchargement : ' + e.message });
                }
              }
            } catch (e) {
              SCAN.erreursTel++;
              fiche.erreurTel = e.message;
              await journal('erreur', { siren: d.siren, nom: fiche.nom, detail: 'téléchargement : ' + e.message });
            } finally {
              cadre && cadre.remove();
            }
          }
        }
        res.dossiers[d.siren] = fiche;
        if (r.nom && r.nom !== d.nom) d.nom = r.nom;
        SCAN.fait++;
        await set(K_RESULTATS, res);
        await set(K_SUIVI, suivi);
        onProgress();
        await sleep(PAUSE_MS);
      }
    } catch (e) {
      fatal = e;
    } finally {
      // Sociétés non scannées cette fois (autres groupes, arrêt, session expirée) : on garde leur dernier résultat
      for (const d of portefeuille) if (!res.dossiers[d.siren] && precedent.dossiers[d.siren]) res.dossiers[d.siren] = { ...precedent.dossiers[d.siren], groupe: d.groupe || '', ancien: selection ? !!precedent.dossiers[d.siren].ancien : true };
      res.enCours = false;
      res.duree = Date.now() - debut;
      res.scannes = SCAN.fait;
      res.telecharges = SCAN.telecharges;
      res.erreursTel = SCAN.erreursTel;
      res.sansDossierDest = !!opts.telechargerLus && !dest;
      res.interrompu = SCAN.stop ? 'Scan arrêté' : fatal ? fatal.message : null;
      await set(K_RESULTATS, res);
      await set(K_PORTEFEUILLE, portefeuille); // noms complétés
      await set(K_SUIVI, suivi);
      const vus0 = cibles.map((p) => res.dossiers[p.siren]).filter(Boolean);
      await journal(typeScan, {
        siren: cibles.length === 1 ? cibles[0].siren : '',
        nom: cibles.length === 1 ? (res.dossiers[cibles[0].siren] || {}).nom || cibles[0].nom || '' : res.groupes && res.groupes.length ? 'Groupes : ' + res.groupes.join(', ') : selection ? `${cibles.length} dossier(s) sélectionné(s)` : 'Tout le portefeuille',
        detail: `${SCAN.fait}/${cibles.length} dossier(s) · ${vus0.reduce((n, x) => n + (x.nonLus || 0), 0)} non lu(s) · ${nbNouveaux} nouveau(x) · ${SCAN.telecharges} enregistrée(s)${SCAN.erreursTel ? ` · ${SCAN.erreursTel} erreur(s)` : ''} · ${Math.round(res.duree / 1000)} s${res.interrompu ? ' · interrompu : ' + res.interrompu : ''}`,
      });
      planifierSauvegarde();
      SCAN.running = false;
      SCAN.courant = '';
      onProgress();
    }
    const vus = cibles.map((p) => res.dossiers[p.siren]).filter(Boolean);
    const nonLus = vus.reduce((n, x) => n + (x.nonLus || 0), 0);
    const avec = vus.filter((x) => x.nonLus > 0).length;
    ATM.chrome('notifications.create', {
      title: 'Messagerie impots.gouv',
      message: res.interrompu
        ? `Scan interrompu : ${res.interrompu}`
        : (nonLus ? `${nonLus} demande(s) avec message non lu dans ${avec} dossier(s).` : 'Aucun message non lu.') + (res.telecharges ? ` ${res.telecharges} conversation(s) enregistrée(s).` : ''),
    }).catch(() => {});
    return res;
  }

  // Téléchargement d'une conversation sur demande (une conversation non lue sera marquée comme lue par le site)
  async function telechargerDemande(siren, numero) {
    const dest = await dossierDest(true);
    if (!dest) throw new Error('Choisissez d’abord le dossier de destination (section « Téléchargement »).');
    const token = await lireToken();
    const s = await selectionner(token, siren);
    if (s.erreur) throw new Error(s.erreur);
    const res = await lireResultats();
    const fiche = res.dossiers[siren] || { siren, nom: s.nom };
    fiche.nom = fiche.nom || s.nom;
    const dem = (lireDemandes(s.doc) || []).find((x) => x.numero === numero) || (fiche.demandes || []).find((x) => x.numero === numero);
    if (!dem) throw new Error('Demande ' + numero + ' introuvable');
    const cadre = await ouvrirCadre(siren);
    try {
      const r = await telechargerConversation(cadre, dest, fiche, dem, true);
      // la demande est maintenant lue : mise à jour du tableau de bord et du suivi des téléchargements
      const tel = (await ATM.getValue(K_TELECHARGES, {})) || {};
      (tel[siren] = tel[siren] || {})[numero] = dem.dernierMessage;
      await set(K_TELECHARGES, tel);
      const suivi = await lireSuivi();
      const e = ((suivi[siren] = suivi[siren] || {})[numero] = suivi[siren][numero] || {});
      e.enr = new Date().toISOString();
      if (dem.nonLu || ((fiche.demandes || []).find((y) => y.numero === numero) || {}).nonLu) e.lu = e.enr;
      await set(K_SUIVI, suivi);
      await journal('telechargement', { siren, nom: fiche.nom, numero, objet: dem.objet, detail: `sur demande · PDF${r.nbPj ? ` + ${r.nbPj} fichier(s)` : ''}` });
      const x = (fiche.demandes || []).find((y) => y.numero === numero);
      if (x) { x.nonLu = false; x.nouveau = false; }
      fiche.nonLus = (fiche.demandes || []).filter((y) => y.nonLu).length;
      res.dossiers[siren] = fiche;
      await set(K_RESULTATS, res);
      return r;
    } finally {
      cadre.remove();
    }
  }

  // ---------------------------------------------------------------------------
  // Export CSV (séparateur ; et BOM UTF-8 pour Excel)
  // ---------------------------------------------------------------------------
  function exporterCsv(res, portefeuille, mode) {
    const cell = (v) => {
      const s = String(v ?? '');
      return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const token = tokenDuDom();
    const tel = UI.tel || {};
    let lignes;
    if (mode === 'synthese') {
      lignes = [['Date du scan', 'Groupe', 'SIREN', 'Dossier', 'Non lus', 'Lus', 'Total', 'Dernier message le', 'Conversations enregistrées', 'Erreur', 'Lien messagerie']];
      for (const p of portefeuille) {
        const d = res.dossiers[p.siren] || { siren: p.siren, nom: p.nom, demandes: [] };
        const c = compter(d);
        lignes.push([fmt(d.lu), p.groupe || '', p.siren, d.nom || p.nom || '', c.nonLus, c.lus, c.total, c.dernier, c.enregistres, [d.erreur, d.erreurTel].filter(Boolean).join(' / '), lienDossier(d, token)]);
      }
    } else {
      const seulementNonLus = mode === 'nonlus';
      lignes = [['Date du scan', 'Groupe', 'SIREN', 'Dossier', 'N° demande', 'Objet', 'Service', 'Canal', 'Statut', 'Date création', 'Dernier message le', 'Non lu', 'Nouveau depuis le scan précédent', 'Conversation enregistrée', 'Fichier PDF', 'Vue le', 'Lue le', 'Enregistrée le', 'Traitée', 'Traitée le', 'Commentaire', 'Lien messagerie']];
      for (const p of portefeuille) {
        const d = res.dossiers[p.siren];
        if (!d) continue;
        const g = p.groupe || '';
        const lien = lienDossier(d, token);
        const idx = (UI.index[p.siren] || {});
        const dem = (d.demandes || []).filter((x) => !seulementNonLus || x.nonLu);
        if (!dem.length && !seulementNonLus) lignes.push([fmt(d.lu), g, d.siren, d.nom, '', d.erreur ? 'ERREUR : ' + d.erreur : '(aucune demande)', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', lien]);
        for (const x of dem) {
          const f = idx[x.numero];
          const ok = (f && f.pdf) || (tel[p.siren] || {})[x.numero];
          const sv = ((UI.suivi || {})[p.siren] || {})[x.numero] || {};
          lignes.push([fmt(d.lu), g, d.siren, d.nom, x.numero, x.objet, nettoyerObjet(x.service || ''), x.canal, statutDe(x), x.dateCreation, x.dernierMessage, x.nonLu ? 'oui' : 'non', x.nouveau ? 'oui' : '', ok ? 'oui' : 'non', f && f.pdf ? f.pdf : '', fmt(sv.vu), fmt(sv.lu), fmt(sv.enr), traiteDe(sv, x) ? 'oui' : '', fmt(sv.traiteLe), sv.com || '', lien]);
        }
      }
    }
    const csv = '﻿' + lignes.map((l) => l.map(cell).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `messagerie-impots-${new Date().toISOString().slice(0, 10)}${mode === 'nonlus' ? '-non-lus' : mode === 'synthese' ? '-par-dossier' : ''}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // Lien vers « Mes échanges » du dossier (jeton de la session en cours, lu dans la page)
  function lienDossier(d, token) {
    token = token || tokenDuDom();
    if (d.idDossier) return `${BASE}/mire/dossierSelect.do?idth=${IDTH}&idDossier=${encodeURIComponent(d.idDossier)}&token=${encodeURIComponent(token)}`;
    return `${BASE}/mire/afficherSelectionDossier.do?idth=${IDTH}&siren=${d.siren}&token=${encodeURIComponent(token)}`;
  }

  // ---------------------------------------------------------------------------
  // Interface
  // ---------------------------------------------------------------------------
  const CSS = `
  #ami-root{position:fixed;inset:0;z-index:2147483000;background:#f6f6f6;overflow:auto;font:14px/1.45 Marianne,system-ui,"Segoe UI",Arial,sans-serif;color:#161616}
  #ami-root *{box-sizing:border-box}
  #ami-root .ami-top{position:sticky;top:0;background:#000091;color:#fff;padding:12px 24px;display:flex;align-items:center;gap:16px;z-index:2}
  #ami-root .ami-top h1{font-size:18px;margin:0;flex:1;color:#fff}
  #ami-root .ami-wrap{max-width:1280px;margin:0 auto;padding:20px 24px 60px}
  #ami-root .ami-card{background:#fff;border:1px solid #ddd;border-radius:8px;padding:16px;margin-bottom:16px}
  #ami-root h2{font-size:16px;margin:0 0 10px}
  #ami-root button{font:inherit;border:1px solid #000091;background:#fff;color:#000091;border-radius:4px;padding:6px 12px;cursor:pointer}
  #ami-root button.pri{background:#000091;color:#fff}
  #ami-root button.sm{padding:2px 8px;font-size:12px}
  #ami-root button:disabled{opacity:.5;cursor:default}
  #ami-root .ami-top button{border-color:#fff;background:transparent;color:#fff}
  #ami-root .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  #ami-root .muted{color:#666}
  #ami-root .kpis{display:flex;gap:12px;flex-wrap:wrap}
  #ami-root .kpi{flex:1;min-width:160px;background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px 16px}
  #ami-root .kpi b{display:block;font-size:26px}
  #ami-root .kpi.alert b{color:#c9191e}
  #ami-root table{width:100%;border-collapse:collapse;background:#fff}
  #ami-root th,#ami-root td{padding:7px 9px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}
  #ami-root th{background:#f0f0f5;position:sticky;top:52px;font-weight:600;cursor:pointer;white-space:nowrap}
  #ami-root tr.unread>td{font-weight:700}
  #ami-root .pill{display:inline-block;border-radius:10px;padding:0 8px;font-size:12px;font-weight:700;background:#eee}
  #ami-root .pill.red{background:#c9191e;color:#fff}
  #ami-root .pill.new{background:#18753c;color:#fff}
  #ami-root .pill.warn{background:#fc5d00;color:#fff}
  #ami-root .pill.grp{background:#e3e3fd;color:#000091;font-weight:600}
  #ami-root .dem{margin:2px 0;font-weight:700}
  #ami-root .dem span{font-weight:400}
  #ami-root textarea{width:100%;min-height:90px;font:13px Consolas,monospace;padding:8px;border:1px solid #ccc;border-radius:4px}
  #ami-root input[type=search],#ami-root input.grp,#ami-root select{padding:5px 8px;border:1px solid #ccc;border-radius:4px;font:inherit}
  #ami-root input[type=search]{min-width:240px}
  #ami-root .bar{height:6px;background:#e5e5f4;border-radius:3px;overflow:hidden;margin-top:8px}
  #ami-root .bar i{display:block;height:100%;background:#000091;transition:width .3s}
  #ami-root .err{color:#c9191e}
  #ami-root .ok{color:#18753c}
  #ami-root details summary{cursor:pointer;font-weight:600}
  #ami-root .chips label{border:1px solid #ccc;border-radius:14px;padding:2px 10px;cursor:pointer;white-space:nowrap}
  #ami-root .chips label.on{background:#000091;color:#fff;border-color:#000091}
  #ami-root .chips input{display:none}
  #ami-root table.main>tbody>tr.dos{cursor:pointer}
  #ami-root table.main>tbody>tr.dos:hover>td{background:#f5f5fe}
  #ami-root table.main>tbody>tr.dos.open>td{background:#eef0ff;border-bottom-color:#eef0ff}
  #ami-root th.ck,#ami-root td.ck{width:26px}
  #ami-root tr.dos.selr>td{background:#e8f4ec}
  #ami-root .selbar{background:#f6f6fb;border:1px solid #e3e3fd;border-radius:6px;padding:6px 10px;margin-bottom:10px}
  #ami-root td.car{width:18px;color:#000091;font-weight:700}
  #ami-root th.num,#ami-root td.num{text-align:right}
  #ami-root th.tri{color:#000091}
  #ami-root tr.sub>td{background:#eef0ff;padding-top:0}
  #ami-root table.dems{background:#fff;border:1px solid #dcdcf5;border-radius:6px;margin:4px 0 8px}
  #ami-root table.dems th{position:static;background:#f6f6fb;font-size:12px;cursor:default}
  #ami-root table.dems td{font-size:13px}
  #ami-root td.fich{min-width:180px}
  #ami-root td.fich button{margin:0 4px 4px 0}
  #ami-root .pjs{display:flex;flex-direction:column;gap:2px;margin:2px 0 4px}
  #ami-root .pjs a{color:#000091;font-size:12px;font-weight:400;text-decoration:none;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #ami-root .pjs a:hover{text-decoration:underline}
  #ami-root .chips input[type=search]{min-width:380px}
  #ami-root .suivi{font-size:11px;color:#666;font-weight:400;margin-top:3px;line-height:1.3}
  #ami-root td.trt{min-width:170px;font-weight:400}
  #ami-root td.trt label{white-space:nowrap;cursor:pointer}
  #ami-root input.com{width:100%;margin-top:4px;padding:3px 6px;border:1px solid #ccc;border-radius:4px;font:12px inherit}
  #ami-root table.dems tr.traite>td{background:#f3faf5}
  #ami-param-ov{position:fixed;inset:0;background:rgba(0,0,30,.45);z-index:5;display:flex;align-items:flex-start;justify-content:center;padding:16px 20px;overflow:auto}
  #ami-root .ami-modal{background:#fff;border-radius:10px;width:min(1100px,100%);height:calc(100vh - 32px);display:flex;flex-direction:column;box-shadow:0 10px 40px rgba(0,0,0,.35)}
  #ami-root .ami-mhead{display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #eee}
  #ami-root .ami-mhead h2{margin:0}
  #ami-root .ami-tabs{display:flex;gap:4px;padding:10px 20px 0;border-bottom:1px solid #ddd;flex-wrap:wrap}
  #ami-root .ami-tabs button{border:1px solid #ddd;border-bottom:0;border-radius:6px 6px 0 0;background:#f6f6f6;color:#333}
  #ami-root .ami-tabs button.on{background:#000091;color:#fff;border-color:#000091}
  #ami-root .ami-mbody{padding:16px 20px 20px;flex:1;min-height:0;overflow:auto}
  #ami-root table.histo th{position:static;cursor:default}
  #ami-root table.histo td{font-size:12px}
  #ami-root tr.h-erreur td{color:#c9191e}
  #ami-root tr.h-nouveau-non-lu td{font-weight:700}
  #ami-root ul.versions>li{margin-bottom:10px}
  #ami-root code{background:#f0f0f5;padding:1px 4px;border-radius:3px}
  #ami-root .ami-wrap{max-width:1600px}
  #ami-root .ami-flex{display:flex;gap:14px;align-items:flex-start}
  #ami-root .ami-side{width:250px;flex:none;background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px}
  #ami-root .ami-side.ferme{width:34px;padding:6px 4px;display:flex;flex-direction:column;align-items:center;gap:10px}
  #ami-root .ami-side .vert{writing-mode:vertical-rl;transform:rotate(180deg);color:#000091;font-weight:600}
  #ami-root .side-head{display:flex;gap:6px}
  #ami-root #ami-side-tog{padding:2px 7px;flex:none}
  #ami-root .alerte-session{background:#ffe9e6;border:1px solid #c9191e;color:#c9191e;border-radius:6px;padding:10px 12px;margin-bottom:10px;font-weight:600;display:flex;gap:12px;align-items:center;justify-content:space-between}
  #ami-root .ami-side input[type=search]{width:100%;min-width:0}
  #ami-root .ami-side h4{margin:12px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#666}
  #ami-root .ami-side label{display:flex;justify-content:space-between;align-items:center;gap:6px;padding:2px 0;cursor:pointer}
  #ami-root .ami-side label i{color:#888;font-style:normal;font-size:12px}
  #ami-root .ami-side .seg{display:flex}
  #ami-root .ami-side .seg button{flex:1;border-radius:0;padding:3px 0;font-size:12px}
  #ami-root .ami-side .seg button:first-child{border-radius:4px 0 0 4px}
  #ami-root .ami-side .seg button:last-child{border-radius:0 4px 4px 0}
  #ami-root .ami-side .seg button.on{background:#000091;color:#fff}
  #ami-root .side-scan{margin-top:10px;display:flex;flex-direction:column;gap:6px}
  #ami-root .side-scan .pri{width:100%}
  #ami-root .small{font-size:12px}
  #ami-root .ami-main{flex:1;min-width:0}
  #ami-root .kpi{cursor:pointer;position:relative;min-width:120px;padding:10px 12px}
  #ami-root .kpi b{font-size:22px}
  #ami-root .kpi:hover{border-color:#000091}
  #ami-root .kpi.on{border:2px solid #000091;background:#eef0ff}
  #ami-root .kpi.on:after{content:"✓ filtre";position:absolute;top:6px;right:8px;font-size:10px;color:#000091;font-weight:700}
  #ami-root .kpi.warn b{color:#c45200}
  #ami-root .actifs .fa{background:#eef0ff;border:1px solid #c9c9f5;border-radius:12px;padding:1px 8px;cursor:pointer;font-size:12px}
  #ami-root .actifs .fa:hover{background:#dfe2ff}
  #ami-fab{position:fixed;right:18px;bottom:96px;z-index:2147482000;background:#000091;color:#fff;border:0;border-radius:24px;padding:10px 16px;font:600 14px system-ui,Arial,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer}
  #ami-head-li{display:flex;align-items:center}
  #ami-head-li{margin-right:8px}
  #ami-head-btn{background:#000091 !important;color:#fff !important;font-weight:700 !important;border-radius:6px !important;padding:6px 14px !important;box-shadow:0 2px 8px rgba(0,0,145,.35) !important;min-height:auto !important;cursor:pointer}
  #ami-head-btn:hover{background:#1212ff !important}
  #ami-head-btn::before,#ami-head-btn::after{display:none !important}
  #ami-head-btn .ami-nb{background:#c9191e;color:#fff;border-radius:10px;padding:0 7px;margin-left:8px;font-size:.85em}
  #ami-head-btn .ami-nb.zero{background:#fff;color:#000091}
  #ami-fab b{background:#c9191e;border-radius:10px;padding:0 7px;margin-left:6px}
  `;
  function styles() {
    if (document.getElementById('ami-style')) return;
    const st = document.createElement('style');
    st.id = 'ami-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  const UI = { sideFerme: (() => { try { return !!localStorage.getItem('ami-side-ferme'); } catch { return false; } })(), session: null, f: { etats: new Set(), statuts: new Set(), dernier: '' }, param: null, histoType: '', histoQ: '', sel: new Set(), inclureNonLus: false, q: '', vue: 'tous', tri: 'nonLus', ouverts: new Set(), message: '', index: {}, handles: {}, tel: {} };

  // Fichiers déjà enregistrés dans le dossier de destination (relu à l'ouverture, après un scan ou un téléchargement)
  async function rafraichirIndex() {
    UI.tel = (await ATM.getValue(K_TELECHARGES, {})) || {};
    UI.index = {};
    UI.handles = {};
    const dest = await dossierDest(false).catch(() => null);
    if (!dest) return;
    const res = await lireResultats();
    const parSiren = {};
    try {
      for await (const [nom, h] of dest.entries()) {
        if (h.kind !== 'directory') continue;
        for (const s of nom.match(/\d{9}/g) || []) if (res.dossiers[s] && !parSiren[s]) parSiren[s] = h;
      }
    } catch (e) { console.warn('[Atelier] lecture du dossier de destination', e); return; }
    for (const [siren, dir] of Object.entries(parSiren)) {
      const d = res.dossiers[siren];
      UI.handles[siren] = dir;
      try { UI.index[siren] = await indexerSousDossier(dir, new Set((d.demandes || []).map((x) => x.numero))); } catch (e) { console.warn('[Atelier] index', siren, e); }
    }
  }

  const cleDate = (fr) => { const iso = dateIso(fr); return iso === 'date-inconnue' ? '' : iso; };
  function compter(d) {
    const dem = d.demandes || [];
    const idx = UI.index[d.siren] || {};
    const tel = UI.tel[d.siren] || {};
    const nonLus = dem.filter((x) => x.nonLu).length;
    let dernier = '';
    for (const x of dem) if (cleDate(x.dernierMessage) > cleDate(dernier)) dernier = x.dernierMessage;
    return {
      nonLus,
      lus: dem.length - nonLus,
      total: Math.max(d.total || 0, dem.length),
      dernier,
      enregistres: dem.filter((x) => (idx[x.numero] && idx[x.numero].pdf) || tel[x.numero]).length,
      // pas encore enregistrées, ou modifiées depuis (même règle que le téléchargement)
      aTelecharger: dem.filter((x) => !(tel[x.numero] === x.dernierMessage || (!tel[x.numero] && idx[x.numero] && idx[x.numero].pdf))).length,
    };
  }

  async function afficherTableau() {
    styles();
    let root = document.getElementById('ami-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'ami-root';
      document.body.appendChild(root);
      document.documentElement.style.overflow = 'hidden';
    }
    const scrollY = root.scrollTop;
    const portefeuille = await lirePortefeuille();
    const res = await lireResultats();
    const opts = await lireOptions();
    const destH = await idbGet('dest');
    const suivi = await lireSuivi();
    UI.suivi = suivi;
    const destOk = destH ? (await destH.queryPermission({ mode: 'readwrite' })) === 'granted' : false;
    const groupes = [...new Set(portefeuille.map(groupeDe))].sort((a, b) => a.localeCompare(b, 'fr'));
    const choisis = new Set((opts.groupesScan || []).filter((g) => groupes.includes(g)));
    const parGroupe = (g) => portefeuille.filter((p) => groupeDe(p) === g).length;
    const dansGroupes = (p) => !choisis.size || choisis.has(groupeDe(p));
    const pfGroupes = portefeuille.filter(dansGroupes);
    const lignes = pfGroupes.map((p) => {
      const d = { ...(res.dossiers[p.siren] || { siren: p.siren, nom: p.nom, jamais: true, demandes: [] }), groupe: p.groupe || '' };
      return { ...d, c: compter(d) };
    });
    const nbNonLus = lignes.reduce((n, d) => n + d.c.nonLus, 0);
    const nbLus = lignes.reduce((n, d) => n + d.c.lus, 0);
    const nbDossiersNL = lignes.filter((d) => d.c.nonLus > 0).length;
    const nbNouveaux = lignes.reduce((n, d) => n + (d.demandes || []).filter((x) => x.nouveau).length, 0);
    const nbEnr = lignes.reduce((n, d) => n + d.c.enregistres, 0);
    const enErreur = (d) => !!(d.erreur || d.erreurTel);
    const nbErreurs = lignes.filter(enErreur).length;

    // Filtres (panneau de gauche) : OU à l'intérieur d'une rubrique, ET entre rubriques.
    const q = UI.q.trim().toLowerCase();
    const demCorrespond = (x) => [x.numero, x.objet, x.service, x.statut, x.canal].some((v) => String(v || '').toLowerCase().includes(q));
    const svDe = (d, x) => (suivi[d.siren] || {})[x.numero] || {};
    const aTel = (d, x) => { const t = (UI.tel[d.siren] || {})[x.numero]; const f = (UI.index[d.siren] || {})[x.numero]; return !(t === x.dernierMessage || (!t && f && f.pdf)); };
    const enr = (d, x) => { const f = (UI.index[d.siren] || {})[x.numero]; return !!((f && f.pdf) || (UI.tel[d.siren] || {})[x.numero]); };
    // critères « par demande » (la ligne dépliée ne montre que les demandes concernées)
    const CRIT_DEM = {
      nonlus: (d, x) => x.nonLu,
      lus: (d, x) => !x.nonLu,
      nouveaux: (d, x) => !!x.nouveau,
      enr: (d, x) => enr(d, x),
      nontel: (d, x) => aTel(d, x),
      nontraites: (d, x) => !traiteDe(svDe(d, x), x),
    };
    const ETATS = [['nonlus', 'Non lus'], ['nouveaux', 'Nouveaux'], ['lus', 'Lus'], ['enr', 'Enregistrées'], ['nontel', 'Non téléchargés'], ['nontraites', 'Non traités'], ['erreurs', 'En erreur']];
    const DERNIER = [['', 'Tous'], ['7', '7 j'], ['30', '30 j'], ['365', '1 an']];
    const etatsDem = [...UI.f.etats].filter((e) => CRIT_DEM[e]);
    const filtreDem = (d, x) =>
      (!etatsDem.length || etatsDem.some((e) => CRIT_DEM[e](d, x))) && (!UI.f.statuts.size || UI.f.statuts.has(statutDe(x)));
    const okDernier = (d) => { if (!UI.f.dernier) return true; const k = cleDate(d.c.dernier); if (!k) return false; return Date.now() - Date.parse(k) <= Number(UI.f.dernier) * 86400000; };
        const demFiltrees = (d) => (d.demandes || []).filter((x) => filtreDem(d, x));
    const avecDem = !!(etatsDem.length || UI.f.statuts.size);
    const okEtatStatut = (d) => {
      const demOk = demFiltrees(d).length > 0;
      if (!UI.f.etats.size) return !UI.f.statuts.size || demOk;
      return (etatsDem.length > 0 && demOk) || (UI.f.etats.has('erreurs') && enErreur(d));
    };
    const garde = (d) => okDernier(d) && okEtatStatut(d);
    // compteurs du panneau : nombre de dossiers (groupes cochés) concernés par chaque case prise seule
    const nbEtat = (e) => (e === 'erreurs' ? lignes.filter(enErreur).length : lignes.filter((d) => (d.demandes || []).some((x) => CRIT_DEM[e](d, x))).length);
    const statutsTous = {};
    for (const d of lignes) for (const x of d.demandes || []) { const k = statutDe(x); (statutsTous[k] = statutsTous[k] || new Set()).add(d.siren); }
    const listeStatuts = Object.entries(statutsTous).map(([k, v]) => [k, v.size]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr'));
    const nbDemandes = (crit) => lignes.reduce((n, d) => n + (d.demandes || []).filter((x) => crit(d, x)).length, 0);
    const enAttente = (x) => /attente/i.test(String(x.statut || ''));
    const statutsAttente = listeStatuts.map(([k]) => k).filter((k) => /attente/i.test(k));
    const nbAttente = nbDemandes((d, x) => enAttente(x));
    const nbNonTel = nbDemandes(CRIT_DEM.nontel);
    const nbNonTraites = nbDemandes(CRIT_DEM.nontraites);
    let vis = lignes.filter(garde).map((d) => ({ ...d, demandes: avecDem ? demFiltrees(d) : d.demandes || [], parRecherche: avecDem && demFiltrees(d).length > 0 }));
    vis = vis.map((d) => {
      if (!q) return { ...d, demVis: d.demandes || [] };
      if ((d.nom || '').toLowerCase().includes(q) || d.siren.includes(q) || (d.groupe || '').toLowerCase().includes(q)) return { ...d, demVis: d.demandes || [] };
      const m = (d.demandes || []).filter(demCorrespond);
      return m.length ? { ...d, demVis: m, parRecherche: true } : null;
    }).filter(Boolean);
    const actifs = [
      ...[...choisis].map((g) => ['grp', g, 'Groupe ' + g]),
      ...[...UI.f.etats].map((e) => ['etat', e, (ETATS.find((x) => x[0] === e) || [e, e])[1]]),
      ...[...UI.f.statuts].map((st) => ['statut', st, 'Statut : ' + st]),
      ...(UI.f.dernier ? [['dernier', '', 'Dernier message < ' + (DERNIER.find((x) => x[0] === UI.f.dernier) || ['', ''])[1]]] : []),
      ...(q ? [['q', '', '« ' + UI.q.trim() + ' »']] : []),
    ];
    const cmpNom = (a, b) => (a.nom || a.siren).localeCompare(b.nom || b.siren, 'fr');
    const tris = {
      nom: cmpNom,
      groupe: (a, b) => groupeDe(a).localeCompare(groupeDe(b), 'fr') || cmpNom(a, b),
      nonLus: (a, b) => b.c.nonLus - a.c.nonLus || cleDate(b.c.dernier).localeCompare(cleDate(a.c.dernier)) || cmpNom(a, b),
      lus: (a, b) => b.c.lus - a.c.lus || cmpNom(a, b),
      total: (a, b) => b.c.total - a.c.total || cmpNom(a, b),
      dernier: (a, b) => cleDate(b.c.dernier).localeCompare(cleDate(a.c.dernier)) || cmpNom(a, b),
      enr: (a, b) => b.c.enregistres - a.c.enregistres || cmpNom(a, b),
    };
    vis.sort(tris[UI.tri] || tris.nonLus);
    const token = tokenDuDom();
    const statut = SCAN.running
      ? `${SCAN.fait}/${SCAN.total} · ${esc(SCAN.courant)}${SCAN.telecharges ? ` · ${SCAN.telecharges} conversation(s) enregistrée(s)` : ''}`
      : UI.message || (res.interrompu ? `<span class="err">${esc(res.interrompu)}</span>` : res.duree ? `Scan de ${res.scannes ?? '?'} dossier(s) en ${Math.round(res.duree / 1000)} s${res.telecharges ? ` · <span class="ok">${res.telecharges} conversation(s) enregistrée(s)</span>` : ''}${res.erreursTel ? ` · <span class="err">${res.erreursTel} téléchargement(s) en erreur</span>` : ''}${res.sansDossierDest ? ' · <span class="err">aucun téléchargement : dossier de destination non autorisé</span>' : ''}` : '');
    const th = (cle, lib, cls = '') => `<th data-tri="${cle}" class="${cls} ${UI.tri === cle ? 'tri' : ''}">${lib}${UI.tri === cle ? ' ▾' : ''}</th>`;

    const ligneDemande = (d, x) => {
      const f = (UI.index[d.siren] || {})[x.numero];
      const telOk = (UI.tel[d.siren] || {})[x.numero] === x.dernierMessage;
      const aJour = f && f.pdf && (telOk || !(UI.tel[d.siren] || {})[x.numero]);
      const fichiers = f
        ? `${f.pdf ? `<button class="sm pri" data-voir="${esc(d.siren)}|${esc(f.pdf)}" title="${esc(f.pdf)}">📄 Voir le PDF</button>` : ''}${f.pj.length ? `<div class="pjs">${f.pj.map((n) => `<a href="#" data-voir="${esc(d.siren)}|${esc(n)}" title="${esc(n)}">📎 ${esc(n.replace(/^\d{4}-\d{2}-\d{2} - \d+ - (PJ - )?/, ''))}</a>`).join('')}</div>` : ''}`
        : '';
      const dl = x.nonLu
        ? `<button class="sm" data-dl="${esc(d.siren)}|${esc(x.numero)}|1" title="Ouvre la conversation (elle sera marquée comme lue) et l'enregistre en PDF avec ses pièces jointes">⬇ Télécharger</button>`
        : !aJour ? `<button class="sm" data-dl="${esc(d.siren)}|${esc(x.numero)}|0" title="Enregistre la conversation en PDF avec ses pièces jointes">⬇ ${f && f.pdf ? 'Mettre à jour' : 'Télécharger'}</button>` : '';
      const sv = (suivi[d.siren] || {})[x.numero] || {};
      const dates = [sv.vu && 'vue le ' + fmtJour(sv.vu), sv.lu && 'lue le ' + fmtJour(sv.lu), sv.enr && 'enregistrée le ' + fmtJour(sv.enr)].filter(Boolean);
      const trt = traiteDe(sv, x);
      const auto = trt && typeof sv.traite !== 'boolean';
      return `<tr class="${x.nonLu ? 'unread' : ''} ${trt ? 'traite' : ''}">
        <td>${x.nonLu ? '<span class="pill red">non lu</span>' : '<span class="pill">lu</span>'}${x.nouveau ? ' <span class="pill new">nouveau</span>' : ''}${dates.length ? `<div class="suivi">${dates.map(esc).join('<br>')}</div>` : ''}</td>
        <td>${esc(x.numero)}</td><td>${esc(x.objet)}</td><td>${esc(nettoyerObjet(x.service || ''))}</td><td>${esc(statutDe(x))}</td>
        <td>${esc(x.dateCreation)}</td><td>${esc(x.dernierMessage)}</td>
        <td class="fich">${fichiers}${dl}</td>
        <td class="trt"><label title="Marquer la demande comme traitée"><input type="checkbox" data-traite="${esc(d.siren)}|${esc(x.numero)}" ${trt ? 'checked' : ''}> traité</label>${auto ? `<div class="suivi">d'office : statut « ${esc(statutDe(x))} »</div>` : trt && sv.traiteLe ? `<div class="suivi">le ${esc(fmtJour(sv.traiteLe))}</div>` : ''}
          <input class="com" data-com="${esc(d.siren)}|${esc(x.numero)}" value="${esc(sv.com || '')}" placeholder="Commentaire…"></td></tr>`;
    };
    const ligneDossier = (d) => {
      const ouvert = UI.ouverts.has(d.siren) || (q && d.parRecherche);
      return `<tr class="dos ${d.c.nonLus ? 'unread' : ''} ${ouvert ? 'open' : ''} ${UI.sel.has(d.siren) ? 'selr' : ''}" data-tog="${esc(d.siren)}">
        <td class="ck"><input type="checkbox" data-sel="${esc(d.siren)}" ${UI.sel.has(d.siren) ? 'checked' : ''} title="Sélectionner ce dossier"></td>
        <td class="car">${(d.demandes || []).length ? (ouvert ? '▾' : '▸') : ''}</td>
        <td>${d.groupe ? `<span class="pill grp">${esc(d.groupe)}</span>` : ''}</td>
        <td>${esc(d.nom || '(nom lu au prochain scan)')}<div class="muted" style="font-weight:400">${esc(d.siren)}</div>
          ${d.erreur ? `<div class="err">⚠ ${esc(d.erreur)}</div>` : ''}${d.erreurTel ? `<div class="err">⚠ Téléchargement : ${esc(d.erreurTel)}</div>` : ''}${d.jamais ? '<div class="muted">Pas encore scanné</div>' : ''}${d.partiel ? `<div><span class="pill warn">${(d.demandes || []).length} demandes lues sur ${d.total}</span></div>` : ''}</td>
        <td class="num">${d.c.nonLus ? `<span class="pill red">${d.c.nonLus}</span>` : '<span class="pill">0</span>'}</td>
        <td class="num">${d.c.lus}</td><td class="num">${d.c.total}</td>
        <td>${esc(d.c.dernier)}</td>
        <td class="num">${d.c.enregistres}${d.c.total ? `<span class="muted"> / ${d.c.total}</span>` : ''}${d.c.aTelecharger ? `<div><span class="pill warn" title="Conversations pas encore enregistrées ou modifiées depuis">${d.c.aTelecharger} à télécharger</span></div>` : ''}</td>
        <td class="muted" style="font-weight:400">${esc(fmt(d.lu))}</td>
        <td style="white-space:nowrap"><button class="sm" data-scan1="${esc(d.siren)}" ${SCAN.running ? 'disabled' : ''} title="Scanner cette société seulement${opts.telechargerLus ? ' (et enregistrer ses conversations lues nouvelles ou modifiées)' : ''}">🔄 Scanner</button> ${token ? `<button class="sm" data-open="${esc(lienDossier(d, token))}" title="Ouvre « Mes échanges » de ce dossier dans un nouvel onglet">Messagerie ↗</button>` : ''}</td>
      </tr>${ouvert && d.demVis.length ? `<tr class="sub"><td></td><td></td><td colspan="9">
        <table class="dems"><thead><tr><th>État</th><th>N°</th><th>Objet</th><th>Service</th><th>Statut</th><th>Créée le</th><th>Dernier message</th><th>Fichiers</th><th>Suivi</th></tr></thead>
        <tbody>${d.demVis.map((x) => ligneDemande(d, x)).join('')}</tbody></table>
        ${q && d.parRecherche && d.demVis.length < (d.demandes || []).length ? `<div class="muted">${d.demVis.length} demande(s) sur ${(d.demandes || []).length} correspondent à la recherche.</div>` : ''}
      </td></tr>` : ''}`;
    };
    UI.sel = new Set([...UI.sel].filter((x) => portefeuille.some((p) => p.siren === x)));
    const selFiches = [...UI.sel].map((x) => lignes.find((d) => d.siren === x) || { siren: x, demandes: [], c: { nonLus: 0, lus: 0 } });
    const selNonLus = selFiches.reduce((n, d) => n + d.c.nonLus, 0);
    const toutesVisSel = vis.length > 0 && vis.every((d) => UI.sel.has(d.siren));

    root.innerHTML = `
      <div class="ami-top"><h1>📬 Messagerie du portefeuille</h1>
        <span>${res.at ? 'Dernier scan : ' + esc(fmt(res.at)) : 'Jamais scanné'}</span>
        <button id="ami-param">⚙ Paramétrage</button>
        <button id="ami-close">Fermer</button></div>
      <div class="ami-wrap">
        <div class="kpis" style="margin-bottom:14px">
          ${[
            ['etat:nonlus', nbNonLus, `non lu(s) · ${nbDossiersNL} dossier(s)`, nbNonLus ? 'alert' : ''],
            ['etat:lus', nbLus, 'lu(s)'],
            ['etat:nouveaux', nbNouveaux, 'nouveau(x) depuis le scan précédent'],
            ['etat:enr', nbEnr, 'enregistrée(s)'],
            ['etat:nontel', nbNonTel, 'non téléchargée(s)', nbNonTel ? 'warn' : ''],
            ['attente', nbAttente, 'en attente de traitement'],
            ['etat:nontraites', nbNonTraites, 'non traitée(s)'],
            ['etat:erreurs', nbErreurs, 'dossier(s) en erreur', nbErreurs ? 'alert' : ''],
          ].map(([k, n, l, cls = '']) => {
            const on = k === 'attente' ? statutsAttente.length > 0 && statutsAttente.every((st) => UI.f.statuts.has(st)) : UI.f.etats.has(k.slice(5));
            return `<div class="kpi ${cls} ${on ? 'on' : ''}" data-kpi="${k}" title="Cliquer pour filtrer"><b>${n}</b>${l}</div>`;
          }).join('')}
        </div>
        <div class="ami-flex">
        ${UI.sideFerme ? `<aside class="ami-side ferme"><button id="ami-side-tog" title="Afficher les filtres">▶</button><span class="vert">Filtres${actifs.length ? ' (' + actifs.length + ')' : ''}</span></aside>` : `<aside class="ami-side">
          <div class="side-head"><input type="search" id="ami-q" placeholder="🔎 Société, SIREN, objet, n°…" value="${esc(UI.q)}"><button id="ami-side-tog" title="Réduire les filtres">◀</button></div>
          <h4>Groupes</h4>
          ${groupes.map((g) => `<label><span><input type="checkbox" data-grp-sel="${esc(g)}" ${choisis.has(g) ? 'checked' : ''}> ${esc(g)}</span><i>${parGroupe(g)}</i></label>`).join('')}
          <div class="side-scan">
            <button class="pri" id="ami-scan" ${SCAN.running ? 'disabled' : ''}>${SCAN.running ? 'Scan en cours…' : `🔄 Scanner ${choisis.size ? `${pfGroupes.length} société(s)` : `les ${portefeuille.length} sociétés`}`}</button>
            ${SCAN.running ? '<button id="ami-stop">Arrêter</button>' : ''}
          </div>
          <h4>État</h4>
          ${ETATS.map(([k, l]) => `<label><span><input type="checkbox" data-etat="${k}" ${UI.f.etats.has(k) ? 'checked' : ''}> ${l}</span><i>${nbEtat(k)}</i></label>`).join('')}
          <h4>Statut des demandes</h4>
          ${listeStatuts.map(([k, n]) => `<label><span><input type="checkbox" data-statut="${esc(k)}" ${UI.f.statuts.has(k) ? 'checked' : ''}> ${esc(k)}</span><i>${n}</i></label>`).join('') || '<div class="muted">Aucune demande relevée.</div>'}
          <h4>Dernier message</h4>
          <div class="seg">${DERNIER.map(([v, l]) => `<button class="${UI.f.dernier === v ? 'on' : ''}" data-dernier="${v}">${l}</button>`).join('')}</div>
        </aside>`}
        <div class="ami-card ami-main">
          ${UI.session === 'expiree' ? `<div class="alerte-session">⚠ Votre session impots.gouv.fr a expiré : reconnectez-vous à votre espace professionnel, puis rouvrez la messagerie du portefeuille. <button class="pri" id="ami-reco">Se reconnecter</button></div>` : ''}
          <div class="row" style="margin-bottom:8px">
            ${UI.sideFerme ? `<button class="pri sm" id="ami-scan" ${SCAN.running ? 'disabled' : ''}>${SCAN.running ? 'Scan en cours…' : `🔄 Scanner ${choisis.size ? `${pfGroupes.length} société(s)` : `les ${portefeuille.length} sociétés`}`}</button>${SCAN.running ? '<button class="sm" id="ami-stop">Arrêter</button>' : ''}` : ''}
            <span class="muted" id="ami-status">${statut}</span>
          </div>
          ${SCAN.running ? `<div class="bar" style="margin-bottom:8px"><i style="width:${SCAN.total ? (100 * SCAN.fait) / SCAN.total : 0}%"></i></div>` : ''}
          <div class="row actifs" style="margin-bottom:8px">
            <b>${vis.length} dossier(s)</b>
            ${actifs.length ? ' · Filtres : ' + actifs.map(([t, v, l]) => `<span class="fa" data-fa="${t}|${esc(v)}" title="Retirer ce filtre">${esc(l)} ✕</span>`).join('') + ' <a href="#" id="ami-fa-tout">tout effacer</a>' : '<span class="muted">· aucun filtre</span>'}
            <span style="flex:1"></span>
            <button class="sm" id="ami-tout-ouvrir">Tout déplier</button><button class="sm" id="ami-tout-fermer">Tout replier</button>
          </div>
          <div class="row selbar">
            <b>${UI.sel.size} dossier(s) sélectionné(s)</b>
            <button class="pri" id="ami-dl-sel" ${UI.sel.size && !SCAN.running ? '' : 'disabled'} title="Relit ces dossiers et enregistre leurs conversations pas encore enregistrées ou modifiées (PDF + pièces jointes) dans le dossier de destination">⬇ Télécharger les conversations de la sélection</button>
            <label title="Ouvrir une conversation non lue la marque comme lue sur impots.gouv.fr"><input type="checkbox" id="ami-sel-nl" ${UI.inclureNonLus ? 'checked' : ''}> inclure les non lues${selNonLus ? ` (${selNonLus})` : ''} : elles seront marquées comme lues</label>
            ${UI.sel.size ? '<button class="sm" id="ami-sel-vider">Vider la sélection</button>' : ''}
          </div>
          <table class="main"><thead><tr><th class="ck"><input type="checkbox" id="ami-sel-tout" ${toutesVisSel ? 'checked' : ''} title="Sélectionner les dossiers affichés"></th><th></th>${th('groupe', 'Groupe')}${th('nom', 'Dossier')}${th('nonLus', 'Non lus', 'num')}${th('lus', 'Lus', 'num')}${th('total', 'Total', 'num')}${th('dernier', 'Dernier message')}${th('enr', 'Enregistrées', 'num')}<th>Scanné le</th><th></th></tr></thead><tbody>
          ${vis.map(ligneDossier).join('') || `<tr><td colspan="11" class="muted">${portefeuille.length ? 'Aucun dossier ne correspond.' : 'Ajoutez des SIREN au portefeuille ci-dessous.'}</td></tr>`}
          </tbody></table>
          ${!destH ? '<p class="err">Aucun dossier de téléchargement : choisissez-le dans ⚙ Paramétrage › Dossier.</p>' : !destOk ? '<p class="err">Les fichiers déjà enregistrés ne sont pas affichés : l\'accès au dossier de téléchargement est à réautoriser (⚙ Paramétrage › Dossier).</p>' : ''}
        </div>
        </div>
        <p class="muted">Atelier Messagerie impôts · extension ${esc(ATM.extVersion || '')} · modules ${esc(ATM.build || '')}</p>
      </div>
      ${UI.param ? await fenetreParam({ portefeuille, groupes, res, opts, destH, destOk, pfGroupes }) : ''}`;
    root.scrollTop = scrollY;

    const $ = (s) => root.querySelector(s);
    const message = (m) => { UI.message = m; const st = $('#ami-status'); if (st) st.innerHTML = m; };
    $('#ami-close').onclick = fermer;
    if ($('#ami-scan')) $('#ami-scan').onclick = demarrer;
    if ($('#ami-stop')) $('#ami-stop').onclick = () => { SCAN.stop = true; };
    if ($('#ami-reco')) $('#ami-reco').onclick = () => { location.href = BASE + '/mire/accueil.do'; };
    $('#ami-param').onclick = () => { UI.param = UI.param || 'dest'; afficherTableau(); };
    if (UI.param) brancherParam(root, { portefeuille, res, pfGroupes, message });
    root.querySelectorAll('[data-scan1]').forEach((b) => (b.onclick = async () => {
      if (SCAN.running) return;
      UI.message = '';
      let erreur = null;
      try {
        const r = await lancerScan(rafraichirBientot, { sirens: [b.dataset.scan1], type: 'scan-dossier' });
        const f = r && r.dossiers[b.dataset.scan1];
        if (r && !r.interrompu && f) UI.message = f.erreur ? `<span class="err">${esc(f.nom || f.siren)} : ${esc(f.erreur)}</span>` : `<span class="ok">${esc(f.nom || f.siren)} : ${f.nonLus || 0} non lu(s)${r.telecharges ? `, ${r.telecharges} conversation(s) enregistrée(s)` : ''}.</span>`;
      } catch (e) { erreur = e.message; }
      if (erreur) UI.message = `<span class="err">${esc(erreur)}</span>`;
      await rafraichirIndex().catch(() => {});
      afficherTableau();
    }));
    root.querySelectorAll('[data-traite]').forEach((cb) => (cb.onchange = async () => {
      const [siren, numero] = cb.dataset.traite.split('|');
      const sv = await lireSuivi();
      const e = ((sv[siren] = sv[siren] || {})[numero] = sv[siren][numero] || {});
      e.traite = cb.checked;
      e.traiteLe = cb.checked ? new Date().toISOString() : null;
      await set(K_SUIVI, sv);
      const d = res.dossiers[siren] || {};
      await journal('traite', { siren, nom: d.nom || '', numero, objet: ((d.demandes || []).find((x) => x.numero === numero) || {}).objet || '', detail: cb.checked ? 'marquée traitée' : 'marquée non traitée' });
      afficherTableau();
    }));
    root.querySelectorAll('[data-com]').forEach((inp) => (inp.onchange = async () => {
      const [siren, numero] = inp.dataset.com.split('|');
      const sv = await lireSuivi();
      const e = ((sv[siren] = sv[siren] || {})[numero] = sv[siren][numero] || {});
      e.com = inp.value.trim();
      await set(K_SUIVI, sv);
      const d = res.dossiers[siren] || {};
      await journal('traite', { siren, nom: d.nom || '', numero, objet: ((d.demandes || []).find((x) => x.numero === numero) || {}).objet || '', detail: 'commentaire : ' + (e.com || '(effacé)') });
    }));
    $('#ami-side-tog').onclick = () => { UI.sideFerme = !UI.sideFerme; try { localStorage.setItem('ami-side-ferme', UI.sideFerme ? '1' : ''); } catch {} afficherTableau(); };
    let t;
    if ($('#ami-q')) $('#ami-q').oninput = (e) => { clearTimeout(t); UI.q = e.target.value; t = setTimeout(() => afficherTableau().then(() => { const i = root.querySelector('#ami-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }), 250); };
    const basculer = (set, v) => { if (set.has(v)) set.delete(v); else set.add(v); };
    root.querySelectorAll('[data-etat]').forEach((cb) => (cb.onchange = () => { basculer(UI.f.etats, cb.dataset.etat); afficherTableau(); }));
    root.querySelectorAll('[data-statut]').forEach((cb) => (cb.onchange = () => { basculer(UI.f.statuts, cb.dataset.statut); afficherTableau(); }));
    root.querySelectorAll('[data-dernier]').forEach((b) => (b.onclick = () => { UI.f.dernier = b.dataset.dernier; afficherTableau(); }));
    root.querySelectorAll('[data-kpi]').forEach((k) => (k.onclick = () => {
      const c = k.dataset.kpi;
      if (c === 'attente') {
        const tous = statutsAttente.length && statutsAttente.every((st) => UI.f.statuts.has(st));
        statutsAttente.forEach((st) => (tous ? UI.f.statuts.delete(st) : UI.f.statuts.add(st)));
      } else basculer(UI.f.etats, c.slice(5));
      afficherTableau();
    }));
    root.querySelectorAll('[data-fa]').forEach((x) => (x.onclick = async () => {
      const i = x.dataset.fa.indexOf('|');
      const t = x.dataset.fa.slice(0, i), v = x.dataset.fa.slice(i + 1);
      if (t === 'grp') await ecrireOptions({ groupesScan: [...choisis].filter((g) => g !== v) });
      else if (t === 'etat') UI.f.etats.delete(v);
      else if (t === 'statut') UI.f.statuts.delete(v);
      else if (t === 'dernier') UI.f.dernier = '';
      else if (t === 'q') UI.q = '';
      afficherTableau();
    }));
    if ($('#ami-fa-tout')) $('#ami-fa-tout').onclick = async (e) => {
      e.preventDefault();
      UI.f = { etats: new Set(), statuts: new Set(), dernier: '' };
      UI.q = '';
      await ecrireOptions({ groupesScan: [] });
      afficherTableau();
    };
    root.querySelectorAll('th[data-tri]').forEach((h) => (h.onclick = () => { UI.tri = h.dataset.tri; afficherTableau(); }));
    $('#ami-tout-ouvrir').onclick = () => { vis.forEach((d) => (d.demandes || []).length && UI.ouverts.add(d.siren)); afficherTableau(); };
    $('#ami-tout-fermer').onclick = () => { UI.ouverts.clear(); afficherTableau(); };
    root.querySelectorAll('[data-sel]').forEach((cb) => (cb.onchange = () => { if (cb.checked) UI.sel.add(cb.dataset.sel); else UI.sel.delete(cb.dataset.sel); afficherTableau(); }));
    $('#ami-sel-tout').onchange = (e) => { vis.forEach((d) => (e.target.checked ? UI.sel.add(d.siren) : UI.sel.delete(d.siren))); afficherTableau(); };
    if ($('#ami-sel-vider')) $('#ami-sel-vider').onclick = () => { UI.sel.clear(); afficherTableau(); };
    $('#ami-sel-nl').onchange = (e) => { UI.inclureNonLus = e.target.checked; afficherTableau(); };
    $('#ami-dl-sel').onclick = async () => {
      if (SCAN.running || !UI.sel.size) return;
      const inclure = UI.inclureNonLus;
      if (inclure && selNonLus && !confirm(`Télécharger aussi les ${selNonLus} conversation(s) NON lue(s) des ${UI.sel.size} dossier(s) sélectionné(s) ?\n\nPour lire leur contenu, elles vont être ouvertes : elles seront marquées comme LUES sur impots.gouv.fr.\n(D'autres non lues apparues depuis le dernier scan seront traitées de la même façon.)`)) return;
      UI.message = '';
      let erreur = null;
      try {
        const r = await lancerScan(rafraichirBientot, { sirens: [...UI.sel], inclureNonLus: inclure, type: 'telechargement-selection' });
        if (r && !r.interrompu) UI.message = `<span class="ok">Sélection : ${r.telecharges || 0} conversation(s) enregistrée(s)${r.erreursTel ? `, <span class="err">${r.erreursTel} en erreur</span>` : ''}.</span>`;
      } catch (e) { erreur = e.message; }
      if (erreur) UI.message = `<span class="err">${esc(erreur)}</span>`;
      await rafraichirIndex().catch(() => {});
      afficherTableau();
    };
    root.querySelectorAll('tr[data-tog]').forEach((tr) => (tr.onclick = (e) => {
      if (e.target.closest('button,a,input')) return;
      const s = tr.dataset.tog;
      if (UI.ouverts.has(s)) UI.ouverts.delete(s); else UI.ouverts.add(s);
      afficherTableau();
    }));
    root.querySelectorAll('[data-grp-sel]').forEach((cb) => (cb.onchange = async () => {
      const g = cb.dataset.grpSel;
      let sel = new Set(choisis);
      if (!g) sel = new Set();
      else if (cb.checked) sel.add(g);
      else sel.delete(g);
      await ecrireOptions({ groupesScan: [...sel] });
      afficherTableau();
    }));
    // Ouverture synchrone au clic (pas de blocage de fenêtre surgissante) ; le dossier devient le dossier en cours de la session.
    root.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => window.open(b.dataset.open, '_blank', 'noopener')));
    // Fichier enregistré : lu dans le dossier de destination et ouvert dans un onglet (PDF affiché par Chrome)
    root.querySelectorAll('[data-voir]').forEach((b) => (b.onclick = async (e) => {
      e.preventDefault();
      const i = b.dataset.voir.indexOf('|');
      const siren = b.dataset.voir.slice(0, i), nom = b.dataset.voir.slice(i + 1);
      const w = window.open('', '_blank');
      try {
        const dir = UI.handles[siren];
        if (!dir) throw new Error('dossier de la société introuvable');
        const f = await (await dir.getFileHandle(nom)).getFile();
        const url = URL.createObjectURL(f);
        if (w) w.location.href = url; else window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60000);
      } catch (err) {
        if (w) w.close();
        message(`<span class="err">Impossible d'ouvrir « ${esc(nom)} » : ${esc(err.message)}</span>`);
      }
    }));
    root.querySelectorAll('[data-dl]').forEach((b) => (b.onclick = async () => {
      const [siren, numero, nonLu] = b.dataset.dl.split('|');
      if (SCAN.running) return;
      if (nonLu === '1' && !confirm(`Télécharger la demande n° ${numero} ?\n\nPour lire son contenu, la conversation va être ouverte : elle sera marquée comme LUE sur impots.gouv.fr.`)) return;
      b.disabled = true;
      b.textContent = 'Téléchargement…';
      try {
        const r = await telechargerDemande(siren, numero);
        UI.message = `<span class="ok">Demande ${esc(numero)} enregistrée${r.nbPj ? ` avec ${r.nbPj} pièce(s) jointe(s)` : ''}${r.erreursPj ? ` (${r.erreursPj} pièce(s) jointe(s) en erreur)` : ''}.</span>`;
      } catch (e) {
        UI.message = `<span class="err">Demande ${esc(numero)} : ${esc(e.message)}</span>`;
      }
      await rafraichirIndex();
      afficherTableau();
    }));
  }


  // Statut de clôture côté impots.gouv (« Terminé », « Demande traitée ») : « traité » coché par défaut,
  // tant que l'utilisateur n'a pas lui-même coché ou décoché la case.
  const estTermine = (statut) => { const t = String(statut || ''); return !/attente/i.test(t) && /termin|demande trait[ée]e/i.test(t); };
  const statutDe = (x) => (estTermine(x.statut) ? 'Terminé' : x.statut || '(sans statut)');
  const traiteDe = (sv, x) => (typeof sv.traite === 'boolean' ? sv.traite : estTermine(x.statut));
  const fmtJour = (iso) => (iso ? new Date(iso).toLocaleDateString('fr-FR') : '');

  // ---------------------------------------------------------------------------
  // Fenêtre « Paramétrage » (par-dessus le tableau de bord)
  // ---------------------------------------------------------------------------
  const ONGLETS = [['dest', 'Dossier'], ['csv', 'Exports CSV'], ['pf', 'Portefeuille'], ['sauv', 'Sauvegarde'], ['histo', 'Historique'], ['versions', 'Versions']];
  async function lireVersions() {
    if (UI.versions) return UI.versions;
    try {
      const m = await fetch('https://atelier-messagerie-impots.chassard.org/manifest.json?' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
      UI.versions = m.versions && m.versions.length ? m.versions : null;
    } catch { UI.versions = null; }
    return UI.versions;
  }
  async function fenetreParam({ portefeuille, groupes, res, opts, destH, destOk, pfGroupes }) {
    let corps = '';
    if (UI.param === 'dest') {
      corps = `<div>
          <div class="row">
            <span>Dossier de destination : ${destH ? `<b>${esc(destH.name)}</b> ${destOk ? '<span class="ok">✔ autorisé</span>' : '<span class="err">accès à réautoriser (fait au prochain scan, ou bouton ci-contre)</span>'}` : '<span class="err">aucun</span>'}</span>
            <button id="ami-dest">${destH ? 'Changer de dossier…' : 'Choisir le dossier…'}</button>
            ${destH && !destOk ? '<button id="ami-dest-auth">Réautoriser</button>' : ''}
          </div>
          <label style="display:block;margin-top:8px"><input type="checkbox" id="ami-tel-lus" ${opts.telechargerLus ? 'checked' : ''}> Au scan, enregistrer les conversations déjà lues, nouvelles ou modifiées depuis le dernier enregistrement (PDF + pièces jointes + accusés de réception)</label>
          <p class="muted" style="margin:8px 0 0">Un sous-dossier par société : un dossier existant dont le nom contient le SIREN, sinon « Nom - SIREN ». Fichiers : « AAAA-MM-JJ - n° - objet.pdf » (date de création de la demande : une conversation modifiée remplace son PDF) et « AAAA-MM-JJ - n° - PJ - nom du fichier ». Tout fichier dont le nom contient le n° de la demande est reconnu et peut être ouvert. Les conversations non lues ne sont jamais ouvertes automatiquement.</p>
        </div>`;
    } else if (UI.param === 'csv') {
      corps = `<p class="muted">Les exports tiennent compte des groupes cochés sur le tableau de bord : ${pfGroupes.length} société(s) sur ${portefeuille.length}.</p>
        <div class="row">
          <button id="ami-csv-syn">⬇ CSV par dossier</button>
          <button id="ami-csv-nl">⬇ CSV des non lus</button>
          <button id="ami-csv-all">⬇ CSV de toutes les demandes</button>
          <button id="ami-csv-histo">⬇ CSV de l'historique</button>
        </div>
        <p class="muted">Par dossier : non lus, lus, total, dernier message, conversations enregistrées. Demandes : une ligne par demande avec son suivi (vue, lue, enregistrée, traitée, commentaire).</p>`;
    } else if (UI.param === 'pf') {
      corps = `<div>
          <h3>Portefeuille (${portefeuille.length} SIREN, ${groupes.length} groupe(s))</h3>
            <p class="muted">Collez des SIREN, un par ligne, avec le groupe en 2e colonne si vous voulez (copie de 2 colonnes Excel, ou « 917799348;Groupe Dupont »). Fichier CSV/texte accepté. Une société n'appartient qu'à un groupe. Les noms sont lus sur impots.gouv au scan. La liste reste sur ce poste.</p>
            <textarea id="ami-ajout" placeholder="917799348&#9;Groupe Dupont&#10;100479070&#9;Groupe Martin"></textarea>
            <div class="row" style="margin:8px 0">
              <button class="pri" id="ami-add">Ajouter / mettre à jour</button>
              <button id="ami-replace">Remplacer toute la liste</button>
              <button id="ami-file-btn" type="button">Importer un fichier…</button><input type="file" id="ami-file" accept=".csv,.txt,text/plain,text/csv" hidden>
              <span class="muted" id="ami-msg"></span>
            </div>
            <datalist id="ami-groupes">${groupes.filter((g) => g !== SANS_GROUPE).map((g) => `<option value="${esc(g)}">`).join('')}</datalist>
            <table><thead><tr><th>SIREN</th><th>Dossier</th><th>Groupe</th><th></th></tr></thead><tbody>
              ${portefeuille.map((p) => `<tr><td>${esc(p.siren)}</td><td>${esc(p.nom || '')}</td><td><input class="grp" list="ami-groupes" data-grp="${esc(p.siren)}" value="${esc(p.groupe || '')}" placeholder="${SANS_GROUPE}"></td><td><button class="sm" data-del="${esc(p.siren)}">Retirer</button></td></tr>`).join('')}
            </tbody></table>
          
        </div>`;
    } else if (UI.param === 'sauv') {
      const der = await ATM.getValue(K_SAUVEGARDE, null);
      corps = `<p>Les réglages (liste des SIREN et groupes, options, suivi des téléchargements et des demandes, historique) sont enregistrés automatiquement à chaque changement et à la fin de chaque scan dans le dossier de téléchargement :</p>
        <ul><li><code>${esc(destH ? destH.name : '(dossier de téléchargement)')}\\${DOSSIER_ATELIER}\\${FICHIER_REGLAGES}</code></li>
        <li><code>${DOSSIER_ATELIER}\\sauvegardes\\reglages-AAAA-MM-JJ.json</code> : une copie par jour</li>
        <li><code>${DOSSIER_ATELIER}\\historique.csv</code> : journal de l'historique</li></ul>
        <p>Dernière sauvegarde : <b>${der ? esc(fmt(der)) : 'aucune'}</b>${destH && !destOk ? ' · <span class="err">accès au dossier à réautoriser (onglet Dossier)</span>' : ''}</p>
        <div class="row">
          <button class="pri" id="ami-sauv">💾 Sauvegarder maintenant</button>
          <button id="ami-rest-dossier">Restaurer depuis le dossier</button>
          <button id="ami-rest-fichier">Restaurer depuis un fichier…</button><input type="file" id="ami-rest-file" accept=".json,application/json" hidden>
        </div>
        <p class="muted">Restaurer remplace la liste des SIREN, les options, le suivi et l'historique de ce poste par ceux de la sauvegarde.</p>`;
    } else if (UI.param === 'histo') {
      const h = ((await ATM.getValue(K_HISTO, [])) || []).slice().reverse();
      const q = UI.histoQ.trim().toLowerCase();
      const f = h.filter((e) => (!UI.histoType || e.type === UI.histoType) && (!q || ligneHisto(e).join(' ').toLowerCase().includes(q)));
      corps = `<div class="row" style="margin-bottom:8px">
          <select id="ami-h-type"><option value="">Tous les événements (${h.length})</option>${Object.entries(TYPES_HISTO).map(([k, l]) => `<option value="${k}" ${UI.histoType === k ? 'selected' : ''}>${esc(l)} (${h.filter((e) => e.type === k).length})</option>`).join('')}</select>
          <input type="search" id="ami-h-q" placeholder="Rechercher : société, n°, objet…" value="${esc(UI.histoQ)}">
          <button id="ami-csv-histo">⬇ Exporter en CSV</button>
          <span class="muted">${f.length} événement(s)${f.length > 500 ? ' · 500 premiers affichés' : ''} · conservés 12 mois</span>
        </div>
        <table class="histo"><thead><tr>${COLS_HISTO.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>
          ${f.slice(0, 500).map((e) => `<tr class="h-${esc(e.type)}">${ligneHisto(e).map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('') || '<tr><td colspan="7" class="muted">Aucun événement.</td></tr>'}
        </tbody></table>`;
    } else if (UI.param === 'versions') {
      const v = (await lireVersions()) || [{ version: VERSION, date: '', notes: ['Historique indisponible (publication injoignable).'] }];
      corps = `<p>Version en service : <b>${esc(VERSION)}</b> · extension ${esc(ATM.extVersion || '')} · publication <code>${esc(ATM.build || '')}</code></p>
        <ul class="versions">${v.map((x) => `<li><b>${esc(x.version)}</b> <span class="muted">${esc(x.date || '')}</span>${x.version === VERSION ? ' <span class="pill new">en service</span>' : ''}<ul>${(x.notes || []).map((n) => `<li>${esc(n)}</li>`).join('')}</ul></li>`).join('')}</ul>`;
    }
    return `<div id="ami-param-ov"><div class="ami-modal">
      <div class="ami-mhead"><h2>⚙ Paramétrage</h2><button id="ami-param-close">Fermer</button></div>
      <div class="ami-tabs">${ONGLETS.map(([k, l]) => `<button data-tab="${k}" class="${UI.param === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="ami-mbody">${UI.message && !SCAN.running ? `<p class="msg">${UI.message}</p>` : ''}${corps}</div></div></div>`;
  }

  function exporterHistoCsv(h) {
    const csv = '﻿' + [COLS_HISTO, ...h.map(ligneHisto)].map((l) => l.map(celluleCsv).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `messagerie-impots-historique-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function brancherParam(root, { portefeuille, res, pfGroupes, message }) {
    const $ = (s) => root.querySelector(s);
    const ov = $('#ami-param-ov');
    $('#ami-param-close').onclick = () => { UI.param = null; afficherTableau(); };
    ov.onclick = (e) => { if (e.target === ov) { UI.param = null; afficherTableau(); } };
    root.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { UI.param = b.dataset.tab; afficherTableau(); }));
    const csvHisto = async () => {
      const h = ((await ATM.getValue(K_HISTO, [])) || []).slice().reverse();
      const q = UI.histoQ.trim().toLowerCase();
      exporterHistoCsv(UI.param === 'histo' ? h.filter((e) => (!UI.histoType || e.type === UI.histoType) && (!q || ligneHisto(e).join(' ').toLowerCase().includes(q))) : h);
    };
    if ($('#ami-csv-histo')) $('#ami-csv-histo').onclick = csvHisto;
    if ($('#ami-csv-syn')) {
      $('#ami-csv-syn').onclick = () => exporterCsv(res, pfGroupes, 'synthese');
      $('#ami-csv-nl').onclick = () => exporterCsv(res, pfGroupes, 'nonlus');
      $('#ami-csv-all').onclick = () => exporterCsv(res, pfGroupes, 'toutes');
    }
    if ($('#ami-h-type')) {
      $('#ami-h-type').onchange = (e) => { UI.histoType = e.target.value; afficherTableau(); };
      let th;
      $('#ami-h-q').oninput = (e) => { clearTimeout(th); UI.histoQ = e.target.value; th = setTimeout(() => afficherTableau().then(() => { const i = root.querySelector('#ami-h-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }), 250); };
    }
    if ($('#ami-sauv')) {
      $('#ami-sauv').onclick = async () => {
        try { const d = await sauvegarder(true); await journal('sauvegarde', { detail: 'manuelle' }); UI.message = `<span class="ok">Réglages sauvegardés (${esc(fmt(d))}).</span>`; } catch (e) { UI.message = `<span class="err">${esc(e.message)}</span>`; }
        afficherTableau();
      };
      const restaurerTexte = async (texte, origine) => {
        let s;
        try { s = JSON.parse(texte); } catch { UI.message = '<span class="err">Fichier illisible (JSON attendu).</span>'; return afficherTableau(); }
        const n = ((s.donnees || {})[K_PORTEFEUILLE] || []).length;
        if (!confirm(`Restaurer la sauvegarde du ${fmt(s.date)} (${origine}) ?\n\n${n} SIREN, options, suivi et historique remplaceront ceux de ce poste.`)) return;
        try { await restaurer(texte); UI.message = `<span class="ok">Sauvegarde du ${esc(fmt(s.date))} restaurée.</span>`; await rafraichirIndex().catch(() => {}); } catch (e) { UI.message = `<span class="err">${esc(e.message)}</span>`; }
        afficherTableau();
      };
      $('#ami-rest-dossier').onclick = async () => {
        try { await restaurerTexte(await lireSauvegardeDuDossier(), 'dossier _Atelier'); } catch (e) { UI.message = `<span class="err">Aucune sauvegarde lisible dans ${DOSSIER_ATELIER} : ${esc(e.message)}</span>`; afficherTableau(); }
      };
      $('#ami-rest-fichier').onclick = () => $('#ami-rest-file').click();
      $('#ami-rest-file').onchange = async (e) => { const f = e.target.files[0]; if (f) restaurerTexte(await f.text(), f.name); };
    }
    if (!$('#ami-dest') && !$('#ami-add')) return;
    if ($('#ami-dest')) {
    $('#ami-dest').onclick = async () => {
      try { const h = await choisirDossier(); UI.message = `<span class="ok">Dossier de destination : ${esc(h.name)}</span>`; } catch (e) { if (e.name !== 'AbortError') UI.message = `<span class="err">${esc(e.message)}</span>`; }
      await rafraichirIndex();
      afficherTableau();
    };
    if ($('#ami-dest-auth')) $('#ami-dest-auth').onclick = async () => { await dossierDest(true); await rafraichirIndex(); afficherTableau(); };
    $('#ami-tel-lus').onchange = async (e) => { await ecrireOptions({ telechargerLus: e.target.checked }); afficherTableau(); };
    }
    if ($('#ami-add')) {
    const enregistrer = async (entrees, remplacer) => {
      const actuel = remplacer ? [] : await lirePortefeuille();
      const parSiren = new Map(actuel.map((p) => [p.siren, p]));
      let ajoutes = 0, maj = 0;
      for (const [siren, groupe] of entrees) {
        const p = parSiren.get(siren);
        if (p) { if (groupe !== null && groupe !== (p.groupe || '')) { p.groupe = groupe; maj++; } }
        else { parSiren.set(siren, { siren, nom: (res.dossiers[siren] || {}).nom || '', groupe: groupe || '' }); ajoutes++; }
      }
      await set(K_PORTEFEUILLE, [...parSiren.values()]);
      UI.message = '';
      await afficherTableau();
      root.querySelector('#ami-msg').textContent = `${ajoutes} SIREN ajouté(s), ${maj} groupe(s) mis à jour.`;
    };
    const depuisTexte = (texte, remplacer) => {
      const e = lireLignes(texte);
      if (!e.size) { $('#ami-msg').textContent = 'Aucun SIREN (9 chiffres) trouvé.'; return; }
      if (remplacer && !confirm(`Remplacer tout le portefeuille (${portefeuille.length} SIREN) par ces ${e.size} SIREN ?`)) return;
      enregistrer(e, remplacer);
    };
    $('#ami-add').onclick = () => depuisTexte($('#ami-ajout').value, false);
    $('#ami-replace').onclick = () => depuisTexte($('#ami-ajout').value, true);
    $('#ami-file-btn').onclick = () => $('#ami-file').click();
    $('#ami-file').onchange = async (e) => { const f = e.target.files[0]; if (f) depuisTexte(await f.text(), false); };
    root.querySelectorAll('[data-grp]').forEach((inp) => (inp.onchange = async () => {
      const liste = await lirePortefeuille();
      const p = liste.find((x) => x.siren === inp.dataset.grp);
      if (p) { p.groupe = inp.value.trim(); await set(K_PORTEFEUILLE, liste); }
      await afficherTableau();
    }));
    root.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
      const liste = (await lirePortefeuille()).filter((p) => p.siren !== b.dataset.del);
      await set(K_PORTEFEUILLE, liste);
      await afficherTableau();
    }));
    }
  }

  let rendu = null;
  function rafraichirBientot() {
    clearTimeout(rendu);
    rendu = setTimeout(() => { if (document.getElementById('ami-root') && !document.activeElement?.matches?.('#ami-root input, #ami-root textarea')) afficherTableau(); }, 150);
  }
  async function demarrer() {
    UI.message = '';
    if ((await verifierSession()) === 'expiree') return afficherTableau();
    let erreur = null;
    try {
      await lancerScan(rafraichirBientot);
    } catch (e) {
      erreur = e.message;
    }
    await rafraichirIndex().catch(() => {});
    if (erreur) UI.message = `<span class="err">${esc(erreur)}</span>`;
    const r = await lireResultats();
    if (/session expirée|reconnectez/i.test(String(erreur || '') + ' ' + String(r.interrompu || ''))) UI.session = 'expiree';
    await afficherTableau();
  }
  function fermer() {
    if (SCAN.running && !confirm('Un scan est en cours. Le fermer l’arrête. Continuer ?')) return;
    SCAN.stop = true;
    document.getElementById('ami-root')?.remove();
    clearInterval(tSession);
    document.documentElement.style.overflow = '';
    history.replaceState(null, '', location.pathname + location.search);
    bouton();
  }

  // Session impots.gouv : expirée si « Mes services » redirige vers la connexion ou n'a plus de jeton
  async function verifierSession() {
    try {
      const r = await fetch(BASE + '/mire/accueil.do', { credentials: 'include', redirect: 'manual' });
      if (r.type === 'opaqueredirect' || r.status === 401 || r.status === 403) UI.session = 'expiree';
      else { const h = await r.text(); UI.session = estConnexion(h) || !/injectTokens\(\s*"token"/.test(h) ? 'expiree' : 'ok'; }
    } catch { /* réseau : on ne conclut pas */ }
    return UI.session;
  }
  let tSession = null;
  async function ouvrir() {
    document.getElementById('ami-fab')?.remove();
    await verifierSession();
    await rafraichirIndex().catch(() => {});
    await afficherTableau();
    clearInterval(tSession);
    tSession = setInterval(async () => {
      if (!document.getElementById('ami-root')) return clearInterval(tSession);
      if (SCAN.running) return;
      const avant = UI.session;
      if ((await verifierSession()) !== avant) rafraichirBientot();
    }, 120000);
  }

  // Bouton d'accès : dans l'en-tête du site, à gauche de « Gérer mon espace » ; sinon bouton flottant
  async function bouton() {
    styles();
    const res = await lireResultats();
    const n = Object.values(res.dossiers || {}).reduce((s, d) => s + (d.nonLus || 0), 0);
    const titre = 'Ouvrir le tableau de bord de la messagerie — ' + (res.at ? 'dernier scan : ' + fmt(res.at) : 'jamais scanné');
    const contenu = '📬 Messagerie du portefeuille' + `<b class="ami-nb${n ? '' : ' zero'}" title="non lus">${n}</b>`;
    const clic = () => { history.replaceState(null, '', HASH); ouvrir(); };
    const gerer = [...document.querySelectorAll('header a, header button')].find((e) => /Gérer mon espace/.test(e.textContent));
    const li = gerer && gerer.closest('li');
    if (li) {
      document.getElementById('ami-fab')?.remove();
      let h = document.getElementById('ami-head-btn');
      if (!h) {
        const nli = document.createElement('li');
        nli.id = 'ami-head-li';
        h = document.createElement('button');
        h.id = 'ami-head-btn';
        h.type = 'button';
        nli.appendChild(h);
        li.parentNode.insertBefore(nli, li);
      }
      h.onclick = clic;
      h.innerHTML = contenu;
      h.title = titre;
      return;
    }
    let b = document.getElementById('ami-fab');
    if (!b) {
      b = document.createElement('button');
      b.id = 'ami-fab';
      document.body.appendChild(b);
    }
    b.onclick = () => { b.remove(); clic(); };
    b.innerHTML = '📬 Messagerie du portefeuille' + (n ? `<b>${n}</b>` : '');
    b.title = titre;
  }

  function route() {
    if (location.hash === HASH_SCAN) {
      history.replaceState(null, '', HASH);
      bouton();
      ouvrir().then(demarrer);
    } else if (location.hash === HASH) {
      bouton();
      ouvrir();
    } else if (!document.getElementById('ami-root')) {
      bouton();
    }
  }
  window.addEventListener('hashchange', route);
  ATM.onReady(route);
})();
