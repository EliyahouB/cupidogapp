// Bouton de retour commun.
// Version du 22.12.2026 (2) : icône « demi-tour » arrow-u-left-top (inversée en hébreu), sans
// cercle, dans le bleu de la barre de navigation du bas (début du dégradé de Toolbar.js :
// colors={["#0D47A1", "#42A5F5"]}), alignée verticalement avec le titre de l'écran.
// L'app ne bascule pas la mise en page en hébreu : la langue est lue dans i18n.
import React from "react";
import { TouchableOpacity, StyleSheet } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import i18n from "../utils/i18n";

// Bleu de la barre de navigation du bas (components/Toolbar.js)
const TOOLBAR_BLUE = "#0D47A1";

export const isRtlLocale = () => String(i18n.locale || "").slice(0, 2) === "he";

export default function BackButton({ onPress, style }) {
  const rtl = isRtlLocale();
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.button, style]}
      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
      accessibilityRole="button"
      accessibilityLabel={i18n.t("back")}
      activeOpacity={0.6}
    >
      <MaterialCommunityIcons
        name={rtl ? "arrow-u-right-top" : "arrow-u-left-top"}
        size={28}
        color={TOOLBAR_BLUE}
      />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  // Header.js place le bouton dans une colonne qui commence 28 px plus bas que le haut de
  // l'en-tête, et le titre 44 px plus bas : 16 px de plus centrent l'icône (28 px) sur la
  // même ligne que le titre, sans toucher le haut de l'écran.
  button: {
    marginTop: 16,
    alignItems: "center",
    justifyContent: "center",
  },
});

// ===== Version précédente (22.12.2026, 1) : chevron blanc dans un cercle sombre =====
// Conservée pour retour arrière.
//
// export default function BackButton({ onPress, style }) {
//   const rtl = isRtlLocale();
//   return (
//     <TouchableOpacity
//       onPress={onPress}
//       style={[styles.circle, style]}
//       hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
//       accessibilityRole="button"
//       accessibilityLabel={i18n.t("back")}
//       activeOpacity={0.7}
//     >
//       <MaterialCommunityIcons
//         name={rtl ? "chevron-right" : "chevron-left"}
//         size={26}
//         color="#FFFFFF"
//         // Décalage léger : le chevron paraît centré dans le cercle
//         style={rtl ? styles.iconRtl : styles.iconLtr}
//       />
//     </TouchableOpacity>
//   );
// }
//
// const styles = StyleSheet.create({
//   circle: {
//     width: 36,
//     height: 36,
//     borderRadius: 18,
//     backgroundColor: "rgba(0,0,0,0.35)",
//     alignItems: "center",
//     justifyContent: "center",
//   },
//   iconLtr: { marginLeft: -2 },
//   iconRtl: { marginRight: -2 },
// });
