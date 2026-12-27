// Test des règles Firestore SANS déploiement et SANS toucher aux données :
// simule des lectures/écritures avec l API Firebase Rules (comme le "Rules Playground").
// Utilise la connexion de "firebase login" déjà ouverte sur le poste (aucun mot de passe,
// aucune clé dans ce fichier). Lancer depuis la racine du projet : node tools/rulestest.js
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const G = path.join(execSync("npm root -g").toString().trim(), "firebase-tools", "lib") + path.sep;
const PROJECT_ID = JSON.parse(fs.readFileSync(path.join(__dirname, "..", ".firebaserc"), "utf8")).projects.default;
const { Client } = require(G + "apiv2"); const auth = require(G + "auth");
const source = fs.readFileSync(path.join(__dirname, "..", "firestore.rules"), "utf8");
const P = (p) => "/databases/(default)/documents/" + p;
const U = "user_test_1", OTHER = "user_test_2", ADMIN = "pNoNYjpzYeW1rnQiStF0RYJSiVJ2";
const au = (uid, token = {}) => ({ uid, token: { sub: uid, ...token } });
const base = { uid: U, email: "x@test.dev", createdAt: "2026-01-01", userType: "particulier", name: "", city: "",
  bio: "", phone: "", hideProfile: false, nomadMode: true, emailVerified: false, onboardingCompleted: false,
  purpose: "", gender: "", abonnement: "gratuit", photoUrl: null, displayName: "" };
const existing = { ...base, onboardingCompleted: true, totalConversationsCreated: 5 };
// opts : { mocks: [...], time: "ISO" } — mocks simulent les lectures get()/exists() des règles
const tc = (name, expectation, method, path, authObj, newData, oldData, opts = {}) => ({ name, expectation, method, path, authObj, newData, oldData, ...opts });
const getMock = (path, data) => ({ function: "get", args: [{ exactValue: P(path) }], result: { value: { data } } });
const existsMock = (path, value) => ({ function: "exists", args: [{ exactValue: P(path) }], result: { value } });
const cases = [
  tc("profil: création e-mail particulier", "ALLOW", "create", "profiles/" + U, au(U), base),
  tc("profil: création avec abonnement premium", "DENY", "create", "profiles/" + U, au(U), { ...base, abonnement: "premium" }),
  tc("profil: création pro (pending)", "ALLOW", "create", "profiles/" + U, au(U), { ...base, userType: "professionnel", providerType: "prestataire", providerStatus: "pending", subscription: "none" }),
  tc("profil: création pro déjà approuvé", "DENY", "create", "profiles/" + U, au(U), { ...base, userType: "professionnel", providerType: "prestataire", providerStatus: "approved" }),
  tc("profil: création Google e-mail vérifié (jeton)", "ALLOW", "create", "profiles/" + U, au(U, { email_verified: true }), { ...base, emailVerified: true }),
  tc("profil: création emailVerified sans jeton", "DENY", "create", "profiles/" + U, au(U), { ...base, emailVerified: true }),
  tc("profil: création phoneVerified avec numéro (jeton)", "ALLOW", "create", "profiles/" + U, au(U, { phone_number: "+972500000000" }), { ...base, phoneVerified: true }),
  tc("profil: création phoneVerified sans numéro", "DENY", "create", "profiles/" + U, au(U), { ...base, phoneVerified: true }),
  tc("profil: création pour un autre uid", "DENY", "create", "profiles/" + OTHER, au(U), { ...base, uid: OTHER }),
  tc("profil: onboarding (nom, ville, justificatif false, code parrain)", "ALLOW", "update", "profiles/" + U, au(U), { ...existing, name: "A", displayName: "A", city: "Haifa", gender: "Homme", purpose: "Rencontre", legalDocumentVerified: false, usedReferralCode: "ABC", updatedAt: "2026-11-22" }, existing),
  tc("profil: EditField bio", "ALLOW", "update", "profiles/" + U, au(U), { ...existing, bio: "Bonjour" }, existing),
  tc("profil: mode nomade", "ALLOW", "update", "profiles/" + U, au(U), { ...existing, nomadMode: false }, existing),
  tc("FAILLE: se donner premium", "DENY", "update", "profiles/" + U, au(U), { ...existing, abonnement: "premium" }, existing),
  tc("FAILLE: date de fin d'abonnement", "DENY", "update", "profiles/" + U, au(U), { ...existing, subscriptionEndDate: "2030-01-01" }, existing),
  tc("FAILLE: passer professionnel", "DENY", "update", "profiles/" + U, au(U), { ...existing, userType: "professionnel" }, existing),
  tc("FAILLE: providerStatus approved", "DENY", "update", "profiles/" + U, au(U), { ...existing, providerStatus: "approved" }, existing),
  tc("FAILLE: isAdmin", "DENY", "update", "profiles/" + U, au(U), { ...existing, isAdmin: true }, existing),
  tc("FAILLE: compteur remis à 0", "DENY", "update", "profiles/" + U, au(U), { ...existing, totalConversationsCreated: 0 }, existing),
  tc("compteur +1", "ALLOW", "update", "profiles/" + U, au(U), { ...existing, totalConversationsCreated: 6 }, existing),
  tc("compteur absent -> 1", "ALLOW", "update", "profiles/" + U, au(U), { ...base, totalConversationsCreated: 1 }, base),
  tc("FAILLE: compteur +5", "DENY", "update", "profiles/" + U, au(U), { ...existing, totalConversationsCreated: 10 }, existing),
  tc("statut: se suspendre", "ALLOW", "update", "profiles/" + U, au(U), { ...existing, status: "suspendu" }, existing),
  tc("statut: autre valeur", "DENY", "update", "profiles/" + U, au(U), { ...existing, status: "actif" }, existing),
  tc("statut: retirer la suspension", "DENY", "update", "profiles/" + U, au(U), existing, { ...existing, status: "suspendu" }),
  tc("parrainage: freeBoosts 0->1 + referredBy", "ALLOW", "update", "profiles/" + U, au(U), { ...existing, freeBoosts: 1, referredBy: "R1", referredByCode: "ABC" }, existing),
  tc("FAILLE: freeBoosts 1->5", "DENY", "update", "profiles/" + U, au(U), { ...existing, freeBoosts: 5 }, { ...existing, freeBoosts: 1 }),
  tc("FAILLE: changer referredBy", "DENY", "update", "profiles/" + U, au(U), { ...existing, referredBy: "R2" }, { ...existing, referredBy: "R1" }),
  tc("FAILLE: justificatif validé par soi-même", "DENY", "update", "profiles/" + U, au(U), { ...existing, legalDocumentVerified: true }, { ...existing, legalDocumentVerified: false }),
  tc("FAILLE: modifier le profil d'un autre", "DENY", "update", "profiles/" + OTHER, au(U), { ...existing, uid: OTHER, bio: "x" }, { ...existing, uid: OTHER }),
  tc("admin: changer l'abonnement", "ALLOW", "update", "profiles/" + U, au(ADMIN), { ...existing, abonnement: "premium" }, existing),
  tc("profil: suppression du compte", "ALLOW", "delete", "profiles/" + U, au(U), null, existing),
  tc("users: pushToken (création)", "ALLOW", "create", "users/" + U, au(U), { pushToken: "ExponentPushToken[abc]" }),
  tc("users: pushToken (mise à jour)", "ALLOW", "update", "users/" + U, au(U), { pushToken: "ExponentPushToken[def]" }, { pushToken: "ExponentPushToken[abc]" }),
  tc("FAILLE users: ajouter un e-mail", "DENY", "update", "users/" + U, au(U), { pushToken: "t", email: "pirate@x.dev" }, { pushToken: "t" }),
  tc("FAILLE users: écrire chez un autre", "DENY", "update", "users/" + OTHER, au(U), { pushToken: "t" }, { pushToken: "s" }),
  tc("users: suppression du compte", "ALLOW", "delete", "users/" + U, au(U), null, { pushToken: "t" }),
  tc("users/dogs: ajouter son chien (inchangé)", "ALLOW", "create", "users/" + U + "/dogs/d1", au(U), { name: "Rex", purpose: "Vente" }),
];

