// ==UserScript==
// @name         Téléchargement de la déclaration par un tiers
// @namespace    https://nicolas.chassard/atelier-messagerie-impots
// @version      1.0.0
// @description  Espace tiers déclarant (cfspart) : téléchargement de la déclaration en JSON.
// @author       Nicolas
// @match        https://cfspart.impots.gouv.fr/enp/accueilensupres.do*
// @run-at       document-idle
// @noframes
// ==/UserScript==
// CHANGELOG
//   1.0.0 (2026-12-08) : repris du script Tampermonkey « Boîte à outils impots.gouv » v1.6, sans changement de comportement (bouton ajouté même si la page a fini de charger avant l'injection).

(function () {
  'use strict';

    (function() {
        'use strict';

        function getNomContribuable() {
            const el = document.querySelector("span.font-bold");
            if (el) {
                return el.textContent.trim();
            }
            return "CONTRIBUABLE";
        }

        function getAnnee() {
            const texte = document.body.innerText;
            const match = texte.match(/Dernière connexion le .* (\d{4})/);

            if (match) {
                return parseInt(match[1], 10) - 1;
            }

            return new Date().getFullYear() - 1;
        }

        function ajouterBouton() {
            const lien = Array.from(document.querySelectorAll("a"))
                .find(a => a.href.includes("dpr.do") && a.textContent.includes("Déclaration par un tiers"));

            if (!lien) return;
            if (lien.parentElement.querySelector(".download-json-btn")) return;

            const btn = document.createElement("span");
            btn.textContent = " ⬇️";
            btn.style.cursor = "pointer";
            btn.style.marginLeft = "8px";
            btn.className = "download-json-btn";

            btn.addEventListener("click", async function(e) {
                e.preventDefault();

                try {
                    const nom = getNomContribuable();
                    const annee = getAnnee();

                    const nomFichier = `${nom} - declaration_par_un_tiers - ${annee}.json`;

                    const response = await fetch("https://cfspart.impots.gouv.fr/enp/dpr.do", {
                        credentials: "include"
                    });

                    const blob = await response.blob();

                    const url = window.URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = nomFichier;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    window.URL.revokeObjectURL(url);

                } catch (err) {
                    console.error("Erreur téléchargement :", err);
                    alert("Erreur lors du téléchargement.");
                }
            });

            lien.parentElement.insertBefore(btn, lien.nextSibling);
        }

        // Injecté par l'extension à document_idle : l'événement « load » a pu déjà avoir lieu.
        if (document.readyState === 'complete') setTimeout(ajouterBouton, 1000);
        else window.addEventListener('load', () => setTimeout(ajouterBouton, 1000));

    })();
})();
