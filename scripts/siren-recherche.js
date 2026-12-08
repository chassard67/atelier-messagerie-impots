// ==UserScript==
// @name         Recherche de société dans les champs SIREN
// @namespace    https://nicolas.chassard/atelier-messagerie-impots
// @version      1.0.0
// @description  Espace opale_usager : champ « Rechercher une société » qui remplit le SIREN à partir de la liste des dossiers.
// @author       Nicolas
// @match        https://cfspro.impots.gouv.fr/opale_usager/xhtml/*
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
        const MAX_SUGGESTIONS = 15;

        function injecterStyles() {
            if (document.getElementById('tm-recherche-style')) return;
            const st = document.createElement('style');
            st.id = 'tm-recherche-style';
            st.textContent = `
              /* Largeur fixe : ne dépend pas de la colonne (parfois très étroite) du site */
              .tm-recherche { position:relative; margin:0 0 10px; width:460px; max-width:calc(100vw - 40px); box-sizing:border-box; }
              .tm-recherche label { display:block; font-weight:bold; margin-bottom:4px; }
              .tm-recherche input { width:100%; box-sizing:border-box; padding:6px 10px; border:1px solid #999; border-radius:4px; font-size:14px; }
              .tm-recherche ul { position:absolute; z-index:10000; left:0; right:0; margin:2px 0 0; padding:0; list-style:none;
                  background:#fff; border:1px solid #999; border-radius:4px; max-height:320px; overflow:auto; box-shadow:0 4px 12px rgba(0,0,0,.2); }
              .tm-recherche li { display:flex; justify-content:space-between; gap:16px; padding:5px 10px; cursor:pointer; font-size:13px; }
              .tm-recherche li .tm-s { font-family:monospace; color:#555; white-space:nowrap; }
              .tm-recherche li.tm-actif, .tm-recherche li:hover { background:#e3e3fd; }
              .tm-recherche .tm-note { font-size:12px; color:#666; margin-top:4px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
              .tm-recherche .tm-ok { color:#18753c; }
            `;
            document.head.appendChild(st);
        }

        function equiper(champ) {
            if (champ.dataset.tmRecherche) return;
            champ.dataset.tmRecherche = '1';
            injecterStyles();

            const cache = lireCache();
            const combo = champ.closest('[data-options]');
            const autorises = combo ? new Set((combo.getAttribute('data-options') || '').split('|').filter(Boolean)) : null;
            let societes = (cache && cache.dossiers) ? cache.dossiers.slice() : [];
            if (autorises && autorises.size) societes = societes.filter(d => autorises.has(d.ident));
            societes.forEach(d => { d._n = normaliser(d.nom) + ' ' + d.ident; d._t = cleTriNom(d.nom); });
            societes.sort((a, b) => a._t.localeCompare(b._t, 'fr'));
            const parSiren = new Map(societes.map(d => [d.ident, d]));

            const bloc = document.createElement('div');
            bloc.className = 'tm-recherche';
            bloc.innerHTML = `
              <label>Rechercher une société</label>
              <input type="search" autocomplete="off" placeholder="Nom ou SIREN…">
              <ul hidden></ul>
              <div class="tm-note"></div>`;
            const q = bloc.querySelector('input');
            const ul = bloc.querySelector('ul');
            const note = bloc.querySelector('.tm-note');
            const ancre = combo || champ;
            const parent = ancre.closest('.input-group, .combobox') || ancre;
            parent.parentNode.insertBefore(bloc, parent);

            let resultats = [];
            let actif = -1;

            function majNote() {
                if (!societes.length) {
                    note.textContent = cache
                        ? 'Aucune société de ta liste n\'est proposée sur cette page.'
                        : 'Liste des dossiers vide : ouvre « Mes dossiers » une fois pour la charger.';
                    return;
                }
                const d = parSiren.get((champ.value || '').trim());
                if (d) { note.innerHTML = ''; const s = document.createElement('span'); s.className = 'tm-ok'; s.textContent = '✓ ' + d.nom + ' — ' + d.ident; note.appendChild(s); }
                else note.textContent = societes.length + ' société(s) disponible(s)' + (autorises ? ' pour ce service' : '');
            }

            function fermer() { ul.hidden = true; actif = -1; }

            function afficher() {
                const mots = normaliser(q.value).split(' ').filter(Boolean);
                if (!mots.length) { fermer(); return; }
                resultats = societes.filter(d => mots.every(m => d._n.includes(m))).slice(0, MAX_SUGGESTIONS);
                ul.innerHTML = '';
                if (!resultats.length) {
                    const li = document.createElement('li');
                    li.textContent = 'Aucune société trouvée';
                    li.style.cursor = 'default';
                    ul.appendChild(li);
                } else {
                    resultats.forEach((d, i) => {
                        const li = document.createElement('li');
                        const n = document.createElement('span'); n.textContent = d.nom;
                        const s = document.createElement('span'); s.className = 'tm-s'; s.textContent = d.ident;
                        li.append(n, s);
                        li.addEventListener('mousedown', (e) => { e.preventDefault(); choisir(d); });
                        if (i === 0) li.className = 'tm-actif';
                        ul.appendChild(li);
                    });
                    actif = 0;
                }
                ul.hidden = false;
            }

            function surligner(i) {
                const lis = ul.querySelectorAll('li');
                if (!resultats.length) return;
                actif = (i + resultats.length) % resultats.length;
                lis.forEach((li, k) => li.classList.toggle('tm-actif', k === actif));
                lis[actif].scrollIntoView({ block: 'nearest' });
            }

            function choisir(d) {
                champ.value = d.ident;
                ['input', 'keyup', 'change'].forEach(t => champ.dispatchEvent(new Event(t, { bubbles: true })));
                q.value = d.nom;
                fermer();
                majNote();
                // Place le curseur sur le champ suivant (ex. captcha)
                const champs = Array.from(champ.form ? champ.form.elements : [])
                    .filter(e => e.type === 'text' && e !== champ && !e.disabled);
                const suivant = champs.find(e => champ.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
                (suivant || champ).focus();
            }

            q.addEventListener('input', afficher);
            q.addEventListener('focus', () => { if (q.value) afficher(); });
            q.addEventListener('blur', () => setTimeout(fermer, 150));
            q.addEventListener('keydown', (e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); if (ul.hidden) afficher(); else surligner(actif + 1); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); surligner(actif - 1); }
                else if (e.key === 'Enter') { e.preventDefault(); if (!ul.hidden && resultats[actif]) choisir(resultats[actif]); }
                else if (e.key === 'Escape') { fermer(); }
            });
            champ.addEventListener('input', majNote);
            champ.addEventListener('change', majNote);
            majNote();
        }

        function scanner() {
            document.querySelectorAll('input[type="text"][id*="siren" i], input[type="text"][name*="siren" i]')
                .forEach(equiper);
        }

        // Pages JSF : le champ peut arriver tard ou être réaffiché après un échange Ajax
        let essais = 0;
        const t = setInterval(() => { scanner(); if (++essais > 30) clearInterval(t); }, 500);
        new MutationObserver(() => { clearTimeout(scanner._t); scanner._t = setTimeout(scanner, 200); })
            .observe(document.body, { childList: true, subtree: true });
    })();
})();