// ===== Cas ajoutés le 30.11.2026 : I5, I6, M1 à M4, commandes =====
const NOW = "2026-11-30T12:00:00Z";
const conv = { participants: [U, OTHER], lastMessage: "", lastMessageTime: "2026-11-30", unreadCount: { [U]: 0, [OTHER]: 0 }, createdAt: "2026-11-30", dogName: "Rex", dogPhotoUrl: null };
const lead = { customerId: U, serviceId: "S1", providerId: "P1", createdAt: "2026-11-01T00:00:00Z" };
const review = { leadId: "L1", serviceId: "S1", providerId: "P1", customerId: U, rating: 4, createdAt: "2026-11-30", updatedAt: "2026-11-30" };
const leadMock = (data) => getMock("marketplace_leads/L1", data);
const service = { providerId: "P1", category: "veterinaire", status: "active", rating: 4.5, reviewsCount: 2, description: "x" };
const refCode = { referrerId: U, code: "ABC123", businessName: "Test", points: 0, totalReferrals: 0, isFounder: true, freeLeadsEarned: 0, boostsEarned: 0, freeMonthsEarned: 0, createdAt: "2026-11-30" };
const product = { sellerId: U, name: "Collier", price: 50, stock: 5, status: "active", sold: 3, commission: 20, sellerPayout: 40 };
const proMocks = (uid, status) => [existsMock("professional_accounts/" + uid, status !== null), getMock("professional_accounts/" + uid, { status })];
cases.push(
  // I5 – matches
  tc("I5 match: création par l'app", "DENY", "create", "matches/m1", au(U), { users: [U, OTHER] }),
  tc("I5 match: modification", "DENY", "update", "matches/m1", au(U), { users: [U, OTHER], x: 1 }, { users: [U, OTHER] }),
  tc("I5 match: suppression par un participant (compte)", "ALLOW", "delete", "matches/m1", au(U), null, { users: [U, OTHER] }),
  tc("I5 match: suppression par un tiers", "DENY", "delete", "matches/m1", au("user_test_3"), null, { users: [U, OTHER] }),
  // I5 – conversations
  tc("I5 conversation: création à 2 dont soi", "ALLOW", "create", "conversations/c1", au(U), conv),
  tc("I5 conversation: 3 participants", "DENY", "create", "conversations/c1", au(U), { ...conv, participants: [U, OTHER, "user_test_3"] }),
  tc("I5 conversation: sans soi", "DENY", "create", "conversations/c1", au(U), { ...conv, participants: [OTHER, "user_test_3"] }),
  tc("I5 conversation: soi deux fois", "DENY", "create", "conversations/c1", au(U), { ...conv, participants: [U, U] }),
  tc("I5 conversation: envoi de message (lastMessage, unreadCount)", "ALLOW", "update", "conversations/c1", au(U), { ...conv, lastMessage: "Salut", lastMessageTime: "2026-11-30T10:00", unreadCount: { [U]: 0, [OTHER]: 1 } }, conv),
  tc("I5 conversation: ajouter un participant", "DENY", "update", "conversations/c1", au(U), { ...conv, participants: [U, OTHER, "user_test_3"] }, conv),
  tc("I5 conversation: modifiée par un tiers", "DENY", "update", "conversations/c1", au("user_test_3"), { ...conv, lastMessage: "x" }, conv),
  // M1 – likes
  tc("M1 like: chien existant", "ALLOW", "create", "likes/k1", au(U), { fromUserId: U, toDogId: "d9", toOwnerId: OTHER, createdAt: "2026-11-30" }, null, { mocks: [existsMock(`users/${OTHER}/dogs/d9`, true)] }),
  tc("M1 like: chien inexistant", "DENY", "create", "likes/k1", au(U), { fromUserId: U, toDogId: "d9", toOwnerId: OTHER, createdAt: "2026-11-30" }, null, { mocks: [existsMock(`users/${OTHER}/dogs/d9`, false)] }),
  tc("M1 like: son propre chien", "DENY", "create", "likes/k1", au(U), { fromUserId: U, toDogId: "d1", toOwnerId: U, createdAt: "2026-11-30" }, null, { mocks: [existsMock(`users/${U}/dogs/d1`, true)] }),
  tc("M1 like: au nom d'un autre", "DENY", "create", "likes/k1", au(U), { fromUserId: OTHER, toDogId: "d9", toOwnerId: "user_test_3", createdAt: "2026-11-30" }, null, { mocks: [existsMock("users/user_test_3/dogs/d9", true)] }),
  tc("M1 like: marquer lu (destinataire, inchangé)", "ALLOW", "update", "likes/k1", au(OTHER), { fromUserId: U, toDogId: "d9", toOwnerId: OTHER, isRead: true }, { fromUserId: U, toDogId: "d9", toOwnerId: OTHER, isRead: false }),
  // I6 – avis
  tc("I6 avis: client du lead, note 4, après 10 jours", "ALLOW", "create", "marketplace_reviews/r1", au(U), review, null, { mocks: [leadMock(lead)], time: NOW }),
  tc("I6 avis: note 6", "DENY", "create", "marketplace_reviews/r1", au(U), { ...review, rating: 6 }, null, { mocks: [leadMock(lead)], time: NOW }),
  tc("I6 avis: note 3.5", "DENY", "create", "marketplace_reviews/r1", au(U), { ...review, rating: 3.5 }, null, { mocks: [leadMock(lead)], time: NOW }),
  tc("I6 avis: lead d'un autre client", "DENY", "create", "marketplace_reviews/r1", au(U), review, null, { mocks: [leadMock({ ...lead, customerId: OTHER })], time: NOW }),
  tc("I6 avis: avant 10 jours", "DENY", "create", "marketplace_reviews/r1", au(U), review, null, { mocks: [leadMock(lead)], time: "2026-11-05T00:00:00Z" }),
  tc("I6 avis: mauvais service", "DENY", "create", "marketplace_reviews/r1", au(U), { ...review, serviceId: "S2" }, null, { mocks: [leadMock(lead)], time: NOW }),
  // Ancien cas (avant le 27.12.2026, sans date : la modification n'avait pas de limite) :
  // tc("I6 avis: modifier sa note", "ALLOW", "update", "marketplace_reviews/r1", au(U), { ...review, rating: 2, updatedAt: "2026-12-01" }, review),
  // Même cas, avec une date d'avis complète et une modification 1 jour après (règle des 7 jours)
  tc("I6 avis: modifier sa note", "ALLOW", "update", "marketplace_reviews/r1", au(U), { ...review, createdAt: "2026-11-30T00:00:00Z", rating: 2, updatedAt: "2026-12-01" }, { ...review, createdAt: "2026-11-30T00:00:00Z" }, { time: "2026-12-01T00:00:00Z" }),
  tc("I6 avis: modifier note + service", "DENY", "update", "marketplace_reviews/r1", au(U), { ...review, rating: 2, serviceId: "S2" }, review),
  tc("I6 avis: modifier l'avis d'un autre", "DENY", "update", "marketplace_reviews/r1", au(OTHER), { ...review, rating: 1 }, review),
  tc("I6 avis: lecture connecté", "ALLOW", "get", "marketplace_reviews/r1", au(OTHER), null, review),
  tc("I6 avis: lecture sans connexion", "DENY", "get", "marketplace_reviews/r1", null, null, review),
  // I6 – notes des services
  tc("I6 service: un tiers change la note", "DENY", "update", "marketplace_services/S1", au(OTHER), { ...service, rating: 5, reviewsCount: 99 }, service),
  tc("I6 service: le prestataire change sa note", "DENY", "update", "marketplace_services/S1", au("P1"), { ...service, rating: 5 }, service),
  tc("I6 service: le prestataire change sa description", "ALLOW", "update", "marketplace_services/S1", au("P1"), { ...service, description: "Nouvelle" }, service),
  // I6 – parrainage
  tc("I6 parrainage: créer son code (compteurs à 0)", "ALLOW", "create", "referrals/R1", au(U), refCode),
  tc("I6 parrainage: créer un code avec 50 points", "DENY", "create", "referrals/R1", au(U), { ...refCode, points: 50 }),
  tc("I6 parrainage: créer le code d'un autre", "DENY", "create", "referrals/R1", au(U), { ...refCode, referrerId: OTHER }),
  tc("I6 parrainage: le parrain se donne des points", "DENY", "update", "referrals/R1", au(U), { ...refCode, points: 100, freeMonthsEarned: 2 }, refCode),
  tc("I6 parrainage: admin modifie", "ALLOW", "update", "referrals/R1", au(ADMIN), { ...refCode, points: 1 }, refCode),
  tc("I6 parrainage: historique lu par le parrain", "ALLOW", "get", "referrals/R1/history/h1", au(U), null, { referredUserId: OTHER }, { mocks: [getMock("referrals/R1", refCode)] }),
  tc("I6 parrainage: historique lu par un autre", "DENY", "get", "referrals/R1/history/h1", au(OTHER), null, { referredUserId: OTHER }, { mocks: [getMock("referrals/R1", refCode)] }),
  tc("I6 parrainage: historique écrit par l'app", "DENY", "create", "referrals/R1/history/h1", au(U), { referredUserId: OTHER }, null, { mocks: [getMock("referrals/R1", refCode)] }),
  tc("I6 parrainage: le filleul se marque « validé » lui-même", "DENY", "update", "profiles/" + U, au(U), { ...existing, referralStatus: "applied", referralAppliedAt: "2026-11-30" }, existing),
  // M2 – factures
  tc("M2 facture: lecture par userId (facture serveur)", "ALLOW", "get", "invoices/i1", au(U), null, { userId: U, type: "lead", amount: 45 }),
  tc("M2 facture: lecture de la facture d'un autre", "DENY", "get", "invoices/i1", au(OTHER), null, { userId: U, type: "lead", amount: 45 }),
  tc("M2 facture: création par un utilisateur", "DENY", "create", "invoices/i1", au(U), { userId: U, type: "lead", amount: 0, status: "paid" }),
  // M3 – notifications
  tc("M3 notification: marquer lue", "ALLOW", "update", "notifications/n1", au(U), { userId: U, title: "t", read: true }, { userId: U, title: "t", read: false }),
  tc("M3 notification: changer le texte", "DENY", "update", "notifications/n1", au(U), { userId: U, title: "autre", read: false }, { userId: U, title: "t", read: false }),
  // M4 – produits
  tc("M4 produit: vendeur approuvé modifie prix et stock", "ALLOW", "update", "marketplace_products/p1", au(U), { ...product, price: 60, stock: 10 }, product, { mocks: proMocks(U, "approved") }),
  tc("M4 produit: vendeur approuvé suspend son produit", "ALLOW", "update", "marketplace_products/p1", au(U), { ...product, status: "suspended" }, product, { mocks: proMocks(U, "approved") }),
  tc("M4 produit: vendeur change le compteur sold", "DENY", "update", "marketplace_products/p1", au(U), { ...product, sold: 0 }, product, { mocks: proMocks(U, "approved") }),
  tc("M4 produit: vendeur non approuvé", "DENY", "update", "marketplace_products/p1", au(U), { ...product, price: 60 }, product, { mocks: proMocks(U, "pending") }),
  tc("M4 produit: modifié par un autre", "DENY", "update", "marketplace_products/p1", au(OTHER), { ...product, price: 1 }, product, { mocks: proMocks(OTHER, "approved") }),
  // Commandes – lecture par les vendeurs
  tc("Commande: lue par un vendeur (sellerIds)", "ALLOW", "get", "marketplace_orders/o1", au(OTHER), null, { customerId: U, sellerIds: [OTHER], status: "paid" }),
  tc("Commande: lue par le client", "ALLOW", "get", "marketplace_orders/o1", au(U), null, { customerId: U, sellerIds: [OTHER], status: "paid" }),
  tc("Commande: lue par un tiers", "DENY", "get", "marketplace_orders/o1", au("user_test_3"), null, { customerId: U, sellerIds: [OTHER], status: "paid" }),
);

// ===== Cas ajoutés le 30.11.2026 (suite) : leads 8A / 8B, langue du profil =====
const svcMock = (providerId = "P1") => [getMock("marketplace_services/S1", { providerId, status: "active", category: "veterinaire" })];
// Lead tel que l'ancienne version (createLead) l'écrit
const newLead = { serviceId: "S1", providerId: "P1", providerName: "Vet", customerId: U, customerName: "A", customerPhone: "+972500000000",
  customerEmail: "", message: "Bonjour", leadPrice: 45, serviceCategory: "veterinaire", status: "pending", createdAt: NOW,
  canRateAfter: "2026-12-10T12:00:00Z", hasBeenRated: false, reviewId: null };
const storedLead = { ...newLead, createdAt: "2026-11-01T00:00:00Z", paymentStatus: "paid", amountCharged: 45 };
cases.push(
  tc("8A lead: création ancienne version (createLead)", "ALLOW", "create", "marketplace_leads/L9", au(U), newLead, null, { mocks: svcMock(), time: NOW }),
  tc("8A lead: avec paymentStatus « paid »", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, paymentStatus: "paid" }, null, { mocks: svcMock(), time: NOW }),
  tc("8A lead: se marque « gratuit » (chargeable false)", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, quotaReserved: true, chargeable: false }, null, { mocks: svcMock(), time: NOW }),
  tc("8A lead: sur son propre service", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, providerId: U }, null, { mocks: svcMock(U), time: NOW }),
  tc("8A lead: prestataire différent de celui du service", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, providerId: OTHER }, null, { mocks: svcMock("P1"), time: NOW }),
  tc("8A lead: date de création antidatée", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, createdAt: "2026-10-01T00:00:00Z" }, null, { mocks: svcMock(), time: NOW }),
  tc("8A lead: statut « contacted » à la création", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, status: "contacted" }, null, { mocks: svcMock(), time: NOW }),
  tc("8A lead: au nom d'un autre client", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, customerId: OTHER }, null, { mocks: svcMock(), time: NOW }),
  tc("8B lead: le client note (hasBeenRated, reviewId)", "ALLOW", "update", "marketplace_leads/L1", au(U), { ...storedLead, hasBeenRated: true, reviewId: "r1" }, storedLead),
  tc("8B lead: le client remet un prestataire sur un lead bloqué", "DENY", "update", "marketplace_leads/L1", au(U), { ...storedLead, providerId: "P1", status: "pending" }, { ...storedLead, providerId: null, blockedProviderId: "P1", status: "blocked" }),
  tc("8B lead: le client change le prix", "DENY", "update", "marketplace_leads/L1", au(U), { ...storedLead, leadPrice: 1 }, storedLead),
  tc("8B lead: le prestataire passe en « contacted »", "ALLOW", "update", "marketplace_leads/L1", au("P1"), { ...storedLead, status: "contacted", contactedAt: NOW, completedAt: null }, storedLead),
  tc("8B lead: le prestataire annule", "ALLOW", "update", "marketplace_leads/L1", au("P1"), { ...storedLead, status: "cancelled", contactedAt: null, completedAt: null }, storedLead),
  tc("8B lead: le prestataire met « blocked »", "DENY", "update", "marketplace_leads/L1", au("P1"), { ...storedLead, status: "blocked" }, storedLead),
  tc("8B lead: le prestataire change le montant", "DENY", "update", "marketplace_leads/L1", au("P1"), { ...storedLead, amountCharged: 0 }, storedLead),
  tc("8B lead: un tiers modifie", "DENY", "update", "marketplace_leads/L1", au("user_test_3"), { ...storedLead, status: "completed" }, storedLead),
  tc("Lead bloqué: invisible pour le prestataire", "DENY", "get", "marketplace_leads/L1", au("P1"), null, { ...storedLead, providerId: null, blockedProviderId: "P1", status: "blocked" }),
  tc("Lead bloqué: visible pour le client", "ALLOW", "get", "marketplace_leads/L1", au(U), null, { ...storedLead, providerId: null, blockedProviderId: "P1", status: "blocked" }),
  tc("Profil: enregistrer la langue (locale)", "ALLOW", "update", "profiles/" + U, au(U), { ...existing, locale: "he" }, existing),
);

