import React, { useState, useEffect, useRef } from "react";
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  Image,
  TouchableOpacity,
  Modal,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import ScreenLayout from "../components/ScreenLayout";
import { auth, db } from "../config/firebase";
import { doc, getDoc, collection, query, limit, getDocs } from "firebase/firestore";
import i18n from "../utils/i18n";
import { consumePendingRoute, hasPendingDogPrompt, setPendingDogPrompt } from "../utils/pendingNavigation";

const WELCOME_POPUP_VERSION = "1";
const getWelcomePopupStorageKey = (userId) =>
  `welcomePopupSeen:${userId}:${WELCOME_POPUP_VERSION}`;

function VignetteImage({ source, title, onPress }) {
  return (
    <TouchableOpacity style={styles.vignetteImage} onPress={onPress}>
      <Image source={source} style={styles.iconImage} />
      <Text style={styles.iconText}>{title}</Text>
    </TouchableOpacity>
  );
}

export default function Home({ navigation }) {
  const [showWelcomePopup, setShowWelcomePopup] = useState(false);
  // Proposition « Ajouter un chien » en attente (pro qui a d'abord rempli sa fiche pro), 19.12.2026
  const [showDogPrompt, setShowDogPrompt] = useState(false);
  const welcomeVisibleRef = useRef(false);
  const pendingRouteOpenedRef = useRef(false);

  useEffect(() => {
    checkWelcomePopup();
  }, []);

  // Écran demandé à la fin de l'onboarding (ex. « Ajouter un chien »)
  useEffect(() => {
    const pending = consumePendingRoute();
    if (pending) {
      pendingRouteOpenedRef.current = true;
      navigation.navigate(pending.name, pending.params);
    }
  }, []);

  // À chaque affichage de l'accueil : proposer d'ajouter le chien si c'est en attente
  useEffect(() => {
    checkDogPrompt();
    const unsubscribe = navigation.addListener("focus", checkDogPrompt);
    return unsubscribe;
  }, []);

  const checkDogPrompt = async () => {
    // Un écran vient d'être ouvert depuis la fin de l'onboarding : on attend le retour à l'accueil
    if (pendingRouteOpenedRef.current) {
      pendingRouteOpenedRef.current = false;
      return;
    }
    const userId = auth.currentUser?.uid;
    if (!userId || welcomeVisibleRef.current) return;
    if (!(await hasPendingDogPrompt(userId))) return;

    // Chien déjà ajouté entre-temps : la proposition n'a plus lieu d'être
    try {
      const dogsSnap = await getDocs(query(collection(db, "users", userId, "dogs"), limit(1)));
      if (!dogsSnap.empty) {
        await setPendingDogPrompt(userId, false);
        return;
      }
    } catch (error) {
      console.log("Erreur lecture chiens :", error);
    }
    if (navigation.isFocused() && !welcomeVisibleRef.current) setShowDogPrompt(true);
  };

  const answerDogPrompt = async (addDog) => {
    setShowDogPrompt(false);
    await setPendingDogPrompt(auth.currentUser?.uid, false);
    if (addDog) navigation.navigate("AjouterChien");
  };

  const checkWelcomePopup = async () => {
    try {
      const userId = auth.currentUser?.uid;
      if (!userId) {
        return;
      }

      const storageKey = getWelcomePopupStorageKey(userId);
      const seenVersion = await AsyncStorage.getItem(storageKey);
      if (seenVersion === WELCOME_POPUP_VERSION) return;

      const configRef = doc(db, "app_config", "settings");
      const configSnap = await getDoc(configRef);
      
      if (configSnap.exists()) {
        const config = configSnap.data();
        if (config.showWelcomePopup === false) {
          return;
        }
      }

      welcomeVisibleRef.current = true;
      setShowWelcomePopup(true);
    } catch (error) {
      console.log("Erreur checkWelcomePopup:", error);
    }
  };

  const closeWelcomePopup = async () => {
    try {
      const userId = auth.currentUser?.uid;
      if (userId) {
        const storageKey = getWelcomePopupStorageKey(userId);
        await AsyncStorage.setItem(storageKey, WELCOME_POPUP_VERSION);
      }
    } catch (error) {
      console.log("Erreur save popup version:", error);
    }
    setShowWelcomePopup(false);
    // La fenêtre de bienvenue fermée, la proposition du chien peut s'afficher
    welcomeVisibleRef.current = false;
    checkDogPrompt();
  };

  return (
    <ScreenLayout
      title={i18n.t("home")}
      navigation={navigation}
      active="home"
      onProfile={() => navigation.navigate("ProfileMenu")}
      onChat={() => navigation.navigate("Conversations")}
    >
      <ScrollView contentContainerStyle={styles.container}>
        <Image
          source={require("../assets/placeholder.png")}
          style={styles.logo}
        />
        <View style={styles.grid}>
          <VignetteImage
            source={require("../assets/cupidogshop.png")}
            title={i18n.t("cupidog_shop")}
            onPress={() => navigation.navigate("Marketplace")}
          />
          <VignetteImage
            source={require("../assets/rencontre-parc.png")}
            title={i18n.t("meeting_park")}
            onPress={() => navigation.navigate("ChiensParBut", { purpose: "Rencontre" })}
          />
          <VignetteImage
            source={require("../assets/achat-vente.png")}
            title={i18n.t("buy_sell")}
            onPress={() => navigation.navigate("ChiensParBut", { purpose: "Vente" })}
          />
          <VignetteImage
            source={require("../assets/eleveur.png")}
            title={i18n.t("breeder_stud")}
            onPress={() => navigation.navigate("ChiensParBut", { purpose: "Saillie" })}
          />
        </View>
      </ScrollView>

      {/* POPUP BIENVENUE */}
      <Modal
        visible={showWelcomePopup}
        transparent={true}
        animationType="fade"
        onRequestClose={closeWelcomePopup}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalIconContainer}>
              <LinearGradient
                colors={["#FFD700", "#FFA500", "#FF6B35"]}
                style={styles.modalIconGradient}
              >
                <MaterialCommunityIcons name="star-circle" size={50} color="#FFF" />
              </LinearGradient>
            </View>

            <Text style={styles.modalTitle}>{i18n.t("welcome_title")}</Text>
            
            <View style={styles.modalBadge}>
              <MaterialCommunityIcons name="account-star" size={16} color="#FFD700" />
              <Text style={styles.modalBadgeText}>{i18n.t("welcome_badge")}</Text>
            </View>

            <Text style={styles.modalText}>
              {i18n.t("welcome_text1")}
            </Text>

            <Text style={styles.modalText}>
              {i18n.t("welcome_text2")}
            </Text>

            <View style={styles.modalHighlight}>
              <MaterialCommunityIcons name="heart" size={20} color="#E91E63" />
              <Text style={styles.modalHighlightText}>
                {i18n.t("welcome_patience")}
              </Text>
            </View>

            <TouchableOpacity
              style={styles.modalButton}
              onPress={closeWelcomePopup}
            >
              <LinearGradient
                colors={["#FF6B35", "#FF8C42"]}
                style={styles.modalButtonGradient}
              >
                <Text style={styles.modalButtonText}>{i18n.t("welcome_button")}</Text>
                <MaterialCommunityIcons name="paw" size={20} color="#FFF" />
              </LinearGradient>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* PROPOSITION « AJOUTER UN CHIEN » (pro qui a d'abord rempli sa fiche pro) */}
      <Modal
        visible={showDogPrompt}
        transparent={true}
        animationType="fade"
        onRequestClose={() => answerDogPrompt(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalIconContainer}>
              <LinearGradient
                colors={["#FFA85C", "#FF6A3D", "#F15156", "#E91E63"]}
                style={styles.modalIconGradient}
              >
                <MaterialCommunityIcons name="dog" size={50} color="#FFF" />
              </LinearGradient>
            </View>

            {/* L'utilisateur a déjà répondu « Oui » à l'onboarding : on ne repose pas la question (19.12.2026) */}
            <Text style={styles.modalTitle}>{i18n.t("ob_add_dog_now_title")}</Text>
            <Text style={styles.modalText}>{i18n.t("create_dog_profile_text")}</Text>

            <TouchableOpacity style={styles.modalButton} onPress={() => answerDogPrompt(true)}>
              <LinearGradient
                colors={["#FFA85C", "#FF6A3D", "#F15156", "#E91E63"]}
                style={styles.modalButtonGradient}
              >
                <MaterialCommunityIcons name="plus" size={20} color="#FFF" />
                <Text style={styles.modalButtonText}>{i18n.t("ob_add")}</Text>
              </LinearGradient>
            </TouchableOpacity>

            <TouchableOpacity style={styles.modalSecondaryButton} onPress={() => answerDogPrompt(false)}>
              <Text style={styles.modalSecondaryButtonText}>{i18n.t("later")}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </ScreenLayout>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
    paddingBottom: 100,
    alignItems: "center",
  },
  logo: {
    width: 260,
    height: 260,
    resizeMode: "contain",
    marginBottom: 1,
    marginTop: -44,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    marginTop: -44,
  },
  vignetteImage: {
    width: "42%",
    alignItems: "center",
    margin: 8,
  },
  iconImage: {
    width: 140,
    height: 140,
    borderRadius: 20,
    marginBottom: 6,
  },
  iconText: {
    fontSize: 14,
    fontWeight: "bold",
    color: "#fff",
    textAlign: "center",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.7)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  modalContent: {
    backgroundColor: "#FFF",
    borderRadius: 24,
    padding: 24,
    width: "100%",
    maxWidth: 400,
    alignItems: "center",
  },
  modalIconContainer: {
    marginBottom: 16,
  },
  modalIconGradient: {
    width: 80,
    height: 80,
    borderRadius: 40,
    justifyContent: "center",
    alignItems: "center",
  },
  modalTitle: {
    fontSize: 24,
    fontWeight: "bold",
    color: "#003366",
    marginBottom: 12,
    textAlign: "center",
  },
  modalBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFF9E6",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    marginBottom: 16,
    gap: 8,
  },
  modalBadgeText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#B8860B",
  },
  modalText: {
    fontSize: 15,
    color: "#6B7280",
    textAlign: "center",
    marginBottom: 12,
    lineHeight: 22,
  },
  modalHighlight: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FCE4EC",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 8,
    marginBottom: 20,
    gap: 10,
  },
  modalHighlightText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "500",
    color: "#C2185B",
    lineHeight: 20,
  },
  modalButton: {
    width: "100%",
    borderRadius: 16,
    overflow: "hidden",
  },
  modalButtonGradient: {
    flexDirection: "row",
    paddingVertical: 16,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  modalButtonText: {
    color: "#FFF",
    fontSize: 18,
    fontWeight: "bold",
  },
  // Ajoutés le 19.12.2026 : bouton « Plus tard » de la proposition du chien
  modalSecondaryButton: {
    marginTop: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  modalSecondaryButtonText: {
    color: "#6B7280",
    fontSize: 16,
    fontWeight: "600",
  },
});