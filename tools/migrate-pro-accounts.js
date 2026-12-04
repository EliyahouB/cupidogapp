// Mise à niveau des comptes pros existants (refonte des prestataires, 04.12.2026).
//
//   node tools/migrate-pro-accounts.js            → SIMULATION : affiche ce qui serait fait, n'écrit rien
//   node tools/migrate-pro-accounts.js --apply    → écrit les changements (seulement sur accord)
//
// Ce que fait le script (aucune suppression) :
//  1. Offre appliquée : Découverte tant que le premier mois n'est pas payé (offre demandée gardée
//     dans requestedPlan).
//  2. Comptes approuvés : profil passé en « professionnel » + prestataire / vendeur.
//  3. Comptes approuvés sans code de parrainage : code créé.
//  4. Services : suspendus si orphelins (sans providerId) ou si leur catégorie n'est pas celle du
//     compte pro (category_mismatch) ; offre, classement et prix des leads alignés sur le compte.
// Les règles de calcul reprennent celles de functions/index.js (effectiveProPlan,
// expectedServiceUpdates) : les garder identiques si l'une change.
//
// Utilise la connexion « firebase login » du poste (aucun mot de passe ni clé dans ce fichier).
// N'affiche ni nom, ni téléphone, ni e-mail : seulement le début des identifiants.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execSync } = require("child_process");

const APPLY = process.argv.includes("--apply");
const G = path.join(execSync("npm root -g").toString().trim(), "firebase-tools", "lib") + path.sep;
const PROJECT_ID = JSON.parse(fs.readFileSync(path.join(__dirname, "..", ".firebaserc"), "utf8")).projects.default;
const { Client } = require(G + "apiv2");
const auth = require(G + "auth");
const BASE = `/projects/${PROJECT_ID}/databases/(default)/documents`;

// Mêmes valeurs que functions/index.js
const LEAD_PRICES = {
  veterinaire: { pro: 45, pro_plus: 34 }, toiletteur: { pro: 35, pro_plus: 26 },
  educateur: { pro: 35, pro_plus: 26 }, pension: { pro: 30, pro_plus: 22 },
  dogwalker: { pro: 25, pro_plus: 19 }, assurance: { pro: 50, pro_plus: 38 },
  transport: { pro: 25, pro_plus: 19 }, photographe: { pro: 35, pro_plus: 26 },
};
const DECOUVERTE_LEAD_PRICE = 65;
const PLAN_RANKING = { pro_plus: 100, pro: 50, decouverte: 10 };

const short = (id) => (id ? String(id).slice(0, 4) + "…" : "(aucun)");

// --- Conversion des valeurs REST Firestore ---
function fromValue(v) {
  if (!v) return undefined;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return { __ts: v.timestampValue, toMillis: () => Date.parse(v.timestampValue) };
  if ("mapValue" in v) return fromFields(v.mapValue.fields || {});
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromValue);
  return undefined;
}
const fromFields = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, fromValue(v)]));
function toValue(x) {
  if (x === null || x === undefined) return { nullValue: null };
  if (x instanceof Date) return { timestampValue: x.toISOString() };
  if (typeof x === "string") return { stringValue: x };
  if (typeof x === "boolean") return { booleanValue: x };
  if (typeof x === "number") return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (typeof x === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(x).map(([k, v]) => [k, toValue(v)])) } };
  return { stringValue: String(x) };
}