// ===== Cas ajoutés le 02.12.2026 : suppression de compte =====
cases.push(
  tc("Suppression: l'intéressé lit son journal", "ALLOW", "get", "account_deletions/" + U, au(U), null, { status: "in_progress" }),
  tc("Suppression: un autre lit le journal", "DENY", "get", "account_deletions/" + U, au(OTHER), null, { status: "in_progress" }),
  tc("Suppression: l'app écrit dans le journal", "DENY", "create", "account_deletions/" + U, au(U), { status: "done" }),
  tc("Suppression: l'admin lit l'archive de facturation", "ALLOW", "get", "deleted_accounts_archive/" + U, au(ADMIN), null, { companyName: "X" }),
  tc("Suppression: l'intéressé lit l'archive", "DENY", "get", "deleted_accounts_archive/" + U, au(U), null, { companyName: "X" }),
  tc("Suppression: l'app écrit dans l'archive", "DENY", "create", "deleted_accounts_archive/" + U, au(U), { companyName: "X" }),
);

// ===== Cas ajoutés le 04.12.2026 : refonte des prestataires (étape 2) =====
// Compte pro tel que l'ancienne inscription (InscriptionPro) le crée
const legacyPro = { userId: U, activityType: "service_provider", serviceCategory: "toiletteur", subscriptionPlan: "pro",
  companyName: "X", status: "awaiting_token", tranzilaToken: null, approvedAt: null, rejectedAt: null, rejectionReason: null };
