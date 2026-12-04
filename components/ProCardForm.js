import React from "react";
import { View, Text, TextInput, StyleSheet } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import i18n from "../utils/i18n";

// Saisie d'une carte bancaire pour un pro (fiche pro et AddProCard).
// Mêmes règles que le serveur (submitProApplication / updateProCard) :
// 8 ou 9 chiffres (Isracard israélienne) ou 13 à 19 chiffres avec contrôle de Luhn,
// date MM/AA non dépassée, CVV de 3 ou 4 chiffres.

export const EMPTY_CARD = { cardNumber: "", expiryDate: "", cvv: "", cardHolder: "" };

export function luhnValid(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

// Renvoie la clé de traduction de l'erreur, ou null si la carte est valide
export function validateCardFields(card) {
  const digits = String(card.cardNumber || "").replace(/\D/g, "");
  const isracard = digits.length === 8 || digits.length === 9;
  if (!isracard && (digits.length < 13 || digits.length > 19 || !luhnValid(digits))) return "invalid_card";

  const m = String(card.expiryDate || "").match(/^(\d{2})\/(\d{2})$/);
  if (!m) return "invalid_expiry";
  const month = Number(m[1]);
  const year = 2000 + Number(m[2]);
  if (month < 1 || month > 12 || new Date(year, month, 1).getTime() <= Date.now()) return "invalid_expiry";

  if (!/^\d{3,4}$/.test(String(card.cvv || ""))) return "invalid_cvv";
  if (String(card.cardHolder || "").trim().length < 3) return "invalid_holder";
  return null;
}

const formatCardNumber = (text) => text.replace(/\D/g, "").substring(0, 19).replace(/(\d{4})(?=\d)/g, "$1 ");

const formatExpiry = (text) => {
  const cleaned = text.replace(/\D/g, "").substring(0, 4);
  return cleaned.length >= 3 ? `${cleaned.substring(0, 2)}/${cleaned.substring(2)}` : cleaned;
};

export default function ProCardForm({ value, onChange, errorKey }) {
  const set = (field, v) => onChange({ ...value, [field]: v });

  return (
    <View>
      <Text style={styles.label}>{i18n.t("card_number")} *</Text>
      <View style={[styles.inputRow, errorKey === "invalid_card" && styles.inputError]}>
        <MaterialCommunityIcons name="credit-card-outline" size={20} color="#6B7280" />
        <TextInput
          style={styles.inputFlex}
          placeholder="•••• •••• •••• ••••"
          placeholderTextColor="#9CA3AF"
          keyboardType="number-pad"
          value={value.cardNumber}
          onChangeText={(t) => set("cardNumber", formatCardNumber(t))}
          maxLength={23}
        />
      </View>

      <View style={styles.row}>
        <View style={styles.half}>
          <Text style={styles.label}>{i18n.t("expiry_date")} *</Text>
          <TextInput
            style={[styles.input, errorKey === "invalid_expiry" && styles.inputError]}
            placeholder="MM/YY"
            placeholderTextColor="#9CA3AF"
            keyboardType="number-pad"
            value={value.expiryDate}
            onChangeText={(t) => set("expiryDate", formatExpiry(t))}
            maxLength={5}
          />
        </View>
        <View style={styles.half}>
          <Text style={styles.label}>{i18n.t("cvv")} *</Text>
          <TextInput
            style={[styles.input, errorKey === "invalid_cvv" && styles.inputError]}
            placeholder="•••"
            placeholderTextColor="#9CA3AF"
            keyboardType="number-pad"
            secureTextEntry
            value={value.cvv}
            onChangeText={(t) => set("cvv", t.replace(/\D/g, "").substring(0, 4))}
            maxLength={4}
          />
        </View>
      </View>

      <Text style={styles.label}>{i18n.t("cardholder_name")} *</Text>
      <TextInput
        style={[styles.input, errorKey === "invalid_holder" && styles.inputError]}
        value={value.cardHolder}
        onChangeText={(t) => set("cardHolder", t)}
        autoCapitalize="characters"
      />

      {errorKey ? <Text style={styles.errorText}>{i18n.t(errorKey)}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 14, fontWeight: "600", color: "#003366", marginBottom: 8, marginTop: 12 },
  input: {
    backgroundColor: "#FFF", borderWidth: 1, borderColor: "#E5E7EB", borderRadius: 10,
    padding: 12, fontSize: 15, color: "#003366",
  },
  inputRow: {
    flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#FFF",
    borderWidth: 1, borderColor: "#E5E7EB", borderRadius: 10, paddingHorizontal: 12,
  },
  inputFlex: { flex: 1, paddingVertical: 12, fontSize: 15, color: "#003366" },
  inputError: { borderColor: "#E53935" },
  row: { flexDirection: "row", gap: 12 },
  half: { flex: 1 },
  errorText: { color: "#E53935", fontSize: 13, marginTop: 8 },
});
