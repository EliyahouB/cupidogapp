import AsyncStorage from "@react-native-async-storage/async-storage";

// Écran à ouvrir dès que l'accueil (Home) est affiché.
// Utilisé à la fin de l'onboarding : quand onboardingCompleted passe à true, App.js remplace
// toute la navigation (changement de "key"). Un navigation.reset lancé à ce moment-là
// s'exécute sur l'ancienne navigation et laisse un écran vide. On mémorise donc l'écran
// voulu ici, et Home l'ouvre une fois chargé.
let pendingRoute = null;

export function setPendingRoute(name, params) {
  pendingRoute = name ? { name, params } : null;
}

export function consumePendingRoute() {
  const route = pendingRoute;
  pendingRoute = null;
  return route;
}

// Proposition « Ajouter un chien » en attente (19.12.2026).
// Un pro qui a répondu « Oui » au chien et qui choisit d'abord sa fiche pro : la proposition
// d'ajouter son chien revient au prochain affichage de l'accueil. Mémorisée sur le téléphone
// (pour chaque utilisateur), donc conservée même si l'app est fermée entre-temps.
const dogPromptKey = (uid) => `pendingDogPrompt:${uid}`;

export async function setPendingDogPrompt(uid, pending) {
  if (!uid) return;
  try {
    if (pending) await AsyncStorage.setItem(dogPromptKey(uid), "1");
    else await AsyncStorage.removeItem(dogPromptKey(uid));
  } catch (error) {
    console.log("Erreur proposition chien (écriture) :", error);
  }
}

export async function hasPendingDogPrompt(uid) {
  if (!uid) return false;
  try {
    return (await AsyncStorage.getItem(dogPromptKey(uid))) === "1";
  } catch (error) {
    console.log("Erreur proposition chien (lecture) :", error);
    return false;
  }
}