const approvedPro = { ...legacyPro, status: "approved", subscriptionPlan: "decouverte", tranzilaToken: "tok", cardOnFile: true, cardLastFourDigits: "1234" };
const proGet = (data) => [existsMock("professional_accounts/" + U, true), getMock("professional_accounts/" + U, data)];
const newService = { providerId: U, category: "toiletteur", businessName: "X", description: "d", abonnement: "pro_plus", ranking: 100,
  rating: 0, reviewsCount: 0, status: "active", leadPrices: { pro: 35, pro_plus: 26 } };
const svc = { ...newService, providerId: "P1", abonnement: "decouverte", ranking: 10 };
cases.push(
  // Compte pro
  tc("Pro: création par l'ancienne inscription", "ALLOW", "create", "professional_accounts/" + U, au(U), legacyPro),
  tc("Pro: création avec autoApproved", "DENY", "create", "professional_accounts/" + U, au(U), { ...legacyPro, autoApproved: true }),
  tc("Pro: création avec cardOnFile", "DENY", "create", "professional_accounts/" + U, au(U), { ...legacyPro, cardOnFile: true }),
  tc("Pro: ancien PaymentScreen (fusion, statut pending inchangé)", "ALLOW", "update", "professional_accounts/" + U, au(U),
    { ...legacyPro, status: "pending", tranzilaToken: "tok", cardOnFile: true, cardLastFourDigits: "1234", subscriptionPlan: "pro+" },
    { ...legacyPro, status: "pending", tranzilaToken: "tok", cardOnFile: true, cardLastFourDigits: "1234", subscriptionPlan: "decouverte" }),
  tc("Pro: catégorie changée avant approbation", "ALLOW", "update", "professional_accounts/" + U, au(U), { ...legacyPro, serviceCategory: "pension" }, legacyPro),
  tc("Pro approuvé: se déclare vétérinaire", "DENY", "update", "professional_accounts/" + U, au(U), { ...approvedPro, serviceCategory: "veterinaire" }, approvedPro),
  tc("Pro approuvé: change d'activité", "DENY", "update", "professional_accounts/" + U, au(U), { ...approvedPro, activityType: "seller" }, approvedPro),
  tc("Pro approuvé: offre vide -> pro_plus", "DENY", "update", "professional_accounts/" + U, au(U), { ...approvedPro, subscriptionPlan: "pro_plus" }, { ...approvedPro, subscriptionPlan: null }),
  tc("Pro: se donne une période payée (planPaidUntil)", "DENY", "update", "professional_accounts/" + U, au(U), { ...approvedPro, planPaidUntil: "2030-01-01T00:00:00Z" }, approvedPro),
  tc("Pro: change l'offre demandée (requestedPlan)", "DENY", "update", "professional_accounts/" + U, au(U), { ...approvedPro, requestedPlan: "pro_plus" }, { ...approvedPro, requestedPlan: "pro" }),
  tc("Pro approuvé: change son téléphone", "ALLOW", "update", "professional_accounts/" + U, au(U), { ...approvedPro, phone: "+972500000001" }, approvedPro),
  // Création de service
  tc("Service: catégorie du compte, carte enregistrée", "ALLOW", "create", "marketplace_services/s9", au(U), newService, null, { mocks: proGet(approvedPro) }),
  tc("Service: autre catégorie que le compte", "DENY", "create", "marketplace_services/s9", au(U), { ...newService, category: "veterinaire" }, null, { mocks: proGet(approvedPro) }),
  tc("Service: compte approuvé sans carte", "DENY", "create", "marketplace_services/s9", au(U), newService, null, { mocks: proGet({ ...approvedPro, tranzilaToken: null, cardOnFile: false }) }),
  tc("Service: compte en attente (vétérinaire)", "DENY", "create", "marketplace_services/s9", au(U), { ...newService, category: "veterinaire" }, null, { mocks: proGet({ ...approvedPro, status: "pending", serviceCategory: "veterinaire" }) }),
  tc("Service: vendeur (pas de catégorie de service)", "DENY", "create", "marketplace_services/s9", au(U), newService, null, { mocks: proGet({ ...approvedPro, activityType: "seller", serviceCategory: null }) }),
  // Modification de service
  tc("Service: le prestataire change sa description", "ALLOW", "update", "marketplace_services/S1", au("P1"), { ...svc, description: "Nouvelle" }, svc),
  tc("Service: le prestataire change la catégorie", "DENY", "update", "marketplace_services/S1", au("P1"), { ...svc, category: "veterinaire" }, svc),
  tc("Service: le prestataire se met en pro_plus", "DENY", "update", "marketplace_services/S1", au("P1"), { ...svc, abonnement: "pro_plus" }, svc),
  tc("Service: le prestataire change son classement", "DENY", "update", "marketplace_services/S1", au("P1"), { ...svc, ranking: 100 }, svc),
  tc("Service: le prestataire change les prix des leads", "DENY", "update", "marketplace_services/S1", au("P1"), { ...svc, leadPrices: { pro: 1, pro_plus: 1 } }, svc),
  tc("Service: le prestataire le désactive", "ALLOW", "update", "marketplace_services/S1", au("P1"), { ...svc, status: "inactive" }, svc),
  tc("Service: le prestataire sort d'une suspension", "DENY", "update", "marketplace_services/S1", au("P1"),
    { ...svc, status: "active", suspendedReason: "category_mismatch" }, { ...svc, status: "suspended", suspendedReason: "category_mismatch" }),
);

