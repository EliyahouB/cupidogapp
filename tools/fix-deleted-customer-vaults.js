// Correction ponctuelle (28.12.2026) : coffres lead_contacts des clients dont le compte a été supprimé.
// Avant cette date, deleteMyAccount / adminDeleteAccount anonymisaient le lead mais pas son coffre :
// le nom, le téléphone et l'e-mail du client supprimé y restaient.
// Pour chaque lead marqué customerDeleted: true, le coffre lead_contacts/{leadId} est vidé comme le lead :
//   customerName = "Utilisateur supprimé", customerPhone = "", customerEmail = "", customerDeleted = true.
// Aucun document n'est supprimé. Les leads, factures et verrous ne sont pas modifiés.
// Par défaut : test à blanc (aucune écriture). Avec --apply : écrit.
// Affichage : identifiants des leads, uid masqués, NOMS des champs concernés (jamais leurs valeurs).
// Aucun identifiant demandé : utilise la connexion de firebase-tools (firebase login).
// Usage : node tools/fix-deleted-customer-vaults.js [--apply]
const G = require("path").join(require("child_process").execSync("npm root -g").toString().trim(), "firebase-tools", "lib") + "/";
const { Client } = require(G + "apiv2");
const auth = require(G + "auth");

const APPLY = process.argv.includes("--apply");
const BASE = "/projects/cupidog-3d60d/databases/(default)/documents";
const DELETED_USER_LABEL = "Utilisateur supprimé"; // même libellé que functions/index.js
const CONTACT_FIELDS = ["customerName", "customerPhone", "customerEmail"];
const TARGET = { customerName: DELETED_USER_LABEL, customerPhone: "", customerEmail: "" };

const str = (f) => (f && typeof f.stringValue === "string" ? f.stringValue : null);
const mask = (id) => (id ? String(id).slice(0, 4) + "…" : "null");

(async () => {
  const cfg = require(require("os").homedir() + "/.config/configstore/firebase-tools.json");
  auth.setRefreshToken(cfg.tokens.refresh_token);
  const fs_ = new Client({ urlPrefix: "https://firestore.googleapis.com", apiVersion: "v1" });

  const r = await fs_.post(`${BASE}:runQuery`, { structuredQuery: {
    from: [{ collectionId: "marketplace_leads" }],
    where: { fieldFilter: { field: { fieldPath: "customerDeleted" }, op: "EQUAL", value: { booleanValue: true } } },
  } });
  const leads = r.body.filter((x) => x.document).map((x) => x.document);

  console.log(`Mode : ${APPLY ? "ÉCRITURE (--apply)" : "test à blanc (aucune écriture)"}`);
  console.log(`Leads dont le client a supprimé son compte : ${leads.length}`);
  const totals = { aVider: 0, dejaVides: 0, sansCoffre: 0 };

  for (const lead of leads) {
    const id = lead.name.split("/").pop();
    const customer = str((lead.fields || {}).customerId);
    let vault;
    try {
      vault = (await fs_.get(`${BASE}/lead_contacts/${id}`)).body;
    } catch (e) {
      if (e.status !== 404) throw e;
      console.log(`  ${id} (client ${mask(customer)}) : aucun coffre, rien à faire`);
      totals.sansCoffre++;
      continue;
    }
    const vf = vault.fields || {};
    const toClear = CONTACT_FIELDS.filter((k) => vf[k] !== undefined && str(vf[k]) !== TARGET[k]);
    const flagMissing = !(vf.customerDeleted && vf.customerDeleted.booleanValue === true);
    if (!toClear.length && !flagMissing) {
      console.log(`  ${id} (client ${mask(customer)}) : coffre déjà vidé`);
      totals.dejaVides++;
      continue;
    }
    console.log(`  [${APPLY ? "écrit" : "à blanc"}] ${id} (client ${mask(customer)}) : champs vidés : ${toClear.length ? toClear.join(", ") : "aucun"}${flagMissing ? " ; customerDeleted = true" : ""}`);
    totals.aVider++;
    if (!APPLY) continue;

    const fields = {
      customerName: { stringValue: TARGET.customerName },
      customerPhone: { stringValue: "" },
      customerEmail: { stringValue: "" },
      customerDeleted: { booleanValue: true },
      updatedAt: { timestampValue: new Date().toISOString() },
    };
    const qp = new URLSearchParams();
    for (const k of Object.keys(fields)) qp.append("updateMask.fieldPaths", k);
    qp.append("currentDocument.updateTime", vault.updateTime); // seulement si le coffre n'a pas changé depuis la lecture
    await fs_.patch(`${BASE}/lead_contacts/${id}`, { fields }, { queryParams: qp });
  }

  console.log(`Résumé : ${totals.aVider} coffre(s) ${APPLY ? "vidé(s)" : "à vider"}, ${totals.dejaVides} déjà vidé(s), ${totals.sansCoffre} lead(s) sans coffre.`);
})().catch((e) => {
  console.error("ERREUR :", e.status || "", e.message, e.context && e.context.body ? JSON.stringify(e.context.body).slice(0, 200) : "");
  process.exit(1);
});