function normalizeProPlan(raw) {
  const plan = String(raw || "").toLowerCase().trim();
  if (plan === "pro") return "pro";
  if (plan === "pro+" || plan === "pro_plus") return "pro_plus";
  return "decouverte";
}
function effectiveProPlan(pro) {
  const plan = normalizeProPlan(pro && pro.subscriptionPlan);
  if (plan === "decouverte") return plan;
  const paidUntil = pro.planPaidUntil && pro.planPaidUntil.toMillis ? pro.planPaidUntil.toMillis() : 0;
  return paidUntil > Date.now() ? plan : "decouverte";
}
function expectedServiceUpdates(service, pro) {
  const updates = {};
  let suspendReason = null;
  if (!service.providerId) suspendReason = "orphan_service";
  else if (pro && pro.activityType === "service_provider" && pro.serviceCategory && service.category !== pro.serviceCategory) {
    suspendReason = "category_mismatch";
  }
  if (suspendReason) {
    if (service.status !== "suspended") updates.status = "suspended";
    if (service.suspendedReason !== suspendReason) updates.suspendedReason = suspendReason;
  }
  if (pro) {
    const plan = effectiveProPlan(pro);
    if (service.abonnement !== plan) updates.abonnement = plan;
    if (service.ranking !== PLAN_RANKING[plan]) updates.ranking = PLAN_RANKING[plan];
    const grid = LEAD_PRICES[service.category];
    if (grid) {
      const cur = service.leadPrices || {};
      if (cur.pro !== grid.pro || cur.pro_plus !== grid.pro_plus || cur.decouverte !== DECOUVERTE_LEAD_PRICE) {
        updates.leadPrices = { pro: grid.pro, pro_plus: grid.pro_plus, decouverte: DECOUVERTE_LEAD_PRICE };
      }
    }
  }
  return { updates, suspendReason };
}