// ===== Cas ajoutés le 19.12.2026 : tableau de bord admin (justificatifs, validation des comptes) =====
cases.push(
  tc("Justificatifs: l'admin lit professional_documents", "ALLOW", "get", "professional_documents/" + U, au(ADMIN), null, { legalDocumentUrl: "https://x" }),
  tc("Justificatifs: le pro lui-même ne lit pas professional_documents", "DENY", "get", "professional_documents/" + U, au(U), null, { legalDocumentUrl: "https://x" }),
  tc("Justificatifs: un autre utilisateur ne lit pas professional_documents", "DENY", "get", "professional_documents/" + U, au(OTHER), null, { legalDocumentUrl: "https://x" }),
  tc("Justificatifs: l'app n'écrit pas dans professional_documents", "DENY", "create", "professional_documents/" + U, au(U), { legalDocumentUrl: "https://x" }),
  tc("Comptes PRO: l'admin approuve (écriture directe, console)", "ALLOW", "update", "professional_accounts/" + U, au(ADMIN),
    { ...legacyPro, status: "approved", approvedAt: NOW }, { ...legacyPro, status: "pending" }),
  tc("Comptes PRO: le pro s'approuve lui-même", "DENY", "update", "professional_accounts/" + U, au(U),
    { ...legacyPro, status: "approved" }, { ...legacyPro, status: "pending" }),
);

