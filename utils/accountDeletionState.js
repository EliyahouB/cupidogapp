// Suppression de compte en cours (28.12.2026).
// Pendant que le serveur (deleteMyAccount) supprime le compte, le profil disparaît avant la fin.
// App.js consulte cet indicateur pour NE PAS basculer vers l'onboarding à ce moment-là
// (l'onboarding pourrait recréer un profil pour un compte en cours de suppression).
let deletionInProgress = false;

export const setAccountDeletionInProgress = (value) => {
  deletionInProgress = !!value;
};

export const isAccountDeletionInProgress = () => deletionInProgress;
