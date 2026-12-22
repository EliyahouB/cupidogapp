// Adresses e-mail : nettoyage et détection des fautes de frappe dans le domaine (21.12.2026).
// Exemple : « …@glail.com » → proposition « …@gmail.com ». La proposition n'est jamais
// appliquée sans l'accord de l'utilisateur.

// Espaces retirés et minuscules (Firebase compare les adresses en minuscules)
export function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

// Domaines courants (Israël, France, Russie, international)
const KNOWN_DOMAINS = [
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.fr", "hotmail.co.il", "outlook.com", "outlook.fr",
  "live.com", "live.fr", "msn.com", "yahoo.com", "yahoo.fr", "icloud.com", "me.com", "mac.com",
  "aol.com", "protonmail.com", "proton.me", "gmx.com", "gmx.fr", "mail.com",
  "walla.co.il", "walla.com", "bezeqint.net", "012.net.il", "netvision.net.il", "zahav.net.il",
  "orange.fr", "free.fr", "sfr.fr", "laposte.net", "wanadoo.fr", "bbox.fr",
  "mail.ru", "yandex.ru", "yandex.com", "ya.ru", "bk.ru", "inbox.ru", "list.ru", "rambler.ru",
];

// Distance d'édition (insertion, suppression, remplacement, inversion de deux lettres voisines)
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

// Renvoie l'adresse corrigée proposée, ou null si le domaine est connu ou trop différent
export function suggestEmailCorrection(value) {
  const email = normalizeEmail(value);
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (KNOWN_DOMAINS.includes(domain)) return null;

  let best = null;
  let bestDistance = Infinity;
  for (const known of KNOWN_DOMAINS) {
    const dist = editDistance(domain, known);
    if (dist < bestDistance) {
      best = known;
      bestDistance = dist;
    }
  }
  // 1 faute pour les domaines courts, 2 au plus pour les plus longs
  const maxDistance = domain.length <= 6 ? 1 : 2;
  if (!best || bestDistance === 0 || bestDistance > maxDistance) return null;
  return `${local}@${best}`;
}
