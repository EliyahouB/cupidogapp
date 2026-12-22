// Langue de l'utilisateur enregistrée dans son profil (profiles/{uid}.locale), 21.12.2026.
// Le serveur s'en sert pour les notifications et les e-mails (sinon : hébreu + anglais).
// N'écrit que si la langue a changé ; une erreur n'empêche jamais l'app de continuer.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { doc, updateDoc } from "firebase/firestore";
import { auth, db } from "../config/firebase";
import i18n from "./i18n";

const SUPPORTED = ["fr", "en", "he", "ru"];

export async function syncProfileLocale(knownProfileLocale) {
  try {
    const user = auth.currentUser;
    if (!user) return;
    const saved = await AsyncStorage.getItem("userLocale");
    const locale = String(saved || i18n.locale || "").slice(0, 2).toLowerCase();
    if (!SUPPORTED.includes(locale)) return;
    if (knownProfileLocale === locale) return;
    // updateDoc : seulement si le profil existe déjà (jamais de création de profil ici)
    await updateDoc(doc(db, "profiles", user.uid), { locale });
  } catch (error) {
    console.log("[i18n] Langue non enregistrée dans le profil :", error.message);
  }
}
