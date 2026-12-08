// ==UserScript==
// @name         Téléchargement des PDF de TVA
// @namespace    https://nicolas.chassard/atelier-messagerie-impots
// @version      1.0.0
// @description  Déclarations de TVA : bouton « Tout télécharger » (logique rectificative).
// @author       Nicolas
// @match        https://cfspro.impots.gouv.fr/adelie2mapi/xhtml/impots/tva/declarations_tva.xhtml?*
// @run-at       document-idle
// @noframes
// ==/UserScript==
// CHANGELOG
//   1.0.0 (2026-12-08) : repris du script Tampermonkey « Boîte à outils impots.gouv » v1.6, sans changement de comportement.

(function () {
  'use strict';

    (function () {
        'use strict';

        function addButton(text, id, callback) {
            let b = document.createElement("button");
            b.innerText = text;
            b.id = id;
            b.style.position = "fixed";
            b.style.top = "90px";
            b.style.right = "10px";
            b.style.padding = "10px";
            b.style.background = "#0073e6";
            b.style.color = "white";
            b.style.border = "none";
            b.style.borderRadius = "5px";
            b.style.cursor = "pointer";
            b.style.zIndex = "1000";
            b.onclick = callback;
            document.body.appendChild(b);
        }

        function getCompanyName() {
            let h1 = document.querySelector("h1");
            return h1 ? h1.innerText.trim() : "Entreprise";
        }

        function getDocumentType() {
            let m = window.location.href.match(/impots\/([^\/]+)\//);
            return m ? m[1].toUpperCase() : "DOCUMENT";
        }

        function getColumnIndex(label) {
            let headers = Array.from(document.querySelectorAll("th"));
            return headers.findIndex(h => h.innerText.includes(label));
        }

        const idxPeriode = getColumnIndex("Période");
        const idxDepot   = getColumnIndex("Type de dépôt");

        function getRowValue(row, idx) {
            let cells = row.querySelectorAll("td");
            if (idx === -1 || cells.length <= idx) return "";
            return cells[idx].innerText.trim();
        }

        function collectDeclarations() {
            let rows = Array.from(document.querySelectorAll("tbody tr"));
            let byPeriod = {};

            rows.forEach(row => {
                let periode = getRowValue(row, idxPeriode).replace(/\//g, "-");
                let depot   = getRowValue(row, idxDepot);

                if (!periode) return;

                if (!byPeriod[periode]) byPeriod[periode] = [];
                byPeriod[periode].push({ row, depot });
            });

            let selectedRows = [];

            Object.values(byPeriod).forEach(entries => {
                let hasRectif = entries.some(e =>
                    e.depot.toLowerCase().includes("rectificative")
                );

                entries.forEach(e => {
                    if (hasRectif && e.depot.toLowerCase().includes("initiale")) {
                        return; // ⛔ on ignore l'initiale
                    }
                    selectedRows.push(e);
                });
            });

            return selectedRows;
        }

        function getPdfLinks() {
            let links = [];
            let rowsToProcess = collectDeclarations();
            let processedRows = new Set();

            rowsToProcess.forEach(({ row, depot }) => {
                if (processedRows.has(row)) return;
                processedRows.add(row);

                let a = row.querySelector("a[onclick*='mojarra.jsfcljs']");
                if (!a) return;

                let onclick = a.getAttribute("onclick");
                let match = onclick.match(/'([^']+)'/g);
                if (!match) return;

                let formId = match[0].replace(/'/g, "");
                let form = document.getElementById(formId);
                if (!form) return;

                let formData = new FormData(form);
                match.forEach(m => {
                    let k = m.replace(/'/g, "");
                    formData.append(k, k);
                });

                let periode = getRowValue(row, idxPeriode).replace(/\//g, "-");

                let fileName =
                    `${getCompanyName()} - ${getDocumentType()} - ${depot} - ${periode}.pdf`;

                links.push({
                    form,
                    data: formData,
                    fileName
                });
            });

            return links;
        }

        function downloadAllPdfs() {
            let links = getPdfLinks();

            links.forEach((l, i) => {
                setTimeout(() => {
                    fetch(l.form.action, {
                        method: "POST",
                        body: l.data
                    })
                    .then(r => r.ok ? r.blob() : Promise.reject(r.statusText))
                    .then(blob => {
                        let a = document.createElement("a");
                        a.href = URL.createObjectURL(blob);
                        a.download = l.fileName;
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                    })
                    .catch(e => console.error("Erreur téléchargement :", e));
                }, i * 1000);
            });
        }

        addButton("Tout télécharger", "downloadAll", downloadAllPdfs);

    })();
})();
