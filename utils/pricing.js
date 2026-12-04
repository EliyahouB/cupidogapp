// Prix affichés dans l'app (offres prestataires et prix des leads).
// Seule source des prix pour l'affichage : les montants réellement débités sont fixés par le
// serveur (functions/index.js : LEAD_PRICES, DECOUVERTE_LEAD_PRICE). Garder les deux identiques.

export const CURRENCY = "₪";

// Offres des prestataires
export const PRO_PLANS = {
  decouverte: { id: "decouverte", monthly: 0, strikePrice: null },
  pro: { id: "pro", monthly: 159, strikePrice: 249 },
  pro_plus: { id: "pro_plus", monthly: 299, strikePrice: 399 },
};
export const PRO_PLAN_ORDER = ["decouverte", "pro", "pro_plus"];

// Prix d'un lead en Découverte, toutes catégories
export const DECOUVERTE_LEAD_PRICE = 65;

// Prix d'un lead par catégorie (Pro / Pro+)
export const LEAD_PRICES = {
  veterinaire: { pro: 45, pro_plus: 34 },
  toiletteur: { pro: 35, pro_plus: 26 },
  educateur: { pro: 35, pro_plus: 26 },
  pension: { pro: 30, pro_plus: 22 },
  dogwalker: { pro: 25, pro_plus: 19 },
  assurance: { pro: 50, pro_plus: 38 },
  transport: { pro: 25, pro_plus: 19 },
  photographe: { pro: 35, pro_plus: 26 },
};

// Catégories de services (justificatif obligatoire seulement pour les vétérinaires)
export const SERVICE_CATEGORIES = [
  { id: "veterinaire", labelKey: "veterinarian", needsDocument: true },
  { id: "toiletteur", labelKey: "groomer", needsDocument: false },
  { id: "dogwalker", labelKey: "dog_walker_boarding", needsDocument: false },
  { id: "educateur", labelKey: "trainer_educator", needsDocument: false },
  { id: "assurance", labelKey: "dog_insurance", needsDocument: false },
  { id: "pension", labelKey: "dog_boarding", needsDocument: false },
  { id: "transport", labelKey: "dog_transport", needsDocument: false },
  { id: "photographe", labelKey: "photographer", needsDocument: false },
];

// "pro", "pro+" / "pro_plus" ; toute autre valeur = Découverte
export function normalizePlan(plan) {
  const p = String(plan || "").toLowerCase().trim();
  if (p === "pro") return "pro";
  if (p === "pro+" || p === "pro_plus") return "pro_plus";
  return "decouverte";
}

// Prix d'un lead pour une catégorie et une offre
export function getLeadPrice(category, plan) {
  const p = normalizePlan(plan);
  if (p === "decouverte") return DECOUVERTE_LEAD_PRICE;
  const grid = LEAD_PRICES[category];
  return grid ? grid[p] : DECOUVERTE_LEAD_PRICE;
}

export function formatPrice(amount) {
  return `${amount}${CURRENCY}`;
}
