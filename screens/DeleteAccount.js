// Suppression du compte (28.12.2026).
// Remplace la suppression faite par l'app dans Settings.js (ancien code gardé en commentaire là-bas).
// Le serveur (deleteMyAccount) supprime tout, archive l'identité de facturation 7 ans et envoie
// l'e-mail de confirmation. Il exige :
//   - confirm: "DELETE" (mot fixe côté serveur ; l'utilisateur tape le mot traduit dans l'app) ;
//   - une connexion de moins de 5 minutes (sinon "requires_recent_login").
// Parcours : avertissement → mot de confirmation → reconnexion si nécessaire → suppression →
// déconnexion → écrans d'accueil (App.js bascule tout seul quand l'utilisateur est déconnecté).
import React, { useState } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Linking,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useNavigation } from "@react-navigation/native";
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  reauthenticateWithCredential,
  signOut,
} from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import { GoogleSignin, isSuccessResponse } from "@react-native-google-signin/google-signin";
import ScreenLayout from "../components/ScreenLayout";
import { isRtlLocale } from "../components/BackButton";
import { auth, functions } from "../config/firebase";
import { removeUserId } from "../utils/authStorage";
import { sendPhoneOtp, verifyPhoneOtp } from "../utils/phoneOtp";
import { setAccountDeletionInProgress } from "../utils/accountDeletionState";
import i18n from "../utils/i18n";

export const DELETE_ACCOUNT_URL = "https://cupidog.app/delete-account.html";
const SERVER_CONFIRM_WORD = "DELETE";
// Le serveur accepte une connexion de moins de 5 minutes : marge d'une minute côté app
const RECENT_LOGIN_APP_MS = 4 * 60 * 1000;
// Le serveur peut travailler jusqu'à 5 minutes (au lieu des 70 secondes par défaut de l'app)
const DELETE_CALL_TIMEOUT_MS = 300 * 1000;

const normalizeWord = (value) => String(value || "").replace(/\s+/g, "").toUpperCase();

// Numéro masqué : seuls les 3 derniers chiffres sont affichés
const maskPhone = (phone) => {
  const digits = String(phone || "");
  return digits.length > 3 ? "•••• " + digits.slice(-3) : digits;
};

// Méthodes de reconnexion possibles pour ce compte
const getReauthMethods = (user) => {
  if (!user) return [];
  const providers = (user.providerData || []).map((p) => p.providerId);
  const methods = [];
  if (providers.includes("password") && user.email) methods.push("email");
  if (providers.includes("google.com")) methods.push("google");
  if (user.phoneNumber) methods.push("phone");
  return methods;
};

const isRecentLogin = async (user) => {
  try {
    const result = await user.getIdTokenResult();
    const authTime = Date.parse(result.authTime);
    return Number.isFinite(authTime) && Date.now() - authTime < RECENT_LOGIN_APP_MS;
  } catch {
    return false;
  }
};

// Code d'erreur renvoyé par le serveur (HttpsError : le code est dans le message)
const serverReason = (error) => String((error && error.message) || "").trim();

