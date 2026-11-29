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
