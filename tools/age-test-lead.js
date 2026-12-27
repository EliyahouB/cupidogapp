// Outil de test (27.12.2026, lot 2 étape E) : vieillir UN lead de test pour tester la notation
// sans attendre 10 jours.
// - --list            : liste les leads (lecture seule) : identifiant du lead, date, statuts.
//                       Pas de nom, téléphone ni e-mail ; uid du client masqué.
// - <leadId>          : test à blanc (aucune écriture) : montre ce qui serait changé.
// - <leadId> --apply  : recule createdAt de 10 jours + 1 heure ; l'ancienne date est gardée
//                       dans testOriginalCreatedAt.
// - <leadId> --restore [--apply] : remet createdAt à testOriginalCreatedAt (test à blanc sans --apply).
// Un seul lead à la fois. Rien n'est supprimé. Factures, verrous et coffre ne sont pas touchés.
// Refuse : lead introuvable, lead bloqué, lead déjà noté, lead déjà vieilli.
// Aucun identifiant demandé : utilise la connexion de firebase-tools (firebase login).
const G = require("path").join(require("child_process").execSync("npm root -g").toString().trim(), "firebase-tools", "lib") + "/";
const { Client } = require(G + "apiv2");
const auth = require(G + "auth");

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const RESTORE = args.includes("--restore");
const LIST = args.includes("--list");
const leadId = args.find((a) => !a.startsWith("--"));
const BASE = "/projects/cupidog-3d60d/databases/(default)/documents";
const AGE_MS = (10 * 24 + 1) * 60 * 60 * 1000; // 10 jours + 1 heure

const str = (f) => (f && typeof f.stringValue === "string" ? f.stringValue : null);
const ts = (f) => (f && f.timestampValue) || null;
const mask = (id) => (id ? String(id).slice(0, 4) + "…" : "null");

(async () => {
  const cfg = require(require("os").homedir() + "/.config/configstore/firebase-tools.json");
  auth.setRefreshToken(cfg.tokens.refresh_token);
  const fs_ = new Client({ urlPrefix: "https://firestore.googleapis.com", apiVersion: "v1" });

  if (LIST) {
    const r = await fs_.post(`${BASE}:runQuery`, { structuredQuery: {
      from: [{ collectionId: "marketplace_leads" }],
      orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
    } });
    for (const x of r.body.filter((y) => y.document)) {
      const f = x.document.fields || {};
      const id = x.document.name.split("/").pop();
      const rated = f.hasBeenRated && f.hasBeenRated.booleanValue === true;
      console.log(`${id}  créé ${ts(f.createdAt) || "?"}  client ${mask(str(f.customerId))}  statut ${str(f.status) || "-"}  paiement ${str(f.paymentStatus) || "-"}  noté ${rated ? "oui" : "non"}${f.testOriginalCreatedAt ? "  (déjà vieilli)" : ""}`);
    }
    return;
  }

  if (!leadId) {
    console.log("Usage : node tools/age-test-lead.js --list | <leadId> [--restore] [--apply]");
    process.exit(1);
  }

  let doc;
  try {
    doc = (await fs_.get(`${BASE}/marketplace_leads/${leadId}`)).body;
  } catch (e) {
    if (e.status === 404) { console.log("Lead introuvable."); process.exit(1); }
    throw e;
  }
  const f = doc.fields || {};
  const created = ts(f.createdAt);
  const original = ts(f.testOriginalCreatedAt);
  console.log(`Mode : ${APPLY ? "ÉCRITURE (--apply)" : "test à blanc (aucune écriture)"}`);
  console.log(`Lead ${leadId} : client ${mask(str(f.customerId))}, statut ${str(f.status) || "-"}, paiement ${str(f.paymentStatus) || "-"}`);
  console.log(`createdAt actuel : ${created || "(absent)"}`);

  let newCreated, fields, mask_;
  if (RESTORE) {
    if (!original) { console.log("Refusé : ce lead n'a pas été vieilli par cet outil (pas de testOriginalCreatedAt)."); process.exit(1); }
    newCreated = original;
    // testOriginalCreatedAt est laissé en place (rien n'est supprimé) ; il est renommé en testRestoredFrom
    fields = { createdAt: { timestampValue: original }, testRestoredFrom: { timestampValue: created } };
    mask_ = ["createdAt", "testRestoredFrom"];
  } else {
    if (!created) { console.log("Refusé : createdAt absent."); process.exit(1); }
    if (str(f.status) === "blocked" || str(f.paymentStatus) === "blocked") { console.log("Refusé : lead bloqué (non notable)."); process.exit(1); }
    if (f.hasBeenRated && f.hasBeenRated.booleanValue === true) { console.log("Refusé : lead déjà noté."); process.exit(1); }
    if (original) { console.log("Refusé : lead déjà vieilli (utiliser --restore d'abord)."); process.exit(1); }
    newCreated = new Date(new Date(created).getTime() - AGE_MS).toISOString();
    fields = { createdAt: { timestampValue: newCreated }, testOriginalCreatedAt: { timestampValue: created } };
    mask_ = ["createdAt", "testOriginalCreatedAt"];
  }
  console.log(`createdAt après : ${newCreated}`);
  console.log(`Champs écrits : ${mask_.join(", ")} (aucun autre champ, aucun autre document)`);
  if (!APPLY) { console.log("Test à blanc : rien n'a été écrit."); return; }

  const qp = new URLSearchParams();
  for (const m of mask_) qp.append("updateMask.fieldPaths", m);
  qp.append("currentDocument.exists", "true");
  await fs_.patch(`${BASE}/marketplace_leads/${leadId}`, { fields }, { queryParams: qp });
  console.log("Écrit.");
})().catch((e) => {
  console.error("Erreur :", e.message, e.context && e.context.body ? JSON.stringify(e.context.body).slice(0, 300) : "");
  process.exit(1);
});