export default function DeleteAccount() {
  const navigation = useNavigation();
  const rtl = isRtlLocale();
  const textDir = rtl ? styles.rtlText : null;

  const [confirmText, setConfirmText] = useState("");
  const [step, setStep] = useState("confirm"); // "confirm" | "reauth"
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [phoneCode, setPhoneCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);

  const user = auth.currentUser;
  const methods = getReauthMethods(user);
  const confirmWord = i18n.t("da_confirm_word");
  const confirmOk = normalizeWord(confirmText) === normalizeWord(confirmWord);

  // Après la suppression (ou un arrêt côté serveur, compte déjà désactivé) : déconnexion complète
  const signOutEverywhere = async () => {
    try { await removeUserId(); } catch {}
    try { await GoogleSignin.signOut(); } catch {}
    try { await signOut(auth); } catch {}
    setAccountDeletionInProgress(false);
  };

  const runDeletion = async () => {
    const current = auth.currentUser;
    if (!current) return;
    setDeleting(true);
    setAccountDeletionInProgress(true);
    try {
      await current.getIdToken(true);
      const deleteMyAccount = httpsCallable(functions, "deleteMyAccount", { timeout: DELETE_CALL_TIMEOUT_MS });
      await deleteMyAccount({ confirm: SERVER_CONFIRM_WORD });
      await signOutEverywhere();
      Alert.alert(i18n.t("da_success_title"), i18n.t("da_success"));
    } catch (error) {
      const reason = serverReason(error);
      console.log("Suppression du compte :", error && error.code, reason);
      if (reason === "deletion_failed") {
        // Le serveur a déjà désactivé le compte ; l'équipe est prévenue et terminera.
        await signOutEverywhere();
        Alert.alert(i18n.t("error"), i18n.t("da_failed"));
        return;
      }
      setAccountDeletionInProgress(false);
      setDeleting(false);
      if (reason === "requires_recent_login") {
        setStep("reauth");
        Alert.alert(i18n.t("da_reauth_title"), i18n.t("da_reauth_desc"));
      } else if (reason === "open_orders") {
        Alert.alert(i18n.t("da_open_orders_title"), i18n.t("da_open_orders"));
      } else if (error && (error.code === "functions/unavailable" || error.code === "functions/deadline-exceeded")) {
        Alert.alert(i18n.t("error"), i18n.t("check_connection"));
      } else {
        Alert.alert(i18n.t("error"), i18n.t("error_deleting"));
      }
    }
  };

  const handleDeletePress = async () => {
    if (!confirmOk || !user) return;
    setBusy(true);
    const recent = await isRecentLogin(user);
    setBusy(false);
    if (recent) {
      await runDeletion();
    } else {
      setStep("reauth");
    }
  };

  // ===== Reconnexion =====
  const reauthErrorMessage = (error) => {
    const code = error && error.code;
    if (["auth/wrong-password", "auth/invalid-credential", "auth/invalid-login-credentials"].includes(code)) {
      return i18n.t("da_wrong_password");
    }
    if (code === "auth/user-mismatch") return i18n.t("da_google_mismatch");
    if (code === "auth/too-many-requests" || code === "functions/resource-exhausted") return i18n.t("too_many_requests");
    if (code === "auth/network-request-failed" || code === "functions/unavailable") return i18n.t("check_connection");
    if (code === "functions/invalid-argument" || code === "functions/permission-denied" || code === "functions/not-found") {
      return i18n.t("invalid_code");
    }
    return i18n.t("error_occurred");
  };

  const reauthWithPassword = async () => {
    if (!password) return;
    setBusy(true);
    try {
      await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, password));
      setPassword("");
      setBusy(false);
      await runDeletion();
    } catch (error) {
      setBusy(false);
      Alert.alert(i18n.t("error"), reauthErrorMessage(error));
    }
  };

  const reauthWithGoogle = async () => {
    setBusy(true);
    try {
      await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      const response = await GoogleSignin.signIn();
      if (!isSuccessResponse(response)) {
        setBusy(false);
        return;
      }
      const { idToken } = response.data || {};
      if (!idToken) throw new Error("no_id_token");
      await reauthenticateWithCredential(auth.currentUser, GoogleAuthProvider.credential(idToken));
      setBusy(false);
      await runDeletion();
    } catch (error) {
      setBusy(false);
      Alert.alert(i18n.t("error"), reauthErrorMessage(error));
    }
  };

  const sendWhatsAppCode = async () => {
    const phone = auth.currentUser && auth.currentUser.phoneNumber;
    if (!phone) return;
    setBusy(true);
    try {
      await sendPhoneOtp({ phoneNumber: phone, purpose: "signin" });
      setCodeSent(true);
      Alert.alert(i18n.t("code_sent"), i18n.t("da_phone_sent", { phone: maskPhone(phone) }));
    } catch (error) {
      Alert.alert(i18n.t("error"), error && error.code === "functions/resource-exhausted"
        ? i18n.t("too_many_requests")
        : i18n.t("error_sending_sms"));
    } finally {
      setBusy(false);
    }
  };

  const reauthWithPhoneCode = async () => {
    const before = auth.currentUser;
    const phone = before && before.phoneNumber;
    if (!phone || phoneCode.trim().length !== 6) {
      Alert.alert(i18n.t("error"), i18n.t("enter_6_digit_code"));
      return;
    }
    setBusy(true);
    try {
      // Nouvelle connexion avec le même compte : la date de connexion est remise à maintenant
      const credential = await verifyPhoneOtp(phone, phoneCode.trim());
      if (!credential || !credential.user || credential.user.uid !== before.uid) {
        throw Object.assign(new Error("user_mismatch"), { code: "auth/user-mismatch" });
      }
      setPhoneCode("");
      setBusy(false);
      await runDeletion();
    } catch (error) {
      setBusy(false);
      Alert.alert(i18n.t("error"), reauthErrorMessage(error));
    }
  };

  // ===== Affichage =====
  if (deleting) {
    return (
      <ScreenLayout title={i18n.t("deleting")} navigation={navigation}>
        <View style={styles.deletingContainer}>
          <ActivityIndicator size="large" color="#DC2626" />
          <Text style={styles.deletingText}>{i18n.t("deleting_in_progress")}</Text>
          <Text style={styles.deletingSubtext}>{i18n.t("dont_close_app")}</Text>
        </View>
      </ScreenLayout>
    );
  }

  return (
    <ScreenLayout title={i18n.t("da_title")} navigation={navigation} showBack>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">

        <View style={styles.warningBox}>
          <MaterialCommunityIcons name="alert" size={24} color="#B91C1C" />
          <Text style={[styles.warningText, textDir]}>{i18n.t("da_intro")}</Text>
        </View>

        <View style={styles.card}>
          <Text style={[styles.cardTitle, textDir]}>{i18n.t("da_deleted_title")}</Text>
          <Text style={[styles.cardText, textDir]}>{i18n.t("da_deleted_items")}</Text>
        </View>

        <View style={styles.card}>
          <Text style={[styles.cardTitle, textDir]}>{i18n.t("da_kept_title")}</Text>
          <Text style={[styles.cardText, textDir]}>{i18n.t("da_kept_items")}</Text>
        </View>

        <TouchableOpacity onPress={() => Linking.openURL(DELETE_ACCOUNT_URL)} style={styles.linkRow}>
          <MaterialCommunityIcons name="open-in-new" size={16} color="#1976D2" />
          <Text style={styles.linkText}>{i18n.t("da_web_link")}</Text>
        </TouchableOpacity>

        {step === "confirm" && (
          <View style={styles.card}>
            <Text style={[styles.label, textDir]}>{i18n.t("da_confirm_label", { word: confirmWord })}</Text>
            <TextInput
              style={[styles.input, textDir]}
              value={confirmText}
              onChangeText={setConfirmText}
              placeholder={confirmWord}
              placeholderTextColor="#9CA3AF"
              autoCapitalize="characters"
              autoCorrect={false}
            />
            <TouchableOpacity
              style={[styles.deleteButton, (!confirmOk || busy) && styles.buttonDisabled]}
              onPress={handleDeletePress}
              disabled={!confirmOk || busy}
              activeOpacity={0.8}
            >
              {busy ? (
                <ActivityIndicator size="small" color="#FFF" />
              ) : (
                <Text style={styles.deleteButtonText}>{i18n.t("da_delete_button")}</Text>
              )}
            </TouchableOpacity>
          </View>
        )}

        {step === "reauth" && (
          <View style={styles.card}>
            <Text style={[styles.cardTitle, textDir]}>{i18n.t("da_reauth_title")}</Text>
            <Text style={[styles.cardText, textDir]}>{i18n.t("da_reauth_desc")}</Text>

            {methods.length === 0 && (
              <Text style={[styles.cardText, styles.spaced, textDir]}>{i18n.t("da_reauth_none")}</Text>
            )}

            {methods.includes("email") && (
              <View style={styles.methodBlock}>
                <Text style={[styles.label, textDir]}>{i18n.t("da_password_label")}</Text>
                <TextInput
                  style={[styles.input, textDir]}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <TouchableOpacity
                  style={[styles.deleteButton, (!password || busy) && styles.buttonDisabled]}
                  onPress={reauthWithPassword}
                  disabled={!password || busy}
                >
                  <Text style={styles.deleteButtonText}>{i18n.t("da_password_button")}</Text>
                </TouchableOpacity>
              </View>
            )}

            {methods.includes("google") && (
              <View style={styles.methodBlock}>
                <TouchableOpacity
                  style={[styles.secondaryButton, busy && styles.buttonDisabled]}
                  onPress={reauthWithGoogle}
                  disabled={busy}
                >
                  <MaterialCommunityIcons name="google" size={18} color="#1F2937" />
                  <Text style={styles.secondaryButtonText}>{i18n.t("da_google_button")}</Text>
                </TouchableOpacity>
              </View>
            )}

            {methods.includes("phone") && (
              <View style={styles.methodBlock}>
                <TouchableOpacity
                  style={[styles.secondaryButton, busy && styles.buttonDisabled]}
                  onPress={sendWhatsAppCode}
                  disabled={busy}
                >
                  <MaterialCommunityIcons name="whatsapp" size={18} color="#25D366" />
                  <Text style={styles.secondaryButtonText}>{i18n.t("da_phone_send")}</Text>
                </TouchableOpacity>
                {codeSent && (
                  <>
                    <Text style={[styles.label, styles.spaced, textDir]}>{i18n.t("da_phone_code_label")}</Text>
                    <TextInput
                      style={styles.input}
                      value={phoneCode}
                      onChangeText={setPhoneCode}
                      keyboardType="number-pad"
                      maxLength={6}
                    />
                    <TouchableOpacity
                      style={[styles.deleteButton, (phoneCode.trim().length !== 6 || busy) && styles.buttonDisabled]}
                      onPress={reauthWithPhoneCode}
                      disabled={phoneCode.trim().length !== 6 || busy}
                    >
                      <Text style={styles.deleteButtonText}>{i18n.t("da_phone_verify")}</Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>
            )}

            {busy && <ActivityIndicator style={styles.spaced} size="small" color="#DC2626" />}
          </View>
        )}

      </ScrollView>
    </ScreenLayout>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
    paddingBottom: 100,
    gap: 14,
  },
  rtlText: {
    textAlign: "right",
    writingDirection: "rtl",
  },
  warningBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    borderRadius: 12,
    padding: 14,
  },
  warningText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: "#B91C1C",
  },
  card: {
    backgroundColor: "#FFF",
    borderRadius: 12,
    padding: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 1,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: "bold",
    color: "#003366",
    marginBottom: 8,
  },
  cardText: {
    fontSize: 13,
    color: "#374151",
    lineHeight: 20,
  },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 4,
  },
  linkText: {
    fontSize: 13,
    color: "#1976D2",
    textDecorationLine: "underline",
  },
  label: {
    fontSize: 13,
    color: "#374151",
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: "#D1D5DB",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: "#111827",
    backgroundColor: "#F9FAFB",
    marginBottom: 12,
  },
  deleteButton: {
    backgroundColor: "#DC2626",
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  deleteButtonText: {
    color: "#FFF",
    fontSize: 15,
    fontWeight: "bold",
    textAlign: "center",
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  methodBlock: {
    marginTop: 14,
  },
  secondaryButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: "#D1D5DB",
    borderRadius: 10,
    paddingVertical: 12,
    backgroundColor: "#FFF",
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#1F2937",
  },
  spaced: {
    marginTop: 12,
  },
  deletingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 40,
  },
  deletingText: {
    marginTop: 16,
    fontSize: 16,
    fontWeight: "600",
    color: "#003366",
    textAlign: "center",
  },
  deletingSubtext: {
    marginTop: 8,
    fontSize: 13,
    color: "#6B7280",
    textAlign: "center",
  },
});
