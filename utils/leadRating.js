// Notation d'un prestataire après une demande (lot 2, étape E, 27.12.2026).
// Même calcul que la règle Firestore de marketplace_reviews :
//   request.time > lead.createdAt + 10 jours
// Le champ canRateAfter n'est plus utilisé : il était calculé avec l'horloge du téléphone
// (ancienne version) ou du serveur au moment de l'envoi, pas forcément égal à createdAt + 10 jours.
import i18n from "./i18n";

export const RATING_DELAY_DAYS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

// Timestamp Firestore, objet { seconds } (après passage dans la navigation) ou date classique
export const toJsDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000);
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
};

// Demande non transmise au prestataire (bloquée par le serveur) : jamais notable
export const isLeadBlocked = (lead) =>
  !!lead && (lead.status === "blocked" || lead.paymentStatus === "blocked");

// Date à partir de laquelle la règle autorise l'avis (null si createdAt manque)
export const getRatingAllowedDate = (lead) => {
  const created = toJsDate(lead && lead.createdAt);
  if (!created) return null;
  return new Date(created.getTime() + RATING_DELAY_DAYS * DAY_MS);
};

export const canRateLead = (lead, now = new Date()) => {
  if (isLeadBlocked(lead)) return false;
  const allowed = getRatingAllowedDate(lead);
  if (!allowed) return false;
  return now.getTime() > allowed.getTime();
};

// Nombre de jours restants, arrondi au jour supérieur (1 tant qu'il reste quelques heures)
export const daysUntilRating = (lead, now = new Date()) => {
  const allowed = getRatingAllowedDate(lead);
  if (!allowed) return 0;
  const diff = allowed.getTime() - now.getTime();
  if (diff <= 0) return 0;
  return Math.ceil(diff / DAY_MS);
};

// ===== 27.12.2026 : avis modifiable pendant 7 jours après sa création, puis définitif =====
// Même calcul que la règle Firestore : request.time < review.createdAt + 7 jours
export const REVIEW_EDIT_DAYS = 7;

export const getReviewEditDeadline = (review) => {
  const created = toJsDate(review && review.createdAt);
  if (!created) return null;
  return new Date(created.getTime() + REVIEW_EDIT_DAYS * DAY_MS);
};

// Sans date de création lisible, l'avis est considéré comme définitif (la règle refuserait)
export const canEditReview = (review, now = new Date()) => {
  const deadline = getReviewEditDeadline(review);
  if (!deadline) return false;
  return now.getTime() < deadline.getTime();
};

// Forme du pluriel selon la langue (le russe a 3 formes, l'hébreu une forme « deux »)
export const pluralForm = (count, locale = i18n.locale) => {
  const n = Math.abs(Math.trunc(count));
  if (locale === "ru") {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return "one";
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "few";
    return "many";
  }
  if (locale === "he") {
    if (n === 1) return "one";
    if (n === 2) return "two";
    return "other";
  }
  if (locale === "fr") return n < 2 ? "one" : "other";
  return n === 1 ? "one" : "other";
};

// « Notation possible dans 3 jours » dans la langue courante
export const ratingCountdownText = (days) =>
  i18n.t("rate_possible_in_" + pluralForm(days), { count: days });