(async () => {
  const cfg = require(require("os").homedir() + "/.config/configstore/firebase-tools.json");
  auth.setRefreshToken(cfg.tokens.refresh_token);
  const c = new Client({ urlPrefix: "https://firestore.googleapis.com", apiVersion: "v1" });
  const all = async (coll) => (await c.post(BASE + ":runQuery", { structuredQuery: { from: [{ collectionId: coll }] } }))
    .body.filter((x) => x.document).map((x) => ({ id: x.document.name.split("/").pop(), data: fromFields(x.document.fields) }));
  const patch = async (docPath, updates) => {
    const mask = Object.keys(updates).map((k) => "updateMask.fieldPaths=" + encodeURIComponent(k)).join("&");
    await c.patch(`${BASE}/${docPath}?${mask}&currentDocument.exists=true`, { fields: Object.fromEntries(Object.entries(updates).map(([k, v]) => [k, toValue(v)])) });
  };

  const [pros, profiles, services, referrals] = await Promise.all([
    all("professional_accounts"), all("profiles"), all("marketplace_services"), all("referrals"),
  ]);
  const proById = Object.fromEntries(pros.map((p) => [p.id, p.data]));
  const profileById = Object.fromEntries(profiles.map((p) => [p.id, p.data]));
  const actions = [];
  const notes = [];

  for (const { id, data: pro } of pros) {
    const activity = String(pro.activityType || "").toLowerCase();
    if (!activity && !pro.status) { notes.push(`Compte pro ${short(id)} : document vide, rien n'est fait.`); continue; }

    // 1. Offre appliquée
    if (activity === "service_provider") {
      const stored = normalizeProPlan(pro.subscriptionPlan);
      const effective = effectiveProPlan(pro);
      if (pro.subscriptionPlan !== effective) {
        const updates = { subscriptionPlan: effective };
        if (stored !== "decouverte" && pro.requestedPlan !== stored) updates.requestedPlan = stored;
        actions.push({ label: `Compte pro ${short(id)} : offre ${pro.subscriptionPlan ?? "(vide)"} → ${effective}${updates.requestedPlan ? ` (offre demandée gardée : ${updates.requestedPlan})` : ""}`,
          run: () => patch(`professional_accounts/${id}`, updates) });
      }
    }

    if (pro.status !== "approved") continue;

    // 2. Profil passé en pro
    const providerType = activity === "service_provider" ? "prestataire" : (activity === "seller" || activity === "vendeur") ? "vendeur" : null;
    const profile = profileById[id];
    if (providerType && profile) {
      const desired = { userType: "professionnel", providerType, providerStatus: "approved" };
      const updates = Object.fromEntries(Object.entries(desired).filter(([k, v]) => profile[k] !== v));
      if (Object.keys(updates).length) {
        actions.push({ label: `Profil ${short(id)} : ${profile.userType || "?"} → professionnel / ${providerType}`,
          run: () => patch(`profiles/${id}`, updates) });
      }
    } else if (providerType && !profile) {
      notes.push(`Compte pro ${short(id)} : aucun profil, rien n'est fait.`);
    }

    // 3. Code de parrainage
    if (!referrals.some((r) => r.data.referrerId === id)) {
      actions.push({ label: `Compte pro ${short(id)} : création d'un code de parrainage`,
        run: async () => {
          const clean = String(pro.companyName || pro.businessName || "").toUpperCase().replace(/[^A-Z0-9]/g, "").substring(0, 6);
          const code = clean + crypto.randomBytes(4).toString("hex").toUpperCase().substring(0, clean ? 4 : 6);
          await c.post(`${BASE}/referrals`, { fields: Object.fromEntries(Object.entries({
            referrerId: id, code, businessName: String(pro.companyName || "").slice(0, 120), points: 0, totalReferrals: 0,
            isFounder: true, freeLeadsEarned: 0, boostsEarned: 0, freeMonthsEarned: 0, createdBy: "migration", createdAt: new Date(),
          }).map(([k, v]) => [k, toValue(v)])) });
        } });
    }

    // Carte obligatoire avant tout nouveau service (décision du 04.12.2026) : information seulement
    if (activity === "service_provider" && !pro.tranzilaToken) {
      notes.push(`Compte pro ${short(id)} : pas de carte → ne pourra plus créer de nouveau service avant d'en ajouter une (updateProCard).`);
    }
  }

  // 4. Services
  for (const { id, data: service } of services) {
    const pro = service.providerId ? proById[service.providerId] || null : null;
    const { updates, suspendReason } = expectedServiceUpdates(service, pro);
    if (Object.keys(updates).length) {
      const parts = [];
      if (updates.status) parts.push(`SUSPENDU (${suspendReason})`);
      if (updates.abonnement) parts.push(`abonnement ${service.abonnement ?? "(vide)"} → ${updates.abonnement}`);
      if (updates.ranking !== undefined) parts.push(`classement ${service.ranking ?? "(vide)"} → ${updates.ranking}`);
      if (updates.leadPrices) parts.push(`prix des leads → ${updates.leadPrices.pro}/${updates.leadPrices.pro_plus}/${updates.leadPrices.decouverte}`);
      actions.push({ label: `Service ${short(id)} (prestataire ${short(service.providerId)}, catégorie ${service.category}) : ${parts.join(", ")}`,
        run: () => patch(`marketplace_services/${id}`, { ...updates, serverSyncedAt: new Date() }) });
    }
  }

  console.log(APPLY ? "=== MISE À NIVEAU (écriture) ===" : "=== SIMULATION : rien n'est écrit ===");
  console.log(`Comptes pros : ${pros.length} · profils : ${profiles.length} · services : ${services.length} · codes de parrainage : ${referrals.length}\n`);
  actions.forEach((a, i) => console.log(`${i + 1}. ${a.label}`));
  if (!actions.length) console.log("Aucune action nécessaire.");
  if (notes.length) { console.log("\nÀ savoir :"); notes.forEach((n) => console.log(" - " + n)); }

  if (APPLY) {
    for (const a of actions) await a.run();
    console.log(`\n${actions.length} action(s) écrite(s).`);
  } else {
    console.log(`\n${actions.length} action(s) seraient faites. Pour écrire : node tools/migrate-pro-accounts.js --apply`);
  }
})().catch((e) => { console.error("ERREUR", e.message); process.exitCode = 1; });