// ===== Cas ajoutés le 20.12.2026 : vendeur enregistré directement en « pending » =====
const sellerPro = { ...legacyPro, activityType: "seller", serviceCategory: null, subscriptionPlan: null, status: "pending" };
cases.push(
  tc("Vendeur: création en pending", "ALLOW", "create", "professional_accounts/" + U, au(U), sellerPro),
  tc("Vendeur: création directement en approved", "DENY", "create", "professional_accounts/" + U, au(U), { ...sellerPro, status: "approved" }),
  tc("Vendeur: passe lui-même de pending à approved", "DENY", "update", "professional_accounts/" + U, au(U), { ...sellerPro, status: "approved" }, sellerPro),
);

// ===== Cas ajoutés le 22.12.2026 : coffre des coordonnées des leads (lead_contacts) =====
const vault = { leadId: "L1", customerId: U, providerId: "P1", customerName: "X", customerPhone: "+972500000000", customerEmail: "x@x.com" };
cases.push(
  tc("Coffre: le client lit ses coordonnées", "ALLOW", "get", "lead_contacts/L1", au(U), null, vault),
  tc("Coffre: l'admin lit les coordonnées", "ALLOW", "get", "lead_contacts/L1", au(ADMIN), null, vault),
  tc("Coffre: le prestataire ne lit pas les coordonnées", "DENY", "get", "lead_contacts/L1", au("P1"), null, vault),
  tc("Coffre: un autre utilisateur ne lit pas les coordonnées", "DENY", "get", "lead_contacts/L1", au(OTHER), null, vault),
  tc("Coffre: l'app n'écrit pas dans le coffre", "DENY", "create", "lead_contacts/L9", au(U), { ...vault, leadId: "L9" }),
  tc("Coffre: le client ne modifie pas le coffre", "DENY", "update", "lead_contacts/L1", au(U), { ...vault, customerPhone: "+972500000001" }, vault),
  tc("8A lead: ancienne app crée un lead « débloqué » (contactsLocked)", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, contactsLocked: false }, null, { mocks: svcMock(), time: NOW }),
  tc("8A lead: ancienne app crée un lead « déjà repris » (retriedAt)", "DENY", "create", "marketplace_leads/L9", au(U), { ...newLead, retriedAt: NOW }, null, { mocks: svcMock(), time: NOW }),
  tc("8B lead: le prestataire se recopie les coordonnées", "DENY", "update", "marketplace_leads/L1", au("P1"), { ...storedLead, customerPhone: "+972500000000", contactsLocked: false }, storedLead),
);

