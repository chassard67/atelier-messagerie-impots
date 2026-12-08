// ==UserScript==
// @name         Messagerie : export PDF des conversations
// @namespace    https://nicolas.chassard/atelier-messagerie-impots
// @version      1.0.1
// @description  « Mes échanges » : cases à cocher, export PDF des demandes choisies (métadonnées, messages, pièces jointes fusionnées).
// @author       Nicolas
// @match        https://cfspro.impots.gouv.fr/gaia2-zu-mapi/*
// @run-at       document-idle
// @noframes
// ==/UserScript==
// CHANGELOG
//   1.0.1 (2026-12-08) : ne s'affiche pas si le script Tampermonkey d'origine a déjà posé son bouton (plus de doublon).
//   1.0.0 (2026-12-08) : repris du script Tampermonkey « Boîte à outils impots.gouv » v1.6, sans changement de comportement ; bibliothèques PDF embarquées au lieu du CDN ; actif sur la messagerie (gaia2-zu-mapi) seulement.

(function () {
  'use strict';

    (function () {
      'use strict';

      /* ============================================================
         SÉLECTEURS RÉELS — validés en direct sur "Mes échanges"
         (PrimeFaces/JSF), le 21/07/2026.
         ============================================================ */

      const SEL = {
        companyName: 'toggleablePro:IdStRaisonSoci',
        companySiren: 'toggleablePro:IdStSirenValue',
        expandedRow: 'tr.ui-expanded-row',
        messagePanel: '.detailMessageListeDemande',
        panelLeft: 'detailMessageListeDemandeLeft',
        titlebarRow: '.ui-panel-titlebar .ui-grid-row',
        panelContent: '.ui-panel-content'
      };

      const DATE_REGEX = /\b(\d{1,2}\/\d{1,2}\/\d{2,4})\b(?:\s*(?:à|,)?\s*(\d{1,2}[:h]\d{2}))?/;
      const AGENT_PHONE_REGEX = /^0\d(?:[\s.]?\d{2}){4}$/;

      let selectedDemandes = []; // [{ meta, messages }] démandes retenues pour l'export
      let selectedContainer = null; // mode manuel (fallback, une seule conversation)
      let selectionModeActive = false;
      let hoveredEl = null;
      let libsReadyPromise = null;

      /* ---------------- Case à cocher injectée dans le tableau "Mes échanges" ----------------
         Permet de sélectionner plusieurs demandes sans avoir à les déplier une par une :
         les demandes cochées mais non dépliées sont ouvertes automatiquement au clic sur
         "Exporter PDF" (validé en live le 21/07/2026).
         ---------------------------------------------------------------------------------- */

      function injectCheckboxColumn() {
        const grid = document.getElementById('listeDemandesForm:listeDemandes');
        if (!grid) return;
        const headerRow = grid.querySelector('thead tr');
        if (headerRow && !headerRow.querySelector('.epdf-checkbox-col')) {
          const th = document.createElement('th');
          th.className = 'epdf-checkbox-col ui-state-default';
          th.style.width = '30px';
          th.innerHTML = '<input type="checkbox" id="epdf-select-all" title="Tout sélectionner" />';
          headerRow.insertBefore(th, headerRow.firstChild);
          const selectAllInput = th.querySelector('input');
          ['click', 'mousedown', 'mouseup', 'focus', 'focusin'].forEach(evt => {
            selectAllInput.addEventListener(evt, (e) => e.stopPropagation(), true);
            selectAllInput.addEventListener(evt, (e) => e.stopPropagation(), false);
          });
          selectAllInput.addEventListener('change', (e) => {
            document.querySelectorAll('.epdf-row-checkbox').forEach(cb => { cb.checked = e.target.checked; });
          });
        }
        grid.querySelectorAll('tbody tr[data-rk]').forEach(row => {
          if (row.querySelector('.epdf-checkbox-col')) return;
          const td = document.createElement('td');
          td.className = 'epdf-checkbox-col';
          ['click', 'mousedown', 'mouseup', 'focus', 'focusin'].forEach(evt => {
            td.addEventListener(evt, (e) => e.stopPropagation(), true);
            td.addEventListener(evt, (e) => e.stopPropagation(), false);
          });
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'epdf-row-checkbox';
          ['click', 'mousedown', 'mouseup', 'focus', 'focusin'].forEach(evt => {
            cb.addEventListener(evt, (e) => e.stopPropagation(), true);
            cb.addEventListener(evt, (e) => e.stopPropagation(), false);
          });
          td.appendChild(cb);
          row.insertBefore(td, row.firstChild);
        });
        // Corrige le colspan des lignes de conversation déjà dépliées (7 -> 8 colonnes)
        grid.querySelectorAll('tr.ui-expanded-row-content td').forEach(td => {
          if (td.getAttribute('colspan') === '7') td.setAttribute('colspan', '8');
        });
      }

      function watchTableForReinjection() {
        const grid = document.getElementById('listeDemandesForm:listeDemandes');
        if (!grid) return;
        const observer = new MutationObserver(() => {
          clearTimeout(watchTableForReinjection._t);
          watchTableForReinjection._t = setTimeout(injectCheckboxColumn, 150);
        });
        observer.observe(grid, { childList: true, subtree: true });
      }

      function waitForExpansion(row, timeout) {
        timeout = timeout || 8000;
        return new Promise((resolve, reject) => {
          if (row.classList.contains('ui-expanded-row')) { resolve(row.nextElementSibling); return; }
          const toggleLink = row.querySelector('a[title*="ouvrir" i]') || row.querySelector('a');
          if (!toggleLink) { reject(new Error('Lien d\'ouverture introuvable pour la demande N°' + row.getAttribute('data-rk'))); return; }
          // Sécurité : s'assurer que le formulaire n'est pas resté en target="_blank"
          // (résidu possible d'un téléchargement interrompu), sinon ce clic ouvrirait
          // un nouvel onglet au lieu de déplier la ligne sur place.
          const form = toggleLink.closest('form');
          if (form && form.target) form.target = '';
          const start = Date.now();
          toggleLink.click();
          const check = () => {
            if (row.classList.contains('ui-expanded-row') && row.nextElementSibling && row.nextElementSibling.classList.contains('ui-expanded-row-content')) {
              resolve(row.nextElementSibling);
            } else if (Date.now() - start > timeout) {
              reject(new Error('Délai dépassé pour ouvrir la demande N°' + row.getAttribute('data-rk')));
            } else {
              setTimeout(check, 200);
            }
          };
          setTimeout(check, 200);
        });
      }


      /* ---------------- Chargement fiable des librairies PDF ----------------
         @require de Tampermonkey s'est révélé peu fiable ici (window.jspdf
         restait undefined selon la config du navigateur). On charge donc les
         librairies nous-mêmes via un vrai <script>, partagé avec la page
         puisque @grant none. ---------------------------------------------- */

      // jsPDF et pdf-lib sont embarquées dans l'extension (modules « jspdf » et « pdf-lib », chargés avant
      // celui-ci) : plus aucun chargement depuis un CDN. On attend simplement qu'elles soient sur window.
      function ensureLibsLoaded() {
        if (!libsReadyPromise) {
          libsReadyPromise = new Promise((resolve, reject) => {
            const t0 = Date.now();
            (function poll() {
              if (window.jspdf && window.PDFLib) resolve();
              else if (Date.now() - t0 > 10000) reject(new Error('Bibliothèques PDF absentes : activez « Bibliothèques PDF » dans l\'extension, puis rechargez la page.'));
              else setTimeout(poll, 100);
            })();
          });
        }
        return libsReadyPromise;
      }

      /* ---------------- Styles + UI flottante ---------------- */

      function injectStyles() {
        const style = document.createElement('style');
        style.textContent = `
          #epdf-fab {
            position: fixed; bottom: 24px; right: 24px; z-index: 999999;
            background: #000091; color: #fff; border: none; border-radius: 30px;
            padding: 12px 18px; font-size: 14px; font-family: Arial, sans-serif;
            box-shadow: 0 3px 10px rgba(0,0,0,.3); cursor: pointer; font-weight: bold;
          }
          #epdf-fab:hover { background: #1212ff; }
          #epdf-panel {
            position: fixed; bottom: 80px; right: 24px; z-index: 999999;
            background: #fff; border: 1px solid #ccc; border-radius: 8px;
            width: 340px; box-shadow: 0 4px 20px rgba(0,0,0,.25);
            font-family: Arial, sans-serif; font-size: 13px; overflow: hidden;
            display: none;
          }
          #epdf-panel .epdf-header { background: #000091; color: #fff; padding: 10px 14px; font-weight: bold; }
          #epdf-panel .epdf-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; max-height: 65vh; overflow-y: auto; }
          #epdf-panel button {
            border: 1px solid #000091; background: #fff; color: #000091;
            border-radius: 5px; padding: 8px 10px; cursor: pointer; font-size: 13px; text-align: left;
          }
          #epdf-panel button.primary { background: #000091; color: #fff; }
          #epdf-panel .epdf-status { font-size: 12px; color: #555; min-height: 16px; }
          #epdf-panel .epdf-demande-list { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid #eee; border-bottom: 1px solid #eee; padding: 8px 0; }
          #epdf-panel .epdf-demande-item { display: flex; align-items: flex-start; gap: 6px; font-size: 12px; }
          #epdf-panel .epdf-demande-item input { margin-top: 2px; }
          .epdf-hover-highlight { outline: 3px solid #ff6600 !important; outline-offset: 2px; cursor: crosshair !important; }
          .epdf-selected-highlight { outline: 3px solid #00a651 !important; outline-offset: 2px; }
          #epdf-modal-overlay {
            position: fixed; inset: 0; background: rgba(0,0,0,.5); z-index: 9999999;
            display: flex; align-items: center; justify-content: center;
          }
          #epdf-modal {
            background: #fff; border-radius: 8px; width: 500px; max-width: 90vw;
            max-height: 85vh; overflow-y: auto; font-family: Arial, sans-serif;
            padding: 20px 24px;
          }
          #epdf-modal h2 { margin-top: 0; font-size: 16px; color: #000091; }
          #epdf-modal label { display: block; margin-top: 10px; font-size: 12px; font-weight: bold; color: #333; }
          #epdf-modal input[type="text"] {
            width: 100%; box-sizing: border-box; padding: 6px 8px; margin-top: 4px;
            border: 1px solid #ccc; border-radius: 4px; font-size: 13px;
          }
          #epdf-modal .epdf-checkbox-row { display: flex; align-items: center; gap: 8px; margin-top: 14px; font-size: 13px; }
          #epdf-modal .epdf-checkbox-row label { margin: 0; font-weight: normal; }
          #epdf-modal .epdf-modal-actions { margin-top: 18px; display: flex; justify-content: flex-end; gap: 8px; }
          #epdf-modal .epdf-modal-actions button {
            padding: 8px 16px; border-radius: 5px; cursor: pointer; font-size: 13px; border: 1px solid #000091;
          }
          #epdf-modal .epdf-modal-actions button.primary { background: #000091; color: #fff; }
          #epdf-modal .epdf-modal-actions button.secondary { background: #fff; color: #000091; }
          #epdf-modal .epdf-filelist { font-size: 12px; color: #333; margin-top: 10px; background: #f7f7fb; border-radius: 6px; padding: 8px 10px; }
          #epdf-modal input[type="file"] { margin-top: 10px; font-size: 12px; }
          #epdf-modal .epdf-demande-recap { font-size: 12px; color: #333; margin-top: 10px; background: #f7f7fb; border-radius: 6px; padding: 8px 10px; }
          .epdf-checkbox-col { text-align: center; width: 30px; }
          .epdf-attach-list { display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px; }
          .epdf-attach-item { display: flex; flex-direction: column; gap: 4px; border: 1px solid #eee; border-radius: 6px; padding: 8px 10px; font-size: 12px; background: #fafafa; }
          .epdf-attach-name { font-weight: bold; word-break: break-word; }
          .epdf-attach-status { font-size: 11px; color: #555; }
          .epdf-attach-retry { align-self: flex-start; padding: 4px 8px; font-size: 11px; }
        `;
        document.head.appendChild(style);
      }

      function buildUI() {
        const fab = document.createElement('button');
        fab.id = 'epdf-fab';
        fab.textContent = '📄 Exporter PDF';
        fab.addEventListener('click', mainExportClick);
        document.body.appendChild(fab);

        const panel = document.createElement('div');
        panel.id = 'epdf-panel';
        panel.innerHTML = `
          <div class="epdf-header">Export conversation(s) → PDF</div>
          <div class="epdf-body">
            <div id="epdf-status" class="epdf-status">Coche une ou plusieurs demandes dans le tableau (colonne à gauche), puis clique sur « Exporter PDF ».</div>
            <div id="epdf-choices"></div>
            <button id="epdf-manual">🎯 Sélection manuelle (secours)</button>
          </div>
        `;
        document.body.appendChild(panel);
        document.getElementById('epdf-manual').addEventListener('click', startManualSelection);
      }

      function showPanel() { document.getElementById('epdf-panel').style.display = 'block'; }
      function setStatus(msg, ok) {
        const status = document.getElementById('epdf-status');
        status.textContent = msg;
        status.style.color = ok ? '#00a651' : '#555';
      }

      /* ---------------- Flux principal : détection + sélection multi ---------------- */

      async function mainExportClick() {
        selectedDemandes = [];
        document.getElementById('epdf-choices').innerHTML = '';

        const checkedBoxes = Array.from(document.querySelectorAll('.epdf-row-checkbox:checked'));
        const checkedRows = checkedBoxes.map(cb => cb.closest('tr[data-rk]')).filter(Boolean);

        if (checkedRows.length === 0) {
          showPanel();
          setStatus('⚠️ Coche au moins une demande dans le tableau (colonne à gauche « Mes échanges »), puis réessaie. Sinon, utilise la sélection manuelle.', false);
          return;
        }

        showPanel();
        setStatus(`Ouverture de ${checkedRows.length} demande(s)…`, false);
        const demandesData = [];
        for (const row of checkedRows) {
          try {
            const content = await waitForExpansion(row);
            demandesData.push({ meta: extractRowMeta(row), messages: extractMessagesFromContent(content) });
            setStatus(`Ouverture… (${demandesData.length}/${checkedRows.length})`, false);
            await new Promise(r => setTimeout(r, 400));
          } catch (e) {
            console.warn('[Export PDF impots]', e.message);
          }
        }

        if (demandesData.length === 0) {
          setStatus('⚠️ Aucune demande n\'a pu être ouverte. Utilise la sélection manuelle.', false);
          return;
        }

        selectedDemandes = demandesData;
        await startExportFlow();
      }

      /* ---------------- Extraction précise (structure réelle DGFiP) ---------------- */

      function getCompanyInfo() {
        const nameEl = document.getElementById(SEL.companyName);
        const sirenEl = document.getElementById(SEL.companySiren);
        return {
          societe: nameEl ? nameEl.innerText.trim() : '',
          siren: sirenEl ? sirenEl.innerText.trim() : ''
        };
      }

      function getFullObjet(td) {
        const span = td.querySelector('span[aria-describedby]');
        if (span) {
          const tip = document.getElementById(span.getAttribute('aria-describedby'));
          if (tip && tip.innerText.trim()) return tip.innerText.trim();
        }
        return td.innerText.trim();
      }

      function extractRowMeta(row) {
        // La colonne checkbox injectée est toujours la première : si la ligne a 8
        // cellules au lieu de 7, on l'exclut. Approche robuste, indépendante du nom
        // de classe (plus fiable qu'un filtre par sélecteur).
        const allTds = Array.from(row.querySelectorAll(':scope > td'));
        const tds = allTds.length > 7 ? allTds.slice(1) : allTds;
        // Sécurité supplémentaire : neutralise tout retour à la ligne parasite
        // (ex: cellule "N°" contenant "1236807201\nui-button") qui casserait
        // le calcul de largeur du texte dans le PDF.
        const clean = (s) => (s || '').replace(/\s*\n\s*/g, ' ').replace(/\bui-button\b/g, '').trim();
        return {
          numero: row.getAttribute('data-rk') || clean(tds[0] ? tds[0].innerText : ''),
          objet: clean(tds[1] ? getFullObjet(tds[1]) : ''),
          service: clean(tds[2] ? tds[2].innerText : ''),
          canal: clean(tds[3] ? tds[3].innerText : ''),
          statut: clean(tds[4] ? tds[4].innerText : ''),
          dateCreation: clean(tds[5] ? tds[5].innerText : ''),
          dernierMessage: clean(tds[6] ? tds[6].innerText : '')
        };
      }

      // Nom + téléphone de l'agent sur les 2 dernières lignes du panneau admin -> on les
      // retire du corps du message (déjà repris dans le récap "Interlocuteur(s)")
      function extractAgentAndCleanBody(rawBody) {
        const lines = rawBody.split('\n').map(l => l.trim()).filter(Boolean);
        if (lines.length < 2) return { agent: null, body: rawBody };
        const last = lines[lines.length - 1];
        if (!AGENT_PHONE_REGEX.test(last)) return { agent: null, body: rawBody };
        const nameCandidate = lines[lines.length - 2];
        if (nameCandidate.length < 60 && !/[.,;:]$/.test(nameCandidate)) {
          return { agent: { nom: nameCandidate, telephone: last }, body: lines.slice(0, -2).join('\n') };
        }
        return { agent: null, body: rawBody };
      }

      function cleanBodyText(text) {
        return text
          .split('\n')
          .map(l => l.trim())
          .filter((l, idx, arr) => !(l === '' && arr[idx - 1] === ''))
          .join('\n')
          .replace(/^\n+|\n+$/g, '');
      }

      function extractMessagesFromContent(content) {
        const panels = content.querySelectorAll(SEL.messagePanel);
        return Array.from(panels).map(panel => {
          const isAdmin = panel.classList.contains(SEL.panelLeft);
          const rows = panel.querySelectorAll(SEL.titlebarRow);
          let de = '', label = '', date = '', a = '';
          if (rows[0]) {
            const c = rows[0].querySelectorAll(':scope > div');
            de = c[0] ? c[0].innerText.replace(/^De\s*:\s*/, '').trim() : '';
            label = c[1] ? c[1].innerText.trim() : '';
            date = c[2] ? c[2].innerText.trim() : '';
          }
          if (rows[1]) {
            const c2 = rows[1].querySelectorAll(':scope > div');
            a = c2[0] ? c2[0].innerText.replace(/^A\s*:\s*/, '').trim() : '';
          }
          const bodyEl = panel.querySelector(SEL.panelContent);
          const rawBody = bodyEl ? bodyEl.innerText.trim() : '';
          const attachmentEls = Array.from(panel.querySelectorAll('ul li a'));
          const accuseImg = panel.querySelector('img[alt*="accusé" i]');
          const accuseEl = accuseImg ? accuseImg.closest('a') : null;
          const { agent, body } = isAdmin ? extractAgentAndCleanBody(rawBody) : { agent: null, body: rawBody };

          return { isAdmin, de, a, label, date, agent, body: cleanBodyText(body), attachmentEls, accuseEl };
        });
      }

      /* ---------------- Mode manuel (secours, une seule conversation) ---------------- */

      function startManualSelection() {
        selectedDemandes = [];
        selectionModeActive = true;
        setStatus('👉 Survole la conversation puis clique sur le conteneur englobant tous les messages.', false);
        document.addEventListener('mouseover', onHover, true);
        document.addEventListener('click', onManualClick, true);
      }

      function onHover(e) {
        if (!selectionModeActive) return;
        if (hoveredEl) hoveredEl.classList.remove('epdf-hover-highlight');
        hoveredEl = e.target;
        hoveredEl.classList.add('epdf-hover-highlight');
      }

      function onManualClick(e) {
        if (!selectionModeActive) return;
        e.preventDefault();
        e.stopPropagation();
        selectionModeActive = false;
        document.removeEventListener('mouseover', onHover, true);
        document.removeEventListener('click', onManualClick, true);
        if (hoveredEl) hoveredEl.classList.remove('epdf-hover-highlight');
        selectedContainer = e.target;
        clearHighlights();
        selectedContainer.classList.add('epdf-selected-highlight');
        setStatus('✅ Zone sélectionnée manuellement.', true);
        startExportFlow();
      }

      function clearHighlights() {
        document.querySelectorAll('.epdf-selected-highlight, .epdf-hover-highlight')
          .forEach(el => el.classList.remove('epdf-selected-highlight', 'epdf-hover-highlight'));
      }

      function detectMessageBlocksGeneric(container) {
        let candidates = Array.from(container.children);
        if (candidates.length <= 1 && container.children[0]) {
          candidates = Array.from(container.children[0].children);
        }
        candidates = candidates.filter(el => el.innerText && el.innerText.trim().length > 15);
        if (candidates.length >= 2) return candidates;
        const fallbackSelectors = ['article', '[class*="message"]', '[class*="bubble"]', 'li', 'p'];
        for (const sel of fallbackSelectors) {
          const found = Array.from(container.querySelectorAll(sel)).filter(el => el.innerText && el.innerText.trim().length > 15);
          if (found.length >= 2) return found;
        }
        return [container];
      }

      function extractMessageGeneric(el) {
        const text = el.innerText.trim();
        const dateMatch = text.match(DATE_REGEX);
        const date = dateMatch ? dateMatch[0] : '';
        let sender = '';
        const strongEl = el.querySelector('strong, b, h1, h2, h3, h4, [class*="author"], [class*="expediteur"], [class*="sender"]');
        if (strongEl && strongEl.innerText.trim().length < 80) sender = strongEl.innerText.trim();
        else {
          const firstLine = text.split('\n')[0];
          if (firstLine && firstLine.length < 80) sender = firstLine;
        }
        let body = text;
        if (sender) body = body.replace(sender, '').trim();
        if (date) body = body.replace(date, '').trim();
        return { isAdmin: null, de: sender || 'Expéditeur non identifié', a: '', label: '', date, agent: null, body: cleanBodyText(body || text), attachmentEls: [], accuseEl: null };
      }

      /* ---------------- Téléchargement sûr des pièces jointes ---------------- */

      function triggerSafeDownload(linkEl) {
        return new Promise((resolve) => {
          if (!linkEl) { resolve(); return; }
          const form = linkEl.closest('form');
          if (!form) { resolve(); return; }
          const originalTarget = form.target;
          form.target = '_blank';
          try { linkEl.click(); } catch (e) { /* ignore */ }
          // Délai généreux : le serveur de la messagerie sature si les téléchargements
          // s'enchaînent trop vite (erreurs 502 observées en usage réel).
          setTimeout(() => { form.target = originalTarget; resolve(); }, 3500);
        });
      }

      function collectAllAttachmentLinks(demandes) {
        const links = [];
        demandes.forEach(d => {
          d.messages.forEach(m => {
            (m.attachmentEls || []).forEach(el => links.push({ el, name: el.innerText.trim() }));
            if (m.accuseEl) links.push({ el: m.accuseEl, name: 'Accusé de réception' });
          });
        });
        return links;
      }

      /* ---------------- Flux d'export : téléchargement auto puis modale ---------------- */

      async function startExportFlow() {
        const demandes = selectedDemandes.length ? selectedDemandes : null;
        const attachLinks = demandes ? collectAllAttachmentLinks(demandes) : [];

        if (attachLinks.length === 0) {
          openMetadataModal([]);
          return;
        }

        showAttachmentChecklist(attachLinks);
      }

      async function downloadOne(attach, idx) {
        const statusEl = document.getElementById(`epdf-attach-status-${idx}`);
        if (statusEl) { statusEl.textContent = 'téléchargement…'; statusEl.style.color = '#555'; }
        try {
          await triggerSafeDownload(attach.el);
          if (statusEl) { statusEl.textContent = '✅ déclenché'; statusEl.style.color = '#00a651'; }
        } catch (e) {
          if (statusEl) { statusEl.textContent = '⚠️ échec'; statusEl.style.color = '#c00'; }
        }
      }

      function showAttachmentChecklist(attachLinks) {
        showPanel();
        const choicesDiv = document.getElementById('epdf-choices');
        choicesDiv.innerHTML = `
          <div class="epdf-status" style="margin-bottom:6px;">Téléchargement des pièces jointes, une par une (ça peut prendre un moment). Utilise « Retélécharger » si un fichier n'est pas arrivé dans ton dossier Téléchargements.</div>
          <div class="epdf-attach-list" id="epdf-attach-list"></div>
          <button id="epdf-attach-continue" class="primary">Continuer vers l'export</button>
        `;
        const list = choicesDiv.querySelector('#epdf-attach-list');
        attachLinks.forEach((a, idx) => {
          const item = document.createElement('div');
          item.className = 'epdf-attach-item';
          item.innerHTML = `
            <span class="epdf-attach-name">📎 ${a.name.replace(/</g, '&lt;')}</span>
            <span class="epdf-attach-status" id="epdf-attach-status-${idx}">en attente…</span>
            <button class="epdf-attach-retry" id="epdf-attach-retry-${idx}">⬇️ Télécharger</button>
          `;
          list.appendChild(item);
          item.querySelector('.epdf-attach-retry').addEventListener('click', () => downloadOne(a, idx));
        });
        document.getElementById('epdf-attach-continue').addEventListener('click', () => {
          openMetadataModal(attachLinks.map(a => a.name));
        });

        // Lancement automatique du premier passage, un fichier à la fois
        (async () => {
          for (let i = 0; i < attachLinks.length; i++) {
            await downloadOne(attachLinks[i], i);
          }
        })();
      }

      /* ---------------- Modale métadonnées ---------------- */

      function guessSubjectFallback() {
        const h1 = document.querySelector('h1');
        return h1 ? h1.innerText.trim() : '';
      }

      function openMetadataModal(attachmentNames) {
        const company = getCompanyInfo();
        const multi = selectedDemandes.length > 1;
        const single = selectedDemandes.length === 1 ? selectedDemandes[0] : null;
        const objet = single ? single.meta.objet : (selectedDemandes.length ? '' : guessSubjectFallback());
        const ref = single ? single.meta.numero : '';

        const recapHtml = selectedDemandes.length
          ? `<div class="epdf-demande-recap">${selectedDemandes.map(d => `N°${d.meta.numero} — ${d.meta.objet.slice(0, 70)}${d.meta.objet.length > 70 ? '…' : ''}`).join('<br>')}</div>`
          : '';

        const overlay = document.createElement('div');
        overlay.id = 'epdf-modal-overlay';
        overlay.innerHTML = `
          <div id="epdf-modal">
            <h2>Informations du document</h2>
            <label>Nom de la société / raison sociale</label>
            <input id="epdf-f-societe" type="text" value="${(company.societe || '').replace(/"/g, '&quot;')}" />
            <label>N° SIREN / SIRET</label>
            <input id="epdf-f-siren" type="text" value="${(company.siren || '').replace(/"/g, '&quot;')}" />
            ${!multi ? `
            <label>Objet / type de demande</label>
            <input id="epdf-f-objet" type="text" value="${objet.replace(/"/g, '&quot;')}" />
            <label>Référence dossier (N° demande)</label>
            <input id="epdf-f-ref" type="text" value="${ref.replace(/"/g, '&quot;')}" />
            ` : `
            <label>Demandes incluses (${selectedDemandes.length})</label>
            ${recapHtml}
            `}
            ${attachmentNames.length ? `
            <div class="epdf-checkbox-row">
              <input id="epdf-f-attach" type="checkbox" />
              <label for="epdf-f-attach">Inclure les pièces jointes téléchargées à la fin du PDF</label>
            </div>
            <div class="epdf-filelist">📎 ${attachmentNames.map(n => n.replace(/</g, '&lt;')).join('<br>📎 ')}</div>
            ` : ''}
            <div class="epdf-modal-actions">
              <button class="secondary" id="epdf-cancel">Annuler</button>
              <button class="primary" id="epdf-confirm">Générer le PDF</button>
            </div>
          </div>
        `;
        document.body.appendChild(overlay);

        document.getElementById('epdf-cancel').addEventListener('click', () => overlay.remove());
        document.getElementById('epdf-confirm').addEventListener('click', async () => {
          const meta = {
            societe: document.getElementById('epdf-f-societe').value.trim(),
            siren: document.getElementById('epdf-f-siren').value.trim(),
            objet: document.getElementById('epdf-f-objet') ? document.getElementById('epdf-f-objet').value.trim() : '',
            ref: document.getElementById('epdf-f-ref') ? document.getElementById('epdf-f-ref').value.trim() : ''
          };
          const wantsAttachments = document.getElementById('epdf-f-attach') && document.getElementById('epdf-f-attach').checked;

          try {
            await ensureLibsLoaded();
          } catch (e) {
            alert('Impossible de charger les librairies PDF (jsPDF/pdf-lib).\nVérifie que l\'extension Atelier Messagerie impôts est à jour.\n\nDétail : ' + e.message);
            return;
          }

          if (wantsAttachments) {
            showFilePickerStep(overlay, meta);
          } else {
            const confirmBtn = document.getElementById('epdf-confirm');
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Génération…';
            await buildAndDownload(meta, []);
            overlay.remove();
          }
        });
      }

      function showFilePickerStep(overlay, meta) {
        const modal = overlay.querySelector('#epdf-modal');
        modal.innerHTML = `
          <h2>Sélection des pièces jointes</h2>
          <p style="font-size:13px;color:#333;">Les fichiers ont été téléchargés dans ton dossier Téléchargements. Sélectionne-les ici pour les ajouter à la fin du PDF :</p>
          <input id="epdf-f-files" type="file" accept="application/pdf" multiple />
          <div class="epdf-modal-actions">
            <button class="secondary" id="epdf-skip">Continuer sans fusionner</button>
            <button class="primary" id="epdf-merge">Fusionner et télécharger</button>
          </div>
        `;
        modal.querySelector('#epdf-skip').addEventListener('click', async () => {
          modal.querySelector('#epdf-merge').disabled = true;
          modal.querySelector('#epdf-skip').textContent = 'Génération…';
          await buildAndDownload(meta, []);
          overlay.remove();
        });
        modal.querySelector('#epdf-merge').addEventListener('click', async () => {
          const files = Array.from(modal.querySelector('#epdf-f-files').files || []);
          modal.querySelector('#epdf-merge').disabled = true;
          modal.querySelector('#epdf-merge').textContent = 'Fusion en cours…';
          await buildAndDownload(meta, files);
          overlay.remove();
        });
      }

      /* ---------------- Génération PDF (jsPDF vectoriel) + fusion (pdf-lib) ---------------- */

      function buildMainPdfBytes(formMeta, company, demandes, genericMessages) {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ unit: 'mm', format: 'a4' });
        const pageW = 210, pageH = 297, margin = 15;
        const contentW = pageW - margin * 2;
        const usableH = pageH - margin * 2;
        let y = margin;

        function ensureSpace(h) {
          if (y + h > pageH - margin) { doc.addPage(); y = margin; }
        }

        function drawHeader(title) {
          doc.setTextColor(0, 0, 145);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(13);
          doc.text(title, margin, y + 4);
          const now = new Date();
          const genDate = now.toLocaleDateString('fr-FR') + ' a ' + now.toLocaleTimeString('fr-FR');
          doc.setFontSize(8);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(100, 100, 100);
          doc.text('Genere le ' + genDate, pageW - margin, y + 4, { align: 'right' });
          y += 10;
          doc.setDrawColor(0, 0, 145);
          doc.setLineWidth(0.6);
          doc.line(margin, y, pageW - margin, y);
          y += 6;
        }

        function drawMetaTable(pairs) {
          const colW = contentW / 2 - 3;
          const LINE_H = 4.2;
          doc.setFontSize(9);
          pairs.forEach(([l1, v1, l2, v2]) => {
            doc.setFont('helvetica', 'normal');
            const lines1 = doc.splitTextToSize(l1 + ' : ' + (v1 || ''), colW);
            const lines2 = l2 ? doc.splitTextToSize(l2 + ' : ' + (v2 || ''), colW) : [];
            const nLines = Math.max(lines1.length, lines2.length);
            const rowH = nLines * LINE_H + 2;
            ensureSpace(rowH);
            doc.setFillColor(244, 244, 251);
            doc.rect(margin, y - 3, contentW, rowH, 'F');
            doc.setFont('helvetica', 'normal');
            lines1.forEach((l, idx) => doc.text(l, margin + 2, y + idx * LINE_H));
            lines2.forEach((l, idx) => doc.text(l, margin + colW + 6, y + idx * LINE_H));
            y += rowH + 1;
          });
          y += 4;
        }

        function drawMessages(messages) {
          const BODY_LINE_H = 4.6, TITLE_H = 7, LABEL_H = 5, ATTACH_H = 5.2;
          messages.forEach((m, i) => {
            const isAdmin = m.isAdmin === true || (m.isAdmin === null && i % 2 === 0);
            // Important : on fixe la police/taille du corps AVANT de mesurer le texte,
            // sinon splitTextToSize() mesure avec la police du message précédent
            // (bold/italic/plus petite) et le texte rendu ensuite déborde du cadre.
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9.5);
            const bodyLines = doc.splitTextToSize(m.body || '', contentW - 8);
            const attachNames = [
              ...(m.attachmentEls || []).map(a => a.innerText.trim()),
              ...(m.accuseEl ? ['Accuse de reception'] : [])
            ];
            const labelH = m.label ? LABEL_H : 0;
            const attachH = attachNames.length ? ATTACH_H : 0;
            const bodyH = bodyLines.length * BODY_LINE_H;
            const totalH = TITLE_H + 2 + labelH + bodyH + attachH + 6;

            if (totalH <= usableH && y + totalH > pageH - margin) { doc.addPage(); y = margin; }

            const blockStartY = y;
            doc.setFillColor(isAdmin ? 230 : 238, isAdmin ? 230 : 238, isAdmin ? 247 : 238);
            doc.rect(margin, y, contentW, TITLE_H, 'F');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8.5);
            doc.setTextColor(50, 50, 50);
            let senderLine = 'De : ' + (m.de || '');
            if (m.a) senderLine += '   ->   A : ' + m.a;
            doc.text(senderLine, margin + 3, y + 4.5);
            doc.text(m.date || '', pageW - margin - 3, y + 4.5, { align: 'right' });
            y += TITLE_H + 2;

            if (m.label) {
              doc.setFont('helvetica', 'italic'); doc.setFontSize(8); doc.setTextColor(100, 100, 100);
              doc.text(m.label, margin + 3, y); y += labelH;
            }

            doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(20, 20, 20);
            bodyLines.forEach(line => {
              if (y > pageH - margin - 2) { doc.addPage(); y = margin; }
              doc.text(line, margin + 3, y); y += BODY_LINE_H;
            });

            if (attachNames.length) {
              if (y > pageH - margin - 2) { doc.addPage(); y = margin; }
              doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(60, 60, 60);
              doc.text('[Piece jointe] ' + attachNames.join(', '), margin + 3, y);
              y += attachH;
            }

            if (y - blockStartY < usableH + 5) {
              const blockH = y - blockStartY + 2;
              doc.setDrawColor(180, 180, 210); doc.setLineWidth(0.3);
              doc.rect(margin, blockStartY, contentW, blockH);
            }
            y += 5;
          });
        }

        if (demandes && demandes.length) {
          demandes.forEach((d, idx) => {
            if (idx > 0) { doc.addPage(); y = margin; }
            const interlocuteurs = [];
            d.messages.forEach(m => {
              if (m.agent && !interlocuteurs.some(i => i.nom === m.agent.nom && i.telephone === m.agent.telephone)) {
                interlocuteurs.push(m.agent);
              }
            });
            drawHeader('Echange - Messagerie securisee impots.gouv.fr');
            const pairs = [
              ['Societe', company.societe, 'SIREN / SIRET', company.siren],
              ['Objet', d.meta.objet, 'N. de demande', d.meta.numero],
              ['Service', d.meta.service, 'Canal', d.meta.canal],
              ['Statut', d.meta.statut, 'Date de creation', d.meta.dateCreation],
              ['Dernier message', d.meta.dernierMessage, 'Nombre de messages', String(d.messages.length)]
            ];
            if (interlocuteurs.length) {
              pairs.push(['Interlocuteur(s) DGFiP', interlocuteurs.map(i => i.nom + ' - ' + i.telephone).join(' / '), '', '']);
            }
            drawMetaTable(pairs);
            const chronoMessages = d.messages.slice().reverse();
            drawMessages(chronoMessages);
          });
        } else {
          drawHeader('Echange - Messagerie securisee impots.gouv.fr');
          drawMetaTable([
            ['Societe', formMeta.societe, 'SIREN / SIRET', formMeta.siren],
            ['Objet', formMeta.objet, 'N. de demande', formMeta.ref],
            ['Nombre de messages', String(genericMessages.length), '', '']
          ]);
          drawMessages(genericMessages.slice().reverse());
        }

        return doc.output('arraybuffer');
      }

      async function buildAndDownload(formMeta, attachmentFiles) {
        try {
          await ensureLibsLoaded();
        } catch (e) {
          alert('Impossible de charger les librairies PDF. Réessaie, ou vérifie ta connexion.\n\nDétail : ' + e.message);
          return;
        }
        const company = getCompanyInfo();
        let genericMessages = [];
        if (selectedDemandes.length === 0 && selectedContainer) {
          const blocks = detectMessageBlocksGeneric(selectedContainer);
          genericMessages = blocks.map(extractMessageGeneric);
        }

        const mainPdfBytes = buildMainPdfBytes(formMeta, company, selectedDemandes, genericMessages);

        const filenameBase = selectedDemandes.length === 1
          ? 'export-messagerie-' + selectedDemandes[0].meta.numero
          : selectedDemandes.length > 1
            ? 'export-messagerie-' + selectedDemandes.length + '-demandes'
            : 'export-messagerie';

        if (!attachmentFiles || attachmentFiles.length === 0) {
          downloadBytes(mainPdfBytes, filenameBase + '.pdf');
          return;
        }

        try {
          const { PDFDocument } = PDFLib;
          const merged = await PDFDocument.create();
          const mainDoc = await PDFDocument.load(mainPdfBytes);
          const mainPages = await merged.copyPages(mainDoc, mainDoc.getPageIndices());
          mainPages.forEach(p => merged.addPage(p));

          for (const file of attachmentFiles) {
            try {
              const bytes = await file.arrayBuffer();
              const fdoc = await PDFDocument.load(bytes);
              const pages = await merged.copyPages(fdoc, fdoc.getPageIndices());
              pages.forEach(p => merged.addPage(p));
            } catch (e) {
              console.warn('Impossible de fusionner le fichier', file.name, e);
            }
          }

          const mergedBytes = await merged.save();
          downloadBytes(mergedBytes, filenameBase + '-complet.pdf');
        } catch (e) {
          console.error('Fusion PDF échouée, téléchargement du document principal seul.', e);
          downloadBytes(mainPdfBytes, filenameBase + '.pdf');
        }
      }

      function downloadBytes(bytes, filename) {
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }

      /* ---------------- Init ---------------- */

      function init() {
        // Le script Tampermonkey d'origine, s'il est encore actif, pose déjà ce bouton : on ne le double pas.
        if (document.getElementById('epdf-fab')) {
          console.info('[Atelier Messagerie] Export PDF déjà présent (script Tampermonkey ?) : module non affiché.');
          return;
        }
        injectStyles();
        buildUI();
        injectCheckboxColumn();
        watchTableForReinjection();
        ensureLibsLoaded().catch(e => console.warn('[Export PDF impots]', e.message));
      }

      if (document.readyState === 'complete' || document.readyState === 'interactive') {
        setTimeout(init, 800);
      } else {
        window.addEventListener('DOMContentLoaded', () => setTimeout(init, 800));
      }
    })();
})();
