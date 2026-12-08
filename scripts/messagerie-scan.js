// ==UserScript==
// @name         Messagerie : messages non lus du portefeuille
// @namespace    https://nicolas.chassard/atelier-messagerie-impots
// @version      1.1.0
// @description  Tableau de bord des demandes avec message non lu (« Mes échanges ») pour une liste de SIREN classés en groupes, téléchargement des conversations (PDF + pièces jointes) dans un dossier du poste, export CSV.
// @author       Nicolas
// @match        https://cfspro.impots.gouv.fr/mire/accueil.do*
// @run-at       document-idle
// @noframes
// ==/UserScript==
// CHANGELOG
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
  const PAUSE_MS = 800;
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
  const ecrireOptions = async (o) => ATM.setValue(K_OPTIONS, { ...(await lireOptions()), ...o });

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
  async function sousDossier(dest, d) {
    return dest.getDirectoryHandle(nomFichier(`${d.nom || 'Dossier'} - ${d.siren}`), { create: true });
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
      service: c(2),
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
    const rowCount = parseInt((s.page.h.match(/id:"listeDemandesForm:listeDemandes"[^]*?rowCount:(\d+)/) || [])[1] || '0', 10);
    return { nom: s.nom, idDossier: s.idDossier, demandes, total: rowCount || demandes.length, partiel: rowCount > demandes.length };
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
  async function telechargerConversation(cadre, dest, d, dem, autoriserNonLu, onEtape) {
    const fdoc = cadre.contentDocument;
    const ligne = [...fdoc.querySelectorAll('tr[data-rk]')].find((tr) => (txt(tr.querySelector('td')) || '').includes(dem.numero));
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

  async function lancerScan(onProgress) {
    if (SCAN.running) return;
    const portefeuille = await lirePortefeuille();
    if (!portefeuille.length) throw new Error('Portefeuille vide : ajoutez des SIREN.');
    const opts = await lireOptions();
    const groupes = new Set(opts.groupesScan || []);
    const cibles = groupes.size ? portefeuille.filter((p) => groupes.has(groupeDe(p))) : portefeuille;
    if (!cibles.length) throw new Error('Aucune société dans les groupes cochés.');
    // Dossier de destination : obtenu ici, pendant le clic (Chrome peut redemander l'autorisation)
    let dest = null;
    if (opts.telechargerLus) dest = await dossierDest(true);
    Object.assign(SCAN, { running: true, stop: false, fait: 0, total: cibles.length, courant: '', telecharges: 0, erreursTel: 0 });
    const debut = Date.now();
    const precedent = await lireResultats();
    const dejaTel = (await ATM.getValue(K_TELECHARGES, {})) || {};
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
          const aTel = demandes.filter((x) => !x.nonLu && tel[x.numero] !== x.dernierMessage);
          if (aTel.length) {
            let cadre = null;
            try {
              cadre = await ouvrirCadre(d.siren);
              for (const x of aTel) {
                if (SCAN.stop) break;
                SCAN.courant = `${fiche.nom} · conversation ${x.numero}`;
                onProgress();
                try {
                  await telechargerConversation(cadre, dest, fiche, x, false, (e) => { SCAN.courant = `${fiche.nom} · ${e}`; onProgress(); });
                  tel[x.numero] = x.dernierMessage;
                  SCAN.telecharges++;
                  await ATM.setValue(K_TELECHARGES, dejaTel);
                } catch (e) {
                  SCAN.erreursTel++;
                  fiche.erreurTel = e.message;
                }
              }
            } catch (e) {
              SCAN.erreursTel++;
              fiche.erreurTel = e.message;
            } finally {
              cadre && cadre.remove();
            }
          }
        }
        res.dossiers[d.siren] = fiche;
        if (r.nom && r.nom !== d.nom) d.nom = r.nom;
        SCAN.fait++;
        await ATM.setValue(K_RESULTATS, res);
        onProgress();
        await sleep(PAUSE_MS);
      }
    } catch (e) {
      fatal = e;
    } finally {
      // Sociétés non scannées cette fois (autres groupes, arrêt, session expirée) : on garde leur dernier résultat
      for (const d of portefeuille) if (!res.dossiers[d.siren] && precedent.dossiers[d.siren]) res.dossiers[d.siren] = { ...precedent.dossiers[d.siren], groupe: d.groupe || '', ancien: true };
      res.enCours = false;
      res.duree = Date.now() - debut;
      res.scannes = SCAN.fait;
      res.telecharges = SCAN.telecharges;
      res.erreursTel = SCAN.erreursTel;
      res.sansDossierDest = !!opts.telechargerLus && !dest;
      res.interrompu = SCAN.stop ? 'Scan arrêté' : fatal ? fatal.message : null;
      await ATM.setValue(K_RESULTATS, res);
      await ATM.setValue(K_PORTEFEUILLE, portefeuille); // noms complétés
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

  // Téléchargement d'une conversation NON lue, sur demande (elle sera marquée comme lue par le site)
  async function telechargerNonLu(siren, numero) {
    const dest = await dossierDest(true);
    if (!dest) throw new Error('Choisissez d’abord le dossier de destination (section « Téléchargement »).');
    const token = await lireToken();
    const s = await selectionner(token, siren);
    if (s.erreur) throw new Error(s.erreur);
    const res = await lireResultats();
    const fiche = res.dossiers[siren] || { siren, nom: s.nom };
    fiche.nom = fiche.nom || s.nom;
    const dem = (lireDemandes(s.doc) || []).find((x) => x.numero === numero);
    if (!dem) throw new Error('Demande ' + numero + ' introuvable');
    const cadre = await ouvrirCadre(siren);
    try {
      const r = await telechargerConversation(cadre, dest, fiche, dem, true);
      // la demande est maintenant lue : mise à jour du tableau de bord et du suivi des téléchargements
      const tel = (await ATM.getValue(K_TELECHARGES, {})) || {};
      (tel[siren] = tel[siren] || {})[numero] = dem.dernierMessage;
      await ATM.setValue(K_TELECHARGES, tel);
      const x = (fiche.demandes || []).find((y) => y.numero === numero);
      if (x) { x.nonLu = false; x.nouveau = false; }
      fiche.nonLus = (fiche.demandes || []).filter((y) => y.nonLu).length;
      res.dossiers[siren] = fiche;
      await ATM.setValue(K_RESULTATS, res);
      return r;
    } finally {
      cadre.remove();
    }
  }

  // ---------------------------------------------------------------------------
  // Export CSV (séparateur ; et BOM UTF-8 pour Excel)
  // ---------------------------------------------------------------------------
  function exporterCsv(res, portefeuille, seulementNonLus) {
    const cols = ['Date du scan', 'Groupe', 'SIREN', 'Dossier', 'N° demande', 'Objet', 'Service', 'Canal', 'Statut', 'Date création', 'Dernier message le', 'Non lu', 'Nouveau depuis le scan précédent', 'Lien messagerie'];
    const cell = (v) => {
      const s = String(v ?? '');
      return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lignes = [cols];
    const token = tokenDuDom();
    for (const p of portefeuille) {
      const d = res.dossiers[p.siren];
      if (!d) continue;
      const g = p.groupe || '';
      const lien = lienDossier(d, token);
      const dem = (d.demandes || []).filter((x) => !seulementNonLus || x.nonLu);
      if (!dem.length && !seulementNonLus) lignes.push([fmt(d.lu), g, d.siren, d.nom, '', d.erreur ? 'ERREUR : ' + d.erreur : '(aucune demande)', '', '', '', '', '', '', '', lien]);
      for (const x of dem) lignes.push([fmt(d.lu), g, d.siren, d.nom, x.numero, x.objet, x.service, x.canal, x.statut, x.dateCreation, x.dernierMessage, x.nonLu ? 'oui' : 'non', x.nouveau ? 'oui' : '', lien]);
    }
    const csv = '﻿' + lignes.map((l) => l.map(cell).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `messagerie-impots-${new Date().toISOString().slice(0, 10)}${seulementNonLus ? '-non-lus' : ''}.csv`;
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
  #ami-fab{position:fixed;right:18px;bottom:96px;z-index:2147482000;background:#000091;color:#fff;border:0;border-radius:24px;padding:10px 16px;font:600 14px system-ui,Arial,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer}
  #ami-fab b{background:#c9191e;border-radius:10px;padding:0 7px;margin-left:6px}
  `;
  function styles() {
    if (document.getElementById('ami-style')) return;
    const st = document.createElement('style');
    st.id = 'ami-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  const UI = { filtre: '', seulementNonLus: true, tri: 'nonLus', groupe: '', message: '' };

  async function afficherTableau() {
    styles();
    let root = document.getElementById('ami-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'ami-root';
      document.body.appendChild(root);
      document.documentElement.style.overflow = 'hidden';
    }
    const portefeuille = await lirePortefeuille();
    const res = await lireResultats();
    const opts = await lireOptions();
    const destH = await idbGet('dest');
    const destOk = destH ? (await destH.queryPermission({ mode: 'readwrite' })) === 'granted' : false;
    const groupes = [...new Set(portefeuille.map(groupeDe))].sort((a, b) => a.localeCompare(b, 'fr'));
    const groupesScan = new Set((opts.groupesScan || []).filter((g) => groupes.includes(g)));
    const parGroupe = (g) => portefeuille.filter((p) => groupeDe(p) === g).length;
    const dansFiltre = (p) => !UI.groupe || groupeDe(p) === UI.groupe;
    const lignes = portefeuille.filter(dansFiltre).map((p) => ({ ...(res.dossiers[p.siren] || { siren: p.siren, nom: p.nom, jamais: true, nonLus: 0, demandes: [] }), groupe: p.groupe || '' }));
    const nbNonLus = lignes.reduce((n, d) => n + (d.nonLus || 0), 0);
    const nbDossiers = lignes.filter((d) => d.nonLus > 0).length;
    const nbNouveaux = lignes.reduce((n, d) => n + (d.demandes || []).filter((x) => x.nouveau).length, 0);
    const nbErreurs = lignes.filter((d) => d.erreur || d.erreurTel).length;
    const q = UI.filtre.toLowerCase();
    let vis = lignes.filter((d) => (!UI.seulementNonLus || d.nonLus > 0 || d.erreur || d.erreurTel) && (!q || (d.nom || '').toLowerCase().includes(q) || d.siren.includes(q)));
    vis.sort(UI.tri === 'nom' ? (a, b) => (a.nom || a.siren).localeCompare(b.nom || b.siren, 'fr') : UI.tri === 'groupe' ? (a, b) => groupeDe(a).localeCompare(groupeDe(b), 'fr') || (a.nom || '').localeCompare(b.nom || '', 'fr') : (a, b) => (b.nonLus || 0) - (a.nonLus || 0) || (a.nom || '').localeCompare(b.nom || '', 'fr'));
    const token = tokenDuDom();
    const nbCibles = groupesScan.size ? portefeuille.filter((p) => groupesScan.has(groupeDe(p))).length : portefeuille.length;
    const statut = SCAN.running
      ? `${SCAN.fait}/${SCAN.total} · ${esc(SCAN.courant)}${SCAN.telecharges ? ` · ${SCAN.telecharges} conversation(s) enregistrée(s)` : ''}`
      : UI.message || (res.interrompu ? `<span class="err">${esc(res.interrompu)}</span>` : res.duree ? `Scan de ${res.scannes ?? '?'} dossier(s) en ${Math.round(res.duree / 1000)} s${res.telecharges ? ` · <span class="ok">${res.telecharges} conversation(s) enregistrée(s)</span>` : ''}${res.erreursTel ? ` · <span class="err">${res.erreursTel} téléchargement(s) en erreur</span>` : ''}${res.sansDossierDest ? ' · <span class="err">aucun téléchargement : dossier de destination non autorisé</span>' : ''}` : '');

    root.innerHTML = `
      <div class="ami-top"><h1>📬 Messagerie du portefeuille</h1>
        <span>${res.at ? 'Dernier scan : ' + esc(fmt(res.at)) : 'Jamais scanné'}</span>
        <button id="ami-close">Fermer</button></div>
      <div class="ami-wrap">
        <div class="kpis" style="margin-bottom:16px">
          <div class="kpi ${nbNonLus ? 'alert' : ''}"><b>${nbNonLus}</b>demande(s) avec message non lu</div>
          <div class="kpi"><b>${nbDossiers}</b>dossier(s) concerné(s) sur ${lignes.length}${UI.groupe ? ' (' + esc(UI.groupe) + ')' : ''}</div>
          <div class="kpi"><b>${nbNouveaux}</b>nouveau(x) depuis le scan précédent</div>
          <div class="kpi ${nbErreurs ? 'alert' : ''}"><b>${nbErreurs}</b>dossier(s) en erreur</div>
        </div>
        <div class="ami-card">
          <div class="row chips" style="margin-bottom:10px"><b>Scanner :</b>
            <label class="${groupesScan.size ? '' : 'on'}"><input type="checkbox" data-gscan="" ${groupesScan.size ? '' : 'checked'}>Toutes les sociétés (${portefeuille.length})</label>
            ${groupes.map((g) => `<label class="${groupesScan.has(g) ? 'on' : ''}"><input type="checkbox" data-gscan="${esc(g)}" ${groupesScan.has(g) ? 'checked' : ''}>${esc(g)} (${parGroupe(g)})</label>`).join('')}
          </div>
          <div class="row">
            <button class="pri" id="ami-scan" ${SCAN.running ? 'disabled' : ''}>${SCAN.running ? 'Scan en cours…' : `🔄 Scanner ${nbCibles} société(s)`}</button>
            ${SCAN.running ? '<button id="ami-stop">Arrêter</button>' : ''}
            <button id="ami-csv-nl">⬇ CSV des non lus</button>
            <button id="ami-csv-all">⬇ CSV de toutes les demandes</button>
            <span class="muted" id="ami-status">${statut}</span>
          </div>
          ${SCAN.running ? `<div class="bar"><i style="width:${SCAN.total ? (100 * SCAN.fait) / SCAN.total : 0}%"></i></div>` : ''}
          <p class="muted" style="margin:10px 0 0">Le scan lit la liste « Mes échanges » de chaque dossier sans ouvrir les conversations non lues : rien n'est marqué comme lu. ${opts.telechargerLus ? 'Les conversations déjà lues, nouvelles ou modifiées, sont enregistrées dans le dossier de destination.' : ''} Il change le dossier en cours de la session, comme un choix de dossier à la main.</p>
        </div>
        <div class="ami-card">
          <div class="row" style="margin-bottom:10px">
            <input type="search" id="ami-q" placeholder="Filtrer par nom ou SIREN" value="${esc(UI.filtre)}">
            <select id="ami-g"><option value="">Tous les groupes</option>${groupes.map((g) => `<option ${UI.groupe === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
            <label><input type="checkbox" id="ami-only" ${UI.seulementNonLus ? 'checked' : ''}> Seulement les dossiers avec non lus (ou en erreur)</label>
            <span class="muted">${vis.length} dossier(s) affiché(s)</span>
          </div>
          <table><thead><tr><th data-tri="nom">Dossier</th><th data-tri="groupe">Groupe</th><th data-tri="nonLus">Non lus</th><th>Demandes avec message non lu</th><th>Lu le</th><th></th></tr></thead><tbody>
          ${vis.map((d) => `<tr class="${d.nonLus ? 'unread' : ''}">
            <td>${esc(d.nom || '(nom lu au prochain scan)')}<div class="muted" style="font-weight:400">${esc(d.siren)}</div></td>
            <td>${d.groupe ? `<span class="pill grp">${esc(d.groupe)}</span>` : ''}</td>
            <td>${d.nonLus ? `<span class="pill red">${d.nonLus}</span>` : '<span class="pill">0</span>'}</td>
            <td>${d.erreur ? `<div class="err">⚠ ${esc(d.erreur)}</div>` : ''}${d.erreurTel ? `<div class="err">⚠ Téléchargement : ${esc(d.erreurTel)}</div>` : ''}${d.jamais ? '<span class="muted">Pas encore scanné</span>' : ''}${d.partiel ? `<div><span class="pill warn">plus de ${d.demandes.length} demandes</span> <span class="muted">seule la 1re page a été lue</span></div>` : ''}
              ${(d.demandes || []).filter((x) => x.nonLu).map((x) => `<div class="dem">${x.nouveau ? '<span class="pill new">nouveau</span> ' : ''}${esc(x.objet)} <span class="muted">· ${esc(x.service)} · n° ${esc(x.numero)} · dernier message le ${esc(x.dernierMessage)} · ${esc(x.statut)}</span> <button class="sm" data-dl="${esc(d.siren)}|${esc(x.numero)}" title="Ouvre la conversation (elle sera marquée comme lue) et l'enregistre en PDF avec ses pièces jointes">⬇ Télécharger</button></div>`).join('')}
              ${d.ancien ? `<div class="muted">Résultat du scan du ${esc(fmt(d.lu))} (non relu au dernier scan)</div>` : ''}</td>
            <td class="muted" style="font-weight:400">${esc(fmt(d.lu))}</td>
            <td style="white-space:nowrap">${token ? `<button data-open="${esc(lienDossier(d, token))}" title="Ouvre « Mes échanges » de ce dossier dans un nouvel onglet">Ouvrir la messagerie ↗</button>` : ''}</td>
          </tr>`).join('') || `<tr><td colspan="6" class="muted">${portefeuille.length ? 'Aucun dossier avec message non lu.' : 'Ajoutez des SIREN au portefeuille ci-dessous.'}</td></tr>`}
          </tbody></table>
        </div>
        <div class="ami-card">
          <h2>Téléchargement des conversations</h2>
          <div class="row">
            <span>Dossier de destination : ${destH ? `<b>${esc(destH.name)}</b> ${destOk ? '<span class="ok">✔ autorisé</span>' : '<span class="err">accès à réautoriser (fait au prochain scan, ou bouton ci-contre)</span>'}` : '<span class="err">aucun</span>'}</span>
            <button id="ami-dest">${destH ? 'Changer de dossier…' : 'Choisir le dossier…'}</button>
            ${destH && !destOk ? '<button id="ami-dest-auth">Réautoriser</button>' : ''}
          </div>
          <label style="display:block;margin-top:8px"><input type="checkbox" id="ami-tel-lus" ${opts.telechargerLus ? 'checked' : ''}> Au scan, enregistrer les conversations déjà lues, nouvelles ou modifiées depuis le dernier enregistrement (PDF + pièces jointes + accusés de réception)</label>
          <p class="muted" style="margin:8px 0 0">Un sous-dossier « Nom - SIREN » par société. Fichiers : « AAAA-MM-JJ - n° - objet.pdf » (date de création de la demande : une conversation modifiée remplace son PDF) et « AAAA-MM-JJ - n° - PJ - nom du fichier ». Les conversations non lues ne sont jamais ouvertes automatiquement : bouton « ⬇ Télécharger » sur la ligne.</p>
        </div>
        <div class="ami-card">
          <details ${portefeuille.length ? '' : 'open'}><summary>Portefeuille (${portefeuille.length} SIREN, ${groupes.length} groupe(s))</summary>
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
          </details>
        </div>
        <p class="muted">Atelier Messagerie impôts · extension ${esc(ATM.extVersion || '')} · modules ${esc(ATM.build || '')}</p>
      </div>`;

    const $ = (s) => root.querySelector(s);
    const message = (m) => { UI.message = m; const st = $('#ami-status'); if (st) st.innerHTML = m; };
    $('#ami-close').onclick = fermer;
    $('#ami-scan').onclick = demarrer;
    if ($('#ami-stop')) $('#ami-stop').onclick = () => { SCAN.stop = true; };
    const filtrePortefeuille = () => portefeuille.filter(dansFiltre);
    $('#ami-csv-nl').onclick = () => exporterCsv(res, filtrePortefeuille(), true);
    $('#ami-csv-all').onclick = () => exporterCsv(res, filtrePortefeuille(), false);
    let t;
    $('#ami-q').oninput = (e) => { clearTimeout(t); UI.filtre = e.target.value; t = setTimeout(() => afficherTableau().then(() => { const i = root.querySelector('#ami-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }), 200); };
    $('#ami-g').onchange = (e) => { UI.groupe = e.target.value; afficherTableau(); };
    $('#ami-only').onchange = (e) => { UI.seulementNonLus = e.target.checked; afficherTableau(); };
    root.querySelectorAll('th[data-tri]').forEach((th) => (th.onclick = () => { UI.tri = th.dataset.tri; afficherTableau(); }));
    root.querySelectorAll('[data-gscan]').forEach((cb) => (cb.onchange = async () => {
      const g = cb.dataset.gscan;
      let sel = new Set(groupesScan);
      if (!g) sel = new Set();
      else if (cb.checked) sel.add(g);
      else sel.delete(g);
      await ecrireOptions({ groupesScan: [...sel] });
      afficherTableau();
    }));
    // Ouverture synchrone au clic (pas de blocage de fenêtre surgissante) ; le dossier devient le dossier en cours de la session.
    root.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => window.open(b.dataset.open, '_blank', 'noopener')));
    root.querySelectorAll('[data-dl]').forEach((b) => (b.onclick = async () => {
      const [siren, numero] = b.dataset.dl.split('|');
      if (SCAN.running) return;
      if (!confirm(`Télécharger la demande n° ${numero} ?\n\nPour lire son contenu, la conversation va être ouverte : elle sera marquée comme LUE sur impots.gouv.fr.`)) return;
      b.disabled = true;
      b.textContent = 'Téléchargement…';
      try {
        const r = await telechargerNonLu(siren, numero);
        UI.message = `<span class="ok">Demande ${esc(numero)} enregistrée${r.nbPj ? ` avec ${r.nbPj} pièce(s) jointe(s)` : ''}${r.erreursPj ? ` (${r.erreursPj} pièce(s) jointe(s) en erreur)` : ''}.</span>`;
      } catch (e) {
        UI.message = `<span class="err">Demande ${esc(numero)} : ${esc(e.message)}</span>`;
      }
      afficherTableau();
    }));
    $('#ami-dest').onclick = async () => {
      try { const h = await choisirDossier(); UI.message = `<span class="ok">Dossier de destination : ${esc(h.name)}</span>`; } catch (e) { if (e.name !== 'AbortError') UI.message = `<span class="err">${esc(e.message)}</span>`; }
      afficherTableau();
    };
    if ($('#ami-dest-auth')) $('#ami-dest-auth').onclick = async () => { await dossierDest(true); afficherTableau(); };
    $('#ami-tel-lus').onchange = async (e) => { await ecrireOptions({ telechargerLus: e.target.checked }); afficherTableau(); };

    const enregistrer = async (entrees, remplacer) => {
      const actuel = remplacer ? [] : await lirePortefeuille();
      const parSiren = new Map(actuel.map((p) => [p.siren, p]));
      let ajoutes = 0, maj = 0;
      for (const [siren, groupe] of entrees) {
        const p = parSiren.get(siren);
        if (p) { if (groupe !== null && groupe !== (p.groupe || '')) { p.groupe = groupe; maj++; } }
        else { parSiren.set(siren, { siren, nom: (res.dossiers[siren] || {}).nom || '', groupe: groupe || '' }); ajoutes++; }
      }
      await ATM.setValue(K_PORTEFEUILLE, [...parSiren.values()]);
      UI.message = '';
      await afficherTableau();
      root.querySelector('details').open = true;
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
      if (p) { p.groupe = inp.value.trim(); await ATM.setValue(K_PORTEFEUILLE, liste); }
      await afficherTableau();
      root.querySelector('details').open = true;
    }));
    root.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
      const liste = (await lirePortefeuille()).filter((p) => p.siren !== b.dataset.del);
      await ATM.setValue(K_PORTEFEUILLE, liste);
      await afficherTableau();
      root.querySelector('details').open = true;
    }));
  }

  let rendu = null;
  function rafraichirBientot() {
    clearTimeout(rendu);
    rendu = setTimeout(() => { if (document.getElementById('ami-root') && !document.activeElement?.matches?.('#ami-root input, #ami-root textarea')) afficherTableau(); }, 150);
  }
  async function demarrer() {
    UI.message = '';
    let erreur = null;
    try {
      await lancerScan(rafraichirBientot);
    } catch (e) {
      erreur = e.message;
    }
    if (erreur) UI.message = `<span class="err">${esc(erreur)}</span>`;
    await afficherTableau();
  }
  function fermer() {
    if (SCAN.running && !confirm('Un scan est en cours. Le fermer l’arrête. Continuer ?')) return;
    SCAN.stop = true;
    document.getElementById('ami-root')?.remove();
    document.documentElement.style.overflow = '';
    history.replaceState(null, '', location.pathname + location.search);
    bouton();
  }

  async function bouton() {
    styles();
    let b = document.getElementById('ami-fab');
    if (!b) {
      b = document.createElement('button');
      b.id = 'ami-fab';
      b.onclick = () => { history.replaceState(null, '', HASH); b.remove(); afficherTableau(); };
      document.body.appendChild(b);
    }
    const res = await lireResultats();
    const n = Object.values(res.dossiers || {}).reduce((s, d) => s + (d.nonLus || 0), 0);
    b.innerHTML = '📬 Messagerie du portefeuille' + (n ? `<b>${n}</b>` : '');
    b.title = res.at ? 'Dernier scan : ' + fmt(res.at) : 'Jamais scanné';
  }

  function route() {
    if (location.hash === HASH_SCAN) {
      history.replaceState(null, '', HASH);
      document.getElementById('ami-fab')?.remove();
      afficherTableau().then(demarrer);
    } else if (location.hash === HASH) {
      document.getElementById('ami-fab')?.remove();
      afficherTableau();
    } else if (!document.getElementById('ami-root')) {
      bouton();
    }
  }
  window.addEventListener('hashchange', route);
  ATM.onReady(route);
})();
