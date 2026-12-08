// ==UserScript==
// @name         Messagerie : messages non lus du portefeuille
// @namespace    https://nicolas.chassard/atelier-messagerie-impots
// @version      1.0.0
// @description  Tableau de bord des demandes avec message non lu (« Mes échanges ») pour une liste de SIREN, sans ouvrir les conversations. Export CSV.
// @author       Nicolas
// @match        https://cfspro.impots.gouv.fr/mire/accueil.do*
// @run-at       document-idle
// @noframes
// ==/UserScript==
// CHANGELOG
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
// Aucune conversation n'est dépliée : rien n'est marqué comme lu côté DGFiP.
// Le scan change le dossier « en cours » de la session (comme un choix de dossier à la main).

(function () {
  'use strict';

  const BASE = 'https://cfspro.impots.gouv.fr';
  const IDTH = 'messagerie.gaia2.messagerie';
  const K_PORTEFEUILLE = 'ami-portefeuille';
  const K_RESULTATS = 'ami-resultats';
  const PAUSE_MS = 800;
  const HASH = '#atelier-messagerie';
  const HASH_SCAN = '#atelier-messagerie-scan';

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

  // ---------------------------------------------------------------------------
  // Données (stockage de l'extension, sur ce poste uniquement)
  // ---------------------------------------------------------------------------
  const lirePortefeuille = async () => (await ATM.getValue(K_PORTEFEUILLE, [])) || [];
  const lireResultats = async () => (await ATM.getValue(K_RESULTATS, null)) || { at: null, dossiers: {} };

  // Tous les numéros à 9 chiffres d'un texte (collage Excel, CSV, liste libre ; espaces tolérés : « 917 799 348 »).
  function extraireSirens(texte) {
    const vus = new Set();
    for (const m of String(texte).replace(/(\d)[ . ](?=\d)/g, '$1').matchAll(/(?<!\d)(\d{9})(?!\d)/g)) vus.add(m[1]);
    return [...vus];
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

  function lireDemandes(doc) {
    const grid = doc.getElementById('listeDemandesForm:listeDemandes');
    if (!grid) return null;
    return [...grid.querySelectorAll('tbody tr[data-rk]')].map((tr) => {
      const td = [...tr.querySelectorAll(':scope > td')];
      const c = (i) => txt(td[i]);
      // Objet complet : infobulle PrimeFaces liée par aria-describedby (sinon texte tronqué de la cellule)
      let objet = c(1);
      const span = td[1] && td[1].querySelector('span[aria-describedby]');
      if (span) {
        const tip = doc.getElementById(span.getAttribute('aria-describedby'));
        if (tip && txt(tip)) objet = txt(tip);
      }
      // L'infobulle reprend parfois le début tronqué (« … Professionne... ») avant le texte complet : on garde le complet
      // et se termine par le badge « nouveau » du site (repris à part dans nonLu)
      objet = objet.replace(/\s+nouveau$/i, '');
      const m = objet.match(/^(.{8,}?)(?:\.\.\.|…)\s+(.+)$/);
      if (m && m[2].startsWith(m[1])) objet = m[2];
      return {
        numero: (c(0).match(/\d{5,}/) || [c(0)])[0],
        objet,
        service: c(2),
        canal: c(3),
        statut: c(4),
        dateCreation: c(5),
        dernierMessage: c(6),
        nonLu: tr.classList.contains('listeDemandeHeaderDmdWithUnreadMsg'),
      };
    });
  }

  async function scannerDossier(token, siren) {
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
    // Contrôle : la messagerie affichée est bien celle du dossier demandé
    const affiche = (txt(doc.body).match(/SIREN\s*:\s*(\d{9})/) || [])[1];
    if (affiche !== siren) return { nom, idDossier, erreur: `Le site a affiché un autre dossier (${affiche || 'inconnu'}) : relancer le scan` };
    const demandes = lireDemandes(doc);
    if (!demandes) return { nom, idDossier, erreur: 'Tableau « Mes échanges » introuvable' };
    const rowCount = parseInt((page.h.match(/id:"listeDemandesForm:listeDemandes"[^]*?rowCount:(\d+)/) || [])[1] || '0', 10);
    return { nom, idDossier, demandes, total: rowCount || demandes.length, partiel: rowCount > demandes.length };
  }

  // ---------------------------------------------------------------------------
  // Scan du portefeuille
  // ---------------------------------------------------------------------------
  const SCAN = { running: false, stop: false, fait: 0, total: 0, courant: '' };

  async function lancerScan(onProgress) {
    if (SCAN.running) return;
    const portefeuille = await lirePortefeuille();
    if (!portefeuille.length) throw new Error('Portefeuille vide : ajoutez des SIREN.');
    Object.assign(SCAN, { running: true, stop: false, fait: 0, total: portefeuille.length, courant: '' });
    const debut = Date.now();
    const precedent = await lireResultats();
    const res = { at: new Date().toISOString(), enCours: true, dossiers: {} };
    let fatal = null;
    try {
      const token = await lireToken();
      for (const d of portefeuille) {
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
          // une coupure passagère : une seconde tentative
          await sleep(3000);
          try { r = await scannerDossier(token, d.siren); } catch (e2) { if (e2.fatal) { fatal = e2; break; } r = { erreur: e2.message }; }
        }
        const demandes = (r.demandes || []).map((x) => ({ ...x, nouveau: x.nonLu && !dejaNonLus.has(x.numero) && !!avant.lu }));
        res.dossiers[d.siren] = {
          siren: d.siren,
          nom: r.nom || d.nom || avant.nom || '',
          idDossier: r.idDossier || avant.idDossier || '',
          lu: r.erreur ? avant.lu || null : new Date().toISOString(),
          erreur: r.erreur || null,
          total: r.total || 0,
          partiel: !!r.partiel,
          nonLus: demandes.filter((x) => x.nonLu).length,
          demandes: r.erreur ? avant.demandes || [] : demandes,
        };
        if (r.nom && r.nom !== d.nom) d.nom = r.nom;
        SCAN.fait++;
        await ATM.setValue(K_RESULTATS, res);
        onProgress();
        await sleep(PAUSE_MS);
      }
    } catch (e) {
      fatal = e;
    } finally {
      // Dossiers non lus pendant ce scan (arrêt, session expirée) : on garde le résultat précédent
      for (const d of portefeuille) if (!res.dossiers[d.siren] && precedent.dossiers[d.siren]) res.dossiers[d.siren] = { ...precedent.dossiers[d.siren], ancien: true };
      res.enCours = false;
      res.duree = Date.now() - debut;
      res.interrompu = SCAN.stop ? 'Scan arrêté' : fatal ? fatal.message : null;
      await ATM.setValue(K_RESULTATS, res);
      await ATM.setValue(K_PORTEFEUILLE, portefeuille); // noms complétés
      SCAN.running = false;
      SCAN.courant = '';
      onProgress();
    }
    const nonLus = Object.values(res.dossiers).reduce((n, x) => n + (x.nonLus || 0), 0);
    const avec = Object.values(res.dossiers).filter((x) => x.nonLus > 0).length;
    ATM.chrome('notifications.create', {
      title: 'Messagerie impots.gouv',
      message: res.interrompu
        ? `Scan interrompu : ${res.interrompu}`
        : nonLus ? `${nonLus} demande(s) avec message non lu dans ${avec} dossier(s).` : 'Aucun message non lu dans le portefeuille.',
    }).catch(() => {});
    return res;
  }

  // ---------------------------------------------------------------------------
  // Export CSV (séparateur ; et BOM UTF-8 pour Excel)
  // ---------------------------------------------------------------------------
  function exporterCsv(res, portefeuille, seulementNonLus) {
    const cols = ['Date du scan', 'SIREN', 'Dossier', 'N° demande', 'Objet', 'Service', 'Canal', 'Statut', 'Date création', 'Dernier message le', 'Non lu', 'Nouveau depuis le scan précédent', 'Lien messagerie'];
    const cell = (v) => {
      const s = String(v ?? '');
      return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lignes = [cols];
    const token = tokenDuDom();
    for (const p of portefeuille) {
      const d = res.dossiers[p.siren];
      if (!d) continue;
      const lien = lienDossier(d, token);
      const dem = (d.demandes || []).filter((x) => !seulementNonLus || x.nonLu);
      if (!dem.length && !seulementNonLus) lignes.push([fmt(d.lu), d.siren, d.nom, '', d.erreur ? 'ERREUR : ' + d.erreur : '(aucune demande)', '', '', '', '', '', '', '', lien]);
      for (const x of dem) lignes.push([fmt(d.lu), d.siren, d.nom, x.numero, x.objet, x.service, x.canal, x.statut, x.dateCreation, x.dernierMessage, x.nonLu ? 'oui' : 'non', x.nouveau ? 'oui' : '', lien]);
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
  #ami-root .dem{margin:2px 0;font-weight:700}
  #ami-root .dem span{font-weight:400}
  #ami-root textarea{width:100%;min-height:90px;font:13px Consolas,monospace;padding:8px;border:1px solid #ccc;border-radius:4px}
  #ami-root input[type=search]{padding:6px 10px;border:1px solid #ccc;border-radius:4px;min-width:260px}
  #ami-root .bar{height:6px;background:#e5e5f4;border-radius:3px;overflow:hidden;margin-top:8px}
  #ami-root .bar i{display:block;height:100%;background:#000091;transition:width .3s}
  #ami-root .err{color:#c9191e}
  #ami-root details summary{cursor:pointer;font-weight:600}
  #ami-fab{position:fixed;right:18px;bottom:18px;z-index:2147482000;background:#000091;color:#fff;border:0;border-radius:24px;padding:10px 16px;font:600 14px system-ui,Arial,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer}
  #ami-fab b{background:#c9191e;border-radius:10px;padding:0 7px;margin-left:6px}
  `;
  function styles() {
    if (document.getElementById('ami-style')) return;
    const st = document.createElement('style');
    st.id = 'ami-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  const UI = { filtre: '', seulementNonLus: true, tri: 'nonLus' };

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
    const lignes = portefeuille.map((p) => res.dossiers[p.siren] || { siren: p.siren, nom: p.nom, jamais: true, nonLus: 0, demandes: [] });
    const nbNonLus = lignes.reduce((n, d) => n + (d.nonLus || 0), 0);
    const nbDossiers = lignes.filter((d) => d.nonLus > 0).length;
    const nbNouveaux = lignes.reduce((n, d) => n + (d.demandes || []).filter((x) => x.nouveau).length, 0);
    const nbErreurs = lignes.filter((d) => d.erreur).length;
    const q = UI.filtre.toLowerCase();
    let vis = lignes.filter((d) => (!UI.seulementNonLus || d.nonLus > 0 || d.erreur) && (!q || (d.nom || '').toLowerCase().includes(q) || d.siren.includes(q)));
    vis.sort(UI.tri === 'nom' ? (a, b) => (a.nom || a.siren).localeCompare(b.nom || b.siren, 'fr') : (a, b) => (b.nonLus || 0) - (a.nonLus || 0) || (a.nom || '').localeCompare(b.nom || '', 'fr'));
    const token = tokenDuDom();

    root.innerHTML = `
      <div class="ami-top"><h1>📬 Messagerie du portefeuille</h1>
        <span>${res.at ? 'Dernier scan : ' + esc(fmt(res.at)) : 'Jamais scanné'}</span>
        <button id="ami-close">Fermer</button></div>
      <div class="ami-wrap">
        <div class="kpis" style="margin-bottom:16px">
          <div class="kpi ${nbNonLus ? 'alert' : ''}"><b>${nbNonLus}</b>demande(s) avec message non lu</div>
          <div class="kpi"><b>${nbDossiers}</b>dossier(s) concerné(s) sur ${portefeuille.length}</div>
          <div class="kpi"><b>${nbNouveaux}</b>nouveau(x) depuis le scan précédent</div>
          <div class="kpi ${nbErreurs ? 'alert' : ''}"><b>${nbErreurs}</b>dossier(s) en erreur</div>
        </div>
        <div class="ami-card">
          <div class="row">
            <button class="pri" id="ami-scan" ${SCAN.running ? 'disabled' : ''}>${SCAN.running ? 'Scan en cours…' : '🔄 Scanner le portefeuille'}</button>
            ${SCAN.running ? '<button id="ami-stop">Arrêter</button>' : ''}
            <button id="ami-csv-nl">⬇ CSV des non lus</button>
            <button id="ami-csv-all">⬇ CSV de toutes les demandes</button>
            <span class="muted" id="ami-status">${SCAN.running ? `${SCAN.fait}/${SCAN.total} · ${esc(SCAN.courant)}` : res.interrompu ? `<span class="err">${esc(res.interrompu)}</span>` : res.duree ? `Scan de ${portefeuille.length} dossier(s) en ${Math.round(res.duree / 1000)} s` : ''}</span>
          </div>
          ${SCAN.running ? `<div class="bar"><i style="width:${SCAN.total ? (100 * SCAN.fait) / SCAN.total : 0}%"></i></div>` : ''}
          <p class="muted" style="margin:10px 0 0">Le scan lit la liste « Mes échanges » de chaque dossier sans ouvrir les conversations : rien n'est marqué comme lu. Il change le dossier en cours de la session, comme un choix de dossier à la main.</p>
        </div>
        <div class="ami-card">
          <div class="row" style="margin-bottom:10px">
            <input type="search" id="ami-q" placeholder="Filtrer par nom ou SIREN" value="${esc(UI.filtre)}">
            <label><input type="checkbox" id="ami-only" ${UI.seulementNonLus ? 'checked' : ''}> Seulement les dossiers avec non lus (ou en erreur)</label>
            <span class="muted">${vis.length} dossier(s) affiché(s)</span>
          </div>
          <table><thead><tr><th data-tri="nom">Dossier</th><th data-tri="nonLus">Non lus</th><th>Demandes avec message non lu</th><th>Lu le</th><th></th></tr></thead><tbody>
          ${vis.map((d) => `<tr class="${d.nonLus ? 'unread' : ''}">
            <td>${esc(d.nom || '(nom lu au prochain scan)')}<div class="muted" style="font-weight:400">${esc(d.siren)}</div></td>
            <td>${d.nonLus ? `<span class="pill red">${d.nonLus}</span>` : '<span class="pill">0</span>'}</td>
            <td>${d.erreur ? `<div class="err">⚠ ${esc(d.erreur)}</div>` : ''}${d.jamais ? '<span class="muted">Pas encore scanné</span>' : ''}${d.partiel ? `<div><span class="pill warn">plus de ${d.demandes.length} demandes</span> <span class="muted">seule la 1re page a été lue</span></div>` : ''}
              ${(d.demandes || []).filter((x) => x.nonLu).map((x) => `<div class="dem">${x.nouveau ? '<span class="pill new">nouveau</span> ' : ''}${esc(x.objet)} <span class="muted">· ${esc(x.service)} · n° ${esc(x.numero)} · dernier message le ${esc(x.dernierMessage)} · ${esc(x.statut)}</span></div>`).join('')}
              ${d.ancien ? '<div class="muted">Non relu lors du dernier scan (résultat précédent)</div>' : ''}</td>
            <td class="muted" style="font-weight:400">${esc(fmt(d.lu))}</td>
            <td style="white-space:nowrap">${token ? `<button data-open="${esc(lienDossier(d, token))}" title="Ouvre « Mes échanges » de ce dossier dans un nouvel onglet">Ouvrir la messagerie ↗</button>` : ''}</td>
          </tr>`).join('') || `<tr><td colspan="5" class="muted">${portefeuille.length ? 'Aucun dossier avec message non lu.' : 'Ajoutez des SIREN au portefeuille ci-dessous.'}</td></tr>`}
          </tbody></table>
        </div>
        <div class="ami-card">
          <details ${portefeuille.length ? '' : 'open'}><summary>Portefeuille (${portefeuille.length} SIREN)</summary>
            <p class="muted">Collez des SIREN (un par ligne, ou une colonne copiée depuis Excel, ou un fichier CSV/texte). Les noms sont lus sur impots.gouv au scan. La liste reste sur ce poste.</p>
            <textarea id="ami-ajout" placeholder="917799348&#10;100479070"></textarea>
            <div class="row" style="margin:8px 0">
              <button class="pri" id="ami-add">Ajouter</button>
              <button id="ami-replace">Remplacer toute la liste</button>
              <label><button id="ami-file-btn" type="button">Importer un fichier…</button><input type="file" id="ami-file" accept=".csv,.txt,text/plain,text/csv" hidden></label>
              <span class="muted" id="ami-msg"></span>
            </div>
            <table><thead><tr><th>SIREN</th><th>Dossier</th><th></th></tr></thead><tbody>
              ${portefeuille.map((p) => `<tr><td>${esc(p.siren)}</td><td>${esc(p.nom || '')}</td><td><button data-del="${esc(p.siren)}">Retirer</button></td></tr>`).join('')}
            </tbody></table>
          </details>
        </div>
        <p class="muted">Atelier Messagerie impôts · extension ${esc(ATM.extVersion || '')} · modules ${esc(ATM.build || '')}</p>
      </div>`;

    const $ = (s) => root.querySelector(s);
    $('#ami-close').onclick = fermer;
    $('#ami-scan').onclick = demarrer;
    if ($('#ami-stop')) $('#ami-stop').onclick = () => { SCAN.stop = true; };
    $('#ami-csv-nl').onclick = () => exporterCsv(res, portefeuille, true);
    $('#ami-csv-all').onclick = () => exporterCsv(res, portefeuille, false);
    let t;
    $('#ami-q').oninput = (e) => { clearTimeout(t); UI.filtre = e.target.value; t = setTimeout(() => afficherTableau().then(() => { const i = root.querySelector('#ami-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }), 200); };
    $('#ami-only').onchange = (e) => { UI.seulementNonLus = e.target.checked; afficherTableau(); };
    // Ouverture synchrone au clic (pas de blocage de fenêtre surgissante) ; le dossier devient le dossier en cours de la session.
    root.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => window.open(b.dataset.open, '_blank', 'noopener')));
    root.querySelectorAll('th[data-tri]').forEach((th) => (th.onclick = () => { UI.tri = th.dataset.tri; afficherTableau(); }));
    const enregistrer = async (sirens, remplacer) => {
      const actuel = remplacer ? [] : await lirePortefeuille();
      const connus = new Set(actuel.map((p) => p.siren));
      const ajoutes = sirens.filter((s) => !connus.has(s));
      const liste = [...actuel, ...ajoutes.map((s) => ({ siren: s, nom: (res.dossiers[s] || {}).nom || '' }))];
      await ATM.setValue(K_PORTEFEUILLE, liste);
      await afficherTableau();
      root.querySelector('#ami-msg').textContent = `${ajoutes.length} SIREN ajouté(s)${sirens.length - ajoutes.length ? `, ${sirens.length - ajoutes.length} déjà présent(s)` : ''}.`;
    };
    $('#ami-add').onclick = () => {
      const s = extraireSirens($('#ami-ajout').value);
      if (!s.length) { $('#ami-msg').textContent = 'Aucun SIREN (9 chiffres) trouvé.'; return; }
      enregistrer(s, false);
    };
    $('#ami-replace').onclick = () => {
      const s = extraireSirens($('#ami-ajout').value);
      if (!s.length) { $('#ami-msg').textContent = 'Aucun SIREN (9 chiffres) trouvé.'; return; }
      if (confirm(`Remplacer tout le portefeuille (${portefeuille.length} SIREN) par ces ${s.length} SIREN ?`)) enregistrer(s, true);
    };
    $('#ami-file-btn').onclick = () => $('#ami-file').click();
    $('#ami-file').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const s = extraireSirens(await f.text());
      if (!s.length) { $('#ami-msg').textContent = 'Aucun SIREN (9 chiffres) dans ce fichier.'; return; }
      enregistrer(s, false);
    };
    root.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
      const liste = (await lirePortefeuille()).filter((p) => p.siren !== b.dataset.del);
      await ATM.setValue(K_PORTEFEUILLE, liste);
      afficherTableau();
    }));
  }

  let rendu = null;
  function rafraichirBientot() {
    clearTimeout(rendu);
    rendu = setTimeout(() => { if (document.getElementById('ami-root')) afficherTableau(); }, 150);
  }
  async function demarrer() {
    let erreur = null;
    try {
      await lancerScan(rafraichirBientot);
    } catch (e) {
      erreur = e.message;
    }
    await afficherTableau();
    if (erreur) {
      const st = document.querySelector('#ami-root #ami-status');
      if (st) st.innerHTML = `<span class="err">${esc(erreur)}</span>`;
    }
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
