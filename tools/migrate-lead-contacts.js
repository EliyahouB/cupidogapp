// Migration ponctuelle (22.12.2026) : coffre des coordonnées des leads (lead_contacts).
// Pour chaque lead existant :
//  - les coordonnées (nom, téléphone, e-mail du client) sont recopiées dans lead_contacts/{leadId}
//    (si le coffre n'existe pas encore) ;
//  - lead payé ou gratuit (paid / free_duplicate) : coordonnées laissées, contactsLocked = false ;
//  - ancien lead sans verrou lead_charges (leads de test d'avant la grille du serveur, décision B) :
//    coordonnées laissées, contactsLocked = false, jamais de nouvel essai de débit, facture non touchée ;
//  - lead avec verrou dont le paiement n'a pas réussi (failed, pending_token, blocked, retry_failed) :
//    coordonnées retirées du lead APRÈS la recopie dans le coffre, contactsLocked = true.
// Aucun document n'est supprimé. Les factures et les verrous ne sont pas modifiés.
// Par défaut : test à blanc (aucune écriture). Avec --apply : écrit.
// Aucun identifiant demandé : utilise la connexion de firebase-tools (firebase login).
// Usage : node tools/migrate-lead-contacts.js [--apply]
const G = require("path").join(require("child_process").execSync("npm root -g").toString().trim(), "firebase-tools", "lib") + "/";
const { Client } = require(G + "apiv2");
const auth = require(G + "auth");

const APPLY = process.argv.includes("--apply");
const BASE = "/projects/cupidog-3d60d/databases/(default)/documents";
const CONTACT_FIELDS = ["customerName", "customerPhone", "customerEmail"];
const UNLOCKED = ["paid", "free_duplicate"];
const LOCKED = ["failed", "pending_token", "blocked", "retry_failed"];

const str = (f) => (f && typeof f.stringValue === "string" ? f.stringValue : null);
const mask = (id) => (id ? String(id).slice(0, 4) + "…" : "null");

(async () => {
  const cfg = require(require("os").homedir() + "/.config/configstore/firebase-tools.json");
  auth.setRefreshToken(cfg.tokens.refresh_token);
  const fs_ = new Client({ urlPrefix: "https://firestore.googleapis.com", apiVersion: "v1" });
  const exists = async (path) => {
    try { await fs_.get(`${BASE}/${path}`); return true; } catch (e) { if (e.status === 404) return false; throw e; }
  };

  const r = await fs_.post(`${BASE}:runQuery`, { structuredQuery: {
    from: [{ collectionId: "marketplace_leads" }],
    orderBy: [{ field: { fieldPath: "createdAt" } }],
  } });
  const leads = r.body.filter((x) => x.document).map((x) => x.document);

  console.log(`Mode : ${APPLY ? "ÉCRITURE (--apply)" : "test à blanc (aucune écriture)"}`);
  console.log(`Leads : ${leads.length}`);
  const totals = { coffre: 0, laisses: 0, caches: 0, ignores: 0 };

  for (const doc of leads) {
    const id = doc.name.split("/").pop();
    const f = doc.fields || {};
    const payment = str(f.paymentStatus);
    const contacts = {};
    for (const k of CONTACT_FIELDS) if (str(f[k]) && str(f[k]).trim()) contacts[k] = { stringValue: str(f[k]) };
    const hasLock = await exists(`lead_charges/${id}`);
    const hasVault = await exists(`lead_contacts/${id}`);

    let action;
    if (!hasLock) action = "ancien";
    else if (UNLOCKED.includes(payment)) action = "visible";
    else if (LOCKED.includes(payment)) action = "cache";
    else action = "ignore"; // paiement en cours : laissé au serveur

    const label = `${mask(id)} créé ${(str(f.createdAt) || (f.createdAt && f.createdAt.timestampValue) || "?").slice(0, 10)}, paiement ${payment || "(aucun)"}, verrou ${hasLock ? "oui" : "non"}`;
    if (action === "ignore") {
      console.log(`  [ignoré] ${label} : paiement en cours, rien à faire`);
      totals.ignores++;
      continue;
    }
    const copyToVault = !hasVault && Object.keys(contacts).length > 0;
    const plan = [
      copyToVault ? `coordonnées (${Object.keys(contacts).length} champ(s)) recopiées dans le coffre` : (hasVault ? "coffre déjà présent" : "aucune coordonnée à recopier"),
      action === "cache" ? "coordonnées RETIRÉES du lead, contactsLocked = true" : `coordonnées laissées dans le lead, contactsLocked = false${action === "ancien" ? " (ancien lead, jamais repris)" : ""}`,
    ];
    console.log(`  [${APPLY ? "écrit" : "à blanc"}] ${label} : ${plan.join(" ; ")}`);
    if (copyToVault) totals.coffre++;
    if (action === "cache") totals.caches++; else totals.laisses++;
    if (!APPLY) continue;

    // 1. Coffre (création seulement s'il n'existe pas)
    if (copyToVault) {
      await fs_.post(`${BASE}/lead_contacts`, {
        fields: {
          leadId: { stringValue: id },
          customerId: f.customerId || { nullValue: null },
          providerId: f.providerId && str(f.providerId) ? f.providerId : (f.blockedProviderId || { nullValue: null }),
          ...contacts,
          migratedAt: { timestampValue: new Date().toISOString() },
        },
      }, { queryParams: { documentId: id } });
    }
    // 2. Lead : seulement si le document n'a pas changé depuis la lecture
    const mask_ = ["contactsLocked"];
    if (action === "cache") mask_.push(...CONTACT_FIELDS.filter((k) => f[k] !== undefined));
    await fs_.patch(`${BASE}/marketplace_leads/${id}`,
      { fields: { contactsLocked: { booleanValue: action === "cache" } } },
      { queryParams: { "updateMask.fieldPaths": mask_, "currentDocument.updateTime": doc.updateTime } });
  }

  console.log(`Résumé : ${totals.coffre} coffre(s) créé(s), ${totals.laisses} lead(s) avec coordonnées laissées, ${totals.caches} lead(s) avec coordonnées retirées, ${totals.ignores} ignoré(s).`);
  console.log("Terminé.");
})().catch((e) => { console.error("ERREUR :", e.status || "", e.message); process.exit(1); });
