// Correction ponctuelle (20.12.2026) : comptes vendeurs restés en « awaiting_token ».
// Un vendeur ne donne jamais de carte : sa fiche complète doit être en « pending » pour
// apparaître avec les boutons Approuver / Refuser du tableau de bord.
// Par défaut : test à blanc (aucune écriture). Avec --apply : écrit status = "pending".
// Aucun identifiant demandé : utilise la connexion de firebase-tools (firebase login).
// Usage : node tools/fix-seller-awaiting-token.js [--apply]
const G = require("path").join(require("child_process").execSync("npm root -g").toString().trim(), "firebase-tools", "lib") + "/";
const { Client } = require(G + "apiv2");
const auth = require(G + "auth");

const APPLY = process.argv.includes("--apply");
const PROJECT = "cupidog-3d60d";
const BASE = `/projects/${PROJECT}/databases/(default)/documents`;

(async () => {
  const cfg = require(require("os").homedir() + "/.config/configstore/firebase-tools.json");
  auth.setRefreshToken(cfg.tokens.refresh_token);
  const fs_ = new Client({ urlPrefix: "https://firestore.googleapis.com", apiVersion: "v1" });

  const r = await fs_.post(`${BASE}:runQuery`, { structuredQuery: {
    from: [{ collectionId: "professional_accounts" }],
    where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "awaiting_token" } } },
  } });
  const docs = r.body.filter((x) => x.document);
  const sellers = docs.filter((d) => d.document.fields.activityType?.stringValue === "seller");

  console.log(`Mode : ${APPLY ? "ÉCRITURE (--apply)" : "test à blanc (aucune écriture)"}`);
  console.log(`Comptes en awaiting_token : ${docs.length}, dont vendeurs : ${sellers.length}`);

  for (const d of sellers) {
    const id = d.document.name.split("/").pop();
    const f = d.document.fields;
    const label = `${id.slice(0, 4)}… (créé le ${f.createdAt?.timestampValue || "?"}, justificatif : ${f.teoudatOsek?.stringValue ? "oui" : "non"})`;
    if (!APPLY) {
      console.log(`  [à blanc] ${label} : status awaiting_token → pending`);
      continue;
    }
    // Écriture conditionnelle : seulement si le document n'a pas changé depuis la lecture
    await fs_.patch(`${BASE}/professional_accounts/${id}`,
      { fields: { status: { stringValue: "pending" } } },
      { queryParams: { "updateMask.fieldPaths": "status", "currentDocument.updateTime": d.document.updateTime } });
    console.log(`  [écrit] ${label} : status → pending`);
  }
  console.log("Terminé.");
})().catch((e) => { console.error("ERREUR :", e.message); process.exit(1); });
