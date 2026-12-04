// Traduction des codes d'erreur renvoyés par submitProApplication / updateProCard
// (functions/index.js) en clés de traduction.

const PROFILE_FIELDS = new Set([
  "companyName", "phone", "address", "osekNumber", "serviceCategory", "requestedPlan", "documentUrl", "logoUrl",
]);

export function proErrorKey(error) {
  const msg = String((error && error.message) || "");
  if (msg.startsWith("invalid_card:")) {
    const reason = msg.split(":")[1];
    if (reason === "expiry") return "invalid_expiry";
    if (reason === "cvv") return "invalid_cvv";
    return "invalid_card";
  }
  if (msg.startsWith("invalid_profile:")) {
    const field = msg.split(":")[1];
    return PROFILE_FIELDS.has(field) ? `pf_err_${field}` : "pf_err_generic";
  }
  if (msg.startsWith("payment_declined:")) return "pf_err_payment_declined";
  if (msg === "already_registered") return "pf_err_already_registered";
  if (msg === "application_pending") return "pf_err_application_pending";
  if (msg === "payment_not_configured" || (error && error.code === "functions/unavailable")) return "pf_err_payment_unavailable";
  return "pf_err_generic";
}

export const cardErrorKey = proErrorKey;

// Code de refus de la banque ("payment_declined:051" → "051")
export function declineCode(error) {
  const msg = String((error && error.message) || "");
  return msg.includes("payment_declined:") ? msg.split("payment_declined:")[1] : "";
}
