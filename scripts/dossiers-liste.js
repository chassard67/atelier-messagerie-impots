// ==UserScript==
// @name         Choix du dossier : liste compacte avec recherche
// @namespace    https://nicolas.chassard/atelier-messagerie-impots
// @version      1.0.0
// @description  Page de choix du dossier : toute la liste en un tableau compact, recherche par nom ou SIREN, ouverture directe.
// @author       Nicolas
// @match        https://cfspro.impots.gouv.fr/mire/afficherSelectionDossier.do*
// @run-at       document-idle
// @noframes
// ==/UserScript==
// CHANGELOG
//   1.0.0 (2026-12-08) : repris du script Tampermonkey « Boîte à outils impots.gouv » v1.6, sans changement de comportement.

(function () {
  'use strict';
  /* Outils communs : liste des dossiers (nom / SIREN) gardée dans le localStorage de cfspro. */
    const CACHE_KEY = 'tm-dossiers-cache-v1';

  function normaliser(t) {
    return (t || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  // Clé de tri du nom : on ignore la forme juridique ou la civilité en tête
  // (« SAS BELLE AUTO » se range à B, « M LEFEVRE Eric » à L).
  const FORMES = /^(sas|sasu|sarl|eurl|sa|sci|scm|scp|snc|sccv|selarl|selas|sela|selafa|earl|gaec|gfa|sep|ass|asso|association|ei|eirl|micro|m|mme|mlle|mr)\s+/;
  function cleTriNom(nom) {
    const n = normaliser(nom);
    return n.replace(FORMES, '') || n;
  }

  function lireCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || null; } catch (e) { return null; }
  }
  function ecrireCache(data) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch (e) { console.warn('[Dossiers]', e); }
  }
    (function () {
        'use strict';

        /* ---------- Nouvelle interface : afficherSelectionDossier.do ---------- */

        const PAUSE_ENTRE_PAGES = 150; // ms, pour ménager le serveur

        function getToken() {
            return new URLSearchParams(location.search).get('token')
                || (document.querySelector('input[name="token"]') || {}).value || '';
        }

        // Extrait les dossiers (nom, identifiant, idDossier, idth) d'une page de liste
        function extraireDossiers(doc) {
            return Array.from(doc.querySelectorAll('.fr-tile')).map(tile => {
                const a = tile.querySelector('.fr-tile__title a') || tile.querySelector('a[href*="dossierSelect"]');
                if (!a) return null;
                const q = new URLSearchParams((a.getAttribute('href') || '').split('?')[1] || '');
                const detail = (tile.querySelector('.fr-tile__detail') || {}).innerText || '';
                const m = detail.trim().match(/^(.*?)\s*([A-Z0-9]{5,})$/i);
                return {
                    nom: a.innerText.replace(/\s+/g, ' ').trim(),
                    ident: m ? m[2] : (q.get('idDossier') || ''),
                    type: m && m[1] ? m[1].trim() : 'SIREN',
                    id: q.get('idDossier') || '',
                    idth: q.get('idth') || ''
                };
            }).filter(Boolean);
        }

        function lireCompteur(doc) {
            const txt = Array.from(doc.querySelectorAll('p')).map(p => p.innerText || p.textContent || '')
                .find(t => /Page\s+\d+\s+sur\s+\d+/i.test(t)) || '';
            const pages = (txt.match(/sur\s+(\d+)/i) || [])[1];
            const total = (txt.match(/(\d+)\s*r[ée]sultat/i) || [])[1];
            return { pages: pages ? parseInt(pages, 10) : null, total: total ? parseInt(total, 10) : null };
        }

        async function chargerTousLesDossiers(onProgress) {
            const token = getToken();
            const base = 'afficherSelectionDossier.do?token=' + encodeURIComponent(token);
            const fetchPage = async (n) => {
                const r = await fetch(base + '&p=' + n, { credentials: 'include' });
                if (!r.ok) throw new Error('Page ' + n + ' : erreur HTTP ' + r.status);
                return new DOMParser().parseFromString(await r.text(), 'text/html');
            };
            const premiere = await fetchPage(1);
            const { pages, total } = lireCompteur(premiere);
            if (!pages) throw new Error('Impossible de lire le nombre de pages (session expirée ?). Recharge la page et réessaie.');
            const vus = new Map();
            const ajouter = (doc) => extraireDossiers(doc).forEach(d => { if (!vus.has(d.id)) vus.set(d.id, d); });
            ajouter(premiere);
            onProgress(1, pages);
            for (let n = 2; n <= pages; n++) {
                await new Promise(r => setTimeout(r, PAUSE_ENTRE_PAGES));
                const doc = await fetchPage(n);
                const avant = vus.size;
                ajouter(doc);
                if (vus.size === avant) throw new Error('Page ' + n + ' vide (session expirée ?). Recharge la page et réessaie.');
                onProgress(n, pages);
            }
            return { maj: new Date().toISOString(), total, dossiers: Array.from(vus.values()) };
        }

        function injecterStylesDossiers() {
            if (document.getElementById('tm-dossiers-style')) return;
            const st = document.createElement('style');
            st.id = 'tm-dossiers-style';
            st.textContent = `
              #tm-dossiers { margin: 8px 0 24px; }
              #tm-dossiers .tm-barre { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin-bottom:8px; }
              #tm-dossiers .tm-barre input[type="search"] { flex:1 1 280px; max-width:520px; }
              #tm-dossiers .tm-info { font-size:.8rem; color: var(--text-mention-grey, #666); }
              #tm-dossiers .tm-scroll { display:inline-block; max-width:100%; vertical-align:top; max-height:70vh; overflow:auto; border:1px solid var(--border-default-grey, #ddd); }
              #tm-dossiers table { width:auto; border-collapse:collapse; font-size:.875rem; margin:0; display:table; }
              #tm-dossiers thead th { position:sticky; top:0; z-index:1; text-align:left; padding:6px 10px;
                  background: var(--background-contrast-grey, #eee); cursor:pointer; user-select:none; white-space:nowrap; }
              #tm-dossiers tbody td { padding:4px 10px; border-top:1px solid var(--border-default-grey, #eee); }
              #tm-dossiers tbody tr { cursor:pointer; }
              #tm-dossiers tbody tr:hover, #tm-dossiers tbody tr.tm-actif { background: var(--background-alt-blue-france, #eef); }
              #tm-dossiers td.tm-siren, #tm-dossiers thead th[data-tri="ident"] { padding-left:24px; }
              #tm-dossiers td.tm-siren { font-family: monospace; white-space:nowrap; }
              #tm-dossiers td a { background-image:none; }
              #tm-dossiers .tm-vide { padding:12px; color: var(--text-mention-grey, #666); }
              .tm-cache-origine { display:none !important; }
            `;
            document.head.appendChild(st);
        }

        function initNouvelleInterface() {
            const form = document.getElementById('rechercherDossier');
            const premiereTuile = document.querySelector('.fr-tile');
            if (!form || !premiereTuile) return false;
            if (document.getElementById('tm-dossiers')) return true;
            // Recherche lancée via le champ SIREN natif : on laisse l'affichage d'origine
            if (new URLSearchParams(location.search).get('siren')) return true;

            injecterStylesDossiers();

            // Éléments natifs à masquer : grille de tuiles, pagination, compteur
            const grille = premiereTuile.closest('.fr-grid-row') || premiereTuile.parentElement;
            const natifs = [grille, document.querySelector('.fr-pagination')];
            Array.from(document.querySelectorAll('p')).forEach(p => {
                if (/Page\s+\d+\s+sur\s+\d+/i.test(p.innerText || '')) natifs.push(p);
            });
            const natifsValides = natifs.filter(Boolean);

            const zone = document.createElement('div');
            zone.id = 'tm-dossiers';
            zone.innerHTML = `
              <div class="tm-barre">
                <input type="search" class="fr-input" id="tm-dossiers-q" placeholder="Rechercher un nom ou un SIREN…" autocomplete="off">
                <button type="button" class="fr-btn fr-btn--secondary fr-btn--sm" id="tm-dossiers-refresh">↻ Rafraîchir la liste</button>
                <button type="button" class="fr-btn fr-btn--tertiary fr-btn--sm" id="tm-dossiers-origine">Vue d'origine</button>
              </div>
              <div class="tm-info" id="tm-dossiers-info"></div>
              <div class="tm-scroll">
                <table>
                  <thead><tr><th data-tri="nom">Nom</th><th data-tri="ident">SIREN</th></tr></thead>
                  <tbody id="tm-dossiers-body"></tbody>
                </table>
              </div>`;
            grille.parentNode.insertBefore(zone, grille);
            natifsValides.forEach(el => el.classList.add('tm-cache-origine'));

            const q = zone.querySelector('#tm-dossiers-q');
            const info = zone.querySelector('#tm-dossiers-info');
            const tbody = zone.querySelector('#tm-dossiers-body');
            const btnRefresh = zone.querySelector('#tm-dossiers-refresh');
            const btnOrigine = zone.querySelector('#tm-dossiers-origine');
            const scroll = zone.querySelector('.tm-scroll');

            let cache = lireCache();
            let tri = { cle: 'nom', sens: 1 };
            let visibles = [];
            let enCours = false;

            // IMPORTANT (constaté le 16/10/2026) : dossierSelect.do ne charge correctement le
            // dossier (nom + tous les services) que s'il figure dans la DERNIÈRE liste affichée
            // côté serveur. Un lien direct vers un dossier absent de cette liste sélectionne le
            // SIREN « à vide » (pas de nom, seulement Comptes bancaires / Calendrier / Contrats).
            // On passe donc d'abord par la recherche SIREN du site, puis on suit le lien renvoyé.
            const lienRecherche = (d) => 'afficherSelectionDossier.do?idth=' + encodeURIComponent(d.idth || '')
                + '&siren=' + encodeURIComponent(d.ident) + '&token=' + encodeURIComponent(getToken());

            let ouvertureEnCours = false;
            async function ouvrirDossier(d) {
                if (ouvertureEnCours) return;
                ouvertureEnCours = true;
                info.textContent = 'Ouverture de ' + d.nom + '…';
                const urlRecherche = lienRecherche(d);
                try {
                    const r = await fetch(urlRecherche, { credentials: 'include' });
                    if (!r.ok) throw new Error('HTTP ' + r.status);
                    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
                    const liens = Array.from(doc.querySelectorAll('.fr-tile a[href*="dossierSelect"]'));
                    const lien = liens.find(a => new URLSearchParams((a.getAttribute('href') || '').split('?')[1] || '').get('idDossier') === d.id)
                        || (liens.length === 1 ? liens[0] : null);
                    if (!lien) throw new Error('dossier introuvable dans la recherche');
                    const cible = new URL(lien.getAttribute('href'), new URL(urlRecherche, location.href));
                    // La page renvoyée par fetch ne contient pas le jeton (le site l'ajoute en JS au
                    // chargement) : sans lui, dossierSelect.do répond « Erreur de navigation » (CSRF).
                    if (!cible.searchParams.get('token')) cible.searchParams.set('token', getToken());
                    location.href = cible.href;
                } catch (e) {
                    console.warn('[Dossiers] ouverture directe impossible, affichage de la recherche du site :', e.message);
                    location.href = urlRecherche;
                }
            }

            function texteInfo(extra) {
                if (!cache) return extra || '';
                const date = new Date(cache.maj);
                const nb = cache.dossiers.length;
                let t = `${visibles.length} / ${nb} dossier(s) — liste du ${date.toLocaleDateString('fr-FR')} à ${date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
                if (cache.total && cache.total !== nb) t += ` ⚠️ le site en annonçait ${cache.total}, rafraîchis la liste`;
                return extra ? extra + ' — ' + t : t;
            }

            function afficher() {
                if (!cache) { tbody.innerHTML = ''; return; }
                const mots = normaliser(q.value).split(' ').filter(Boolean);
                visibles = cache.dossiers.filter(d => {
                    if (!d._n) d._n = normaliser(d.nom) + ' ' + d.ident.toLowerCase();
                    return mots.every(m => d._n.includes(m));
                });
                visibles.forEach(d => { if (d._t === undefined) d._t = cleTriNom(d.nom); });
                const cle = tri.cle === 'nom' ? '_t' : 'ident';
                visibles.sort((a, b) => tri.sens * String(a[cle]).localeCompare(String(b[cle]), 'fr', { numeric: true }));
                const frag = document.createDocumentFragment();
                visibles.forEach((d, i) => {
                    const tr = document.createElement('tr');
                    if (i === 0 && mots.length) tr.className = 'tm-actif';
                    const tdNom = document.createElement('td');
                    const a = document.createElement('a');
                    // Le href mène à la recherche du site (utile en clic molette / nouvel onglet) ;
                    // un clic normal passe par ouvrirDossier().
                    a.href = lienRecherche(d);
                    a.textContent = d.nom;
                    a.addEventListener('click', (e) => {
                        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        ouvrirDossier(d);
                    });
                    tdNom.appendChild(a);
                    const tdSiren = document.createElement('td');
                    tdSiren.className = 'tm-siren';
                    tdSiren.textContent = d.ident;
                    if (d.type && !/^siren$/i.test(d.type)) tdSiren.title = d.type;
                    tr.append(tdNom, tdSiren);
                    tr.addEventListener('click', (e) => { if (e.target.tagName !== 'A') a.click(); });
                    frag.appendChild(tr);
                });
                tbody.innerHTML = '';
                if (!visibles.length) {
                    tbody.innerHTML = '<tr><td colspan="2" class="tm-vide">Aucun dossier ne correspond.</td></tr>';
                }
                tbody.appendChild(frag);
                zone.querySelectorAll('thead th').forEach(th => {
                    th.textContent = th.dataset.tri === 'nom' ? 'Nom' : 'SIREN';
                    if (th.dataset.tri === tri.cle) th.textContent += tri.sens > 0 ? ' ▲' : ' ▼';
                });
                info.textContent = texteInfo();
            }

            async function rafraichir() {
                if (enCours) return;
                enCours = true;
                btnRefresh.disabled = true;
                try {
                    const data = await chargerTousLesDossiers((n, total) => {
                        info.textContent = `Chargement des dossiers… page ${n} / ${total}`;
                    });
                    ecrireCache(data);
                    cache = data;
                    afficher();
                } catch (e) {
                    console.warn('[Dossiers]', e);
                    info.textContent = '⚠️ ' + e.message + (cache ? ' (ancienne liste conservée)' : '');
                } finally {
                    enCours = false;
                    btnRefresh.disabled = false;
                }
            }

            let t;
            q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { afficher(); scroll.scrollTop = 0; }, 80); });
            q.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (visibles.length >= 1 && q.value.trim()) ouvrirDossier(visibles[0]);
                } else if (e.key === 'Escape') {
                    q.value = ''; afficher();
                }
            });
            zone.querySelectorAll('thead th').forEach(th => th.addEventListener('click', () => {
                tri = th.dataset.tri === tri.cle ? { cle: tri.cle, sens: -tri.sens } : { cle: th.dataset.tri, sens: 1 };
                afficher();
            }));
            btnRefresh.addEventListener('click', rafraichir);
            btnOrigine.addEventListener('click', () => {
                const masque = !zone.querySelector('.tm-scroll').classList.toggle('tm-cache-origine');
                natifsValides.forEach(el => el.classList.toggle('tm-cache-origine', masque));
                q.parentElement.querySelector('input').classList.toggle('tm-cache-origine', !masque);
                btnOrigine.textContent = masque ? 'Vue d\'origine' : 'Vue compacte';
                info.style.display = masque ? '' : 'none';
            });

            if (cache && cache.dossiers && cache.dossiers.length) afficher();
            else rafraichir();
            q.focus();
            return true;
        }

        let essais = 0;
        const interval = setInterval(() => {
            essais++;
            if (initNouvelleInterface() || essais > 50) {
                clearInterval(interval);
            }
        }, 300);
    })();
})();
