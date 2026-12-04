import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, KeyboardAvoidingView, Platform, ActivityIndicator } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { httpsCallable } from "firebase/functions";
import { doc, getDoc } from "firebase/firestore";
import { auth, db, functions } from "../../../config/firebase";
import ScreenLayout from "../../../components/ScreenLayout";
import ProCardForm, { EMPTY_CARD, validateCardFields } from "../../../components/ProCardForm";
import { cardErrorKey, declineCode } from "./proErrors";
import i18n from "../../../utils/i18n";

// Ajouter ou remplacer la carte d'un pro (obligatoire avant tout nouveau service).
// Appelle la fonction serveur updateProCard : le token de la carte n'est jamais renvoyé à l'app.
export default function AddProCard({ navigation }) {
  const [card, setCard] = useState(EMPTY_CARD);
  const [errorKey, setErrorKey] = useState(null);
  const [saving, setSaving] = useState(false);
  const [currentLast4, setCurrentLast4] = useState(null);

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    getDoc(doc(db, "professional_accounts", user.uid))
      .then((snap) => {
        if (snap.exists() && snap.data().cardOnFile) setCurrentLast4(snap.data().cardLastFourDigits || null);
      })
      .catch(() => {});
  }, []);

  const handleSave = async () => {
    const localError = validateCardFields(card);
    setErrorKey(localError);
    if (localError) return;

    setSaving(true);
    try {
      const updateProCard = httpsCallable(functions, "updateProCard");
      const result = await updateProCard({
        card: {
          cardNumber: card.cardNumber.replace(/\s/g, ""),
          expiryDate: card.expiryDate,
          cvv: card.cvv,
          cardHolder: card.cardHolder.trim(),
        },
      });
      Alert.alert(
        i18n.t("success"),
        i18n.t("apc_saved", { last4: result?.data?.cardLastFourDigits || "" }),
        [{ text: i18n.t("ok"), onPress: () => navigation.goBack() }]
      );
    } catch (error) {
      const key = cardErrorKey(error);
      if (key.startsWith("invalid_")) setErrorKey(key);
      Alert.alert(i18n.t("error"), i18n.t(key, { code: declineCode(error) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScreenLayout title={i18n.t("apc_title")} navigation={navigation} showBack>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View style={styles.infoBox}>
            <MaterialCommunityIcons name="shield-lock" size={22} color="#1976D2" />
            <Text style={styles.infoText}>{i18n.t("apc_desc")}</Text>
          </View>

          {currentLast4 ? (
            <Text style={styles.current}>{i18n.t("apc_current", { last4: currentLast4 })}</Text>
          ) : null}

          <ProCardForm value={card} onChange={(v) => { setCard(v); setErrorKey(null); }} errorKey={errorKey} />

          <TouchableOpacity style={styles.buttonContainer} onPress={handleSave} disabled={saving} activeOpacity={0.8}>
            <LinearGradient colors={["#1976D2", "#42A5F5"]} style={styles.button} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}>
              {saving ? <ActivityIndicator color="#FFF" /> : (
                <>
                  <MaterialCommunityIcons name="credit-card-check" size={20} color="#FFF" />
                  <Text style={styles.buttonText}>{i18n.t("apc_save")}</Text>
                </>
              )}
            </LinearGradient>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenLayout>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingBottom: 60 },
  infoBox: { flexDirection: "row", backgroundColor: "#E3F2FD", padding: 12, borderRadius: 10, gap: 8, marginBottom: 8 },
  infoText: { flex: 1, fontSize: 13, color: "#1976D2", lineHeight: 18 },
  current: { fontSize: 14, color: "#003366", fontWeight: "600", marginTop: 8 },
  buttonContainer: { borderRadius: 12, overflow: "hidden", marginTop: 24 },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 16 },
  buttonText: { fontSize: 16, fontWeight: "bold", color: "#FFF" },
});