// ===== Cas ajoutés le 21.12.2026 : langue enregistrée dans le profil =====
cases.push(
  tc("Profil: le propriétaire enregistre sa langue (locale)", "ALLOW", "update", "profiles/" + U, au(U), { ...base, locale: "he" }, base),
  tc("Profil: le propriétaire change sa langue", "ALLOW", "update", "profiles/" + U, au(U), { ...base, locale: "ru" }, { ...base, locale: "he" }),
  tc("Profil: un autre utilisateur change la langue", "DENY", "update", "profiles/" + U, au(OTHER), { ...base, locale: "ru" }, { ...base, locale: "he" }),
);

// ===== Cas ajoutés le 27.12.2026 : avis modifiable 7 jours, puis définitif =====
const storedReview = { ...review, createdAt: "2026-12-10T12:00:00Z", updatedAt: "2026-12-10T12:00:00Z" };
cases.push(
  tc("Avis 7 j: modification 2 jours après", "ALLOW", "update", "marketplace_reviews/r1", au(U), { ...storedReview, rating: 2, updatedAt: "2026-12-12T12:00:00Z" }, storedReview, { time: "2026-12-12T12:00:00Z" }),
  tc("Avis 7 j: modification 8 jours après", "DENY", "update", "marketplace_reviews/r1", au(U), { ...storedReview, rating: 2, updatedAt: "2026-12-18T12:00:00Z" }, storedReview, { time: "2026-12-18T12:00:00Z" }),
  tc("Avis 7 j: repousser la date de l'avis", "DENY", "update", "marketplace_reviews/r1", au(U), { ...storedReview, rating: 2, createdAt: "2026-12-18T12:00:00Z" }, storedReview, { time: "2026-12-18T12:00:00Z" }),
);
(async () => {
  const cfg = require(require("os").homedir() + "/.config/configstore/firebase-tools.json");
  auth.setRefreshToken(cfg.tokens.refresh_token);
  const c = new Client({ urlPrefix: "https://firebaserules.googleapis.com", apiVersion: "v1" });
  const testCases = cases.map((t) => ({
    expectation: t.expectation,
    request: {
      ...(t.authObj ? { auth: t.authObj } : {}),
      path: P(t.path),
      method: t.method,
      ...(t.time ? { time: t.time } : {}),
      ...(t.newData ? { resource: { data: t.newData } } : {}),
    },
    ...(t.oldData ? { resource: { data: t.oldData } } : {}),
    ...(t.mocks ? { functionMocks: t.mocks } : {}),
  }));
  const r = await c.post(`/projects/${PROJECT_ID}:test`, { source: { files: [{ name: "firestore.rules", content: source }] }, testSuite: { testCases } });
  const results = r.body.testResults || [];
  let ok = 0;
  results.forEach((res, i) => { const pass = res.state === "SUCCESS"; if (pass) ok++; console.log(`${pass ? "✅" : "❌"} [${cases[i].expectation}] ${cases[i].name}${pass ? "" : "  -> " + JSON.stringify(res.debugMessages || res.errorPosition || res.state)}`); });
  console.log(`\n${ok}/${results.length} cas conformes`);
})().catch(e => console.error("ERR", e.message, JSON.stringify(e.context?.body || "").slice(0, 800)));
