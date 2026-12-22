import React from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
// Ancienne icône de retour (MaterialCommunityIcons) remplacée par BackButton le 22.12.2026
// eslint-disable-next-line no-unused-vars
import { MaterialCommunityIcons } from "@expo/vector-icons";
import BackButton, { isRtlLocale } from "./BackButton";

// Version du 22.12.2026 : bouton de retour commun (BackButton, chevron blanc dans un cercle
// sombre). En hébreu, le retour passe à droite et les boutons de droite (panier, filtre) à gauche.
// Ancienne icône, conservée pour retour arrière :
//   <TouchableOpacity onPress={onBack} style={styles.btn}>
//     <MaterialCommunityIcons name="arrow-left" size={36} color="#FF6A3D" />
//   </TouchableOpacity>
export default function Header({ title, onBack, right }) {
  const rtl = isRtlLocale();
  const backSlot = onBack ? <BackButton onPress={onBack} /> : <View style={styles.spacer} />;
  const rightSlot = right ? right() : null;

  return (
    <View style={styles.container}>
      <View style={rtl ? styles.leftRtl : styles.left}>
        {rtl ? rightSlot : backSlot}
      </View>

      <View style={styles.center}>
        <Text numberOfLines={1} style={styles.title}>{title}</Text>
      </View>

      <View style={rtl ? styles.rightRtl : styles.right}>
        {rtl ? backSlot : rightSlot}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    height: 72,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    backgroundColor: "transparent"
  },
  left: {
    width: 56,
    alignItems: "flex-start",
    justifyContent: "center",
    paddingTop: 28,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 44,
  },
  right: {
    width: 56,
    alignItems: "flex-end",
    justifyContent: "center"
  },
  // Hébreu (22.12.2026) : côtés inversés, chaque bouton garde son placement vertical
  leftRtl: {
    width: 56,
    alignItems: "flex-start",
    justifyContent: "center"
  },
  rightRtl: {
    width: 56,
    alignItems: "flex-end",
    justifyContent: "center",
    paddingTop: 28,
  },
  spacer: {
    width: 28
  },
  title: {
    fontSize: 18,
    fontWeight: "700",
    color: "#fff"
  },
  btn: {
    padding: 8,
  },
});