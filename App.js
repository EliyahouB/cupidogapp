// App.js
import React, { useEffect, useState } from "react";
import { StatusBar } from "react-native";
import { NavigationContainer, createNavigationContainerRef } from "@react-navigation/native";
import * as Notifications from "expo-notifications";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { LogBox } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { onAuthStateChanged } from "firebase/auth";
import { auth, db } from "./config/firebase";
import { doc, onSnapshot, setDoc } from "firebase/firestore";
import i18n, { loadSavedLocale } from "./utils/i18n";
import { registerForPushNotificationsAsync } from "./utils/Notifications";
import { syncProfileLocale } from "./utils/syncLocale";
import { isAccountDeletionInProgress } from "./utils/accountDeletionState"; // 28.12.2026
import { NotificationBadgeProvider } from "./contexts/NotificationBadgeContext";

// Auth screens
import Welcome from "./screens/auth/Welcome";
import UserTypeSelect from "./screens/auth/UserTypeSelect";
import ProviderTypeSelect from "./screens/auth/ProviderTypeSelect";
import AuthMethods from "./screens/auth/AuthMethods";
import SignUpEmail from "./screens/auth/SignUpEmail";
import SignUpPhone from "./screens/auth/SignUpPhone";
import SignIn from "./screens/SignIn";
import OnboardingProfile from "./screens/auth/OnboardingProfile";
import SubscriptionChoice from "./screens/auth/SubscriptionChoice";

// App screens
import Home from "./screens/Home";
import Chat from "./screens/Chat";
import MesChiens from "./screens/MesChiens";
import AjouterChien from "./screens/AjouterChien.js";
import Abonnements from "./screens/Abonnements";
import ModifierChien from "./screens/ModifierChien.js";
import LikesHub from "./screens/LikesHub";
import Favoris from "./screens/Favoris";
import Profile from "./screens/Profile";
import EditField from "./screens/EditField";
import MesMatchs from "./screens/MesMatchs";
import Conversations from "./screens/Conversations";
import DetailsChien from "./screens/DetailsChien";
import ChiensParBut from "./screens/ChiensParBut";
import ProfileMenu from "./components/ProfileMenu";
import Settings from "./screens/Settings";
import DeleteAccount from "./screens/DeleteAccount"; // 28.12.2026 : suppression du compte par le serveur
import HelpCenter from "./screens/HelpCenter";
import Support from "./screens/Support";
import InviteFriends from "./screens/InviteFriends";
import Terms from "./screens/Terms";
import PrivacyPolicy from "./screens/PrivacyPolicy";
import BlockedUsers from "./screens/BlockedUsers";
import LanguageSettings from "./screens/LanguageSettings";
import Marketplace from "./screens/Marketplace";
import ServicesList from "./screens/marketplace/services/ServicesList";
import BoutiqueHome from "./screens/marketplace/boutique/BoutiqueHome";
import ProductsList from "./screens/marketplace/boutique/ProductsList";
import ProductDetails from "./screens/marketplace/boutique/ProductDetails";
import CreateProduct from "./screens/marketplace/boutique/CreateProduct";
import Cart from "./screens/marketplace/boutique/Cart";
import InscriptionPro from "./screens/marketplace/professional/InscriptionPro";
import AddProCard from "./screens/marketplace/professional/AddProCard";
import ServicesHome from "./screens/marketplace/services/ServicesHome";
import CreateService from "./screens/marketplace/services/CreateService";
import Checkout from "./screens/marketplace/boutique/Checkout";
import LeadForm from "./screens/marketplace/services/LeadForm";
import MesLeads from "./screens/marketplace/dashboard/MesLeads";
import EditProduct from "./screens/marketplace/dashboard/EditProduct";
import MesVentes from "./screens/marketplace/dashboard/MesVentes";
import MesProduits from "./screens/marketplace/dashboard/MesProduits";
import MesFactures from "./screens/marketplace/dashboard/MesFactures";
import MesFacturesAchat from "./screens/marketplace/dashboard/MesFacturesAchat";
import InvoiceDetails from "./screens/marketplace/dashboard/InvoiceDetails";
import ServiceDetails from "./screens/marketplace/services/ServiceDetails";
import RateService from "./screens/marketplace/services/RateService";
import MyLeads from "./screens/marketplace/services/MyLeads";
import MyReferral from "./screens/marketplace/services/MyReferral";
import MarketplaceHome from "./screens/marketplace/MarketplaceHome";
import PaymentScreen from "./screens/payment/PaymentScreen";
import ViewProfile from "./screens/ViewProfile";
import { CartProvider } from "./contexts/CartContext";

LogBox.ignoreAllLogs(true);

const Stack = createNativeStackNavigator();

// Appui sur une notification (21.12.2026) : « nouveau lead » → écran Mes leads.
// Si la navigation n'est pas encore prête (app lancée par la notification), l'écran est
// ouvert dès qu'elle l'est (onReady).
const navigationRef = createNavigationContainerRef();
let pendingNotificationScreen = null;

function screenForNotification(response) {
  const content = response?.notification?.request?.content || {};
  const remoteData = response?.notification?.request?.trigger?.remoteMessage?.data || {};
  const type = content.data?.type || remoteData.type;
  return type === "new_lead" ? "MesLeads" : null;
}

function openPendingNotificationScreen() {
  if (!pendingNotificationScreen || !auth.currentUser || !navigationRef.isReady()) return;
  const screen = pendingNotificationScreen;
  pendingNotificationScreen = null;
  try {
    navigationRef.navigate(screen);
  } catch (error) {
    console.log("Ouverture depuis la notification impossible :", error.message);
  }
}

function handleNotificationResponse(response) {
  const screen = screenForNotification(response);
  if (!screen) return;
  pendingNotificationScreen = screen;
  openPendingNotificationScreen();
}

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [onboardingCompleted, setOnboardingCompleted] = useState(true);
  const [userProfile, setUserProfile] = useState(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [localeLoaded, setLocaleLoaded] = useState(false);

  useEffect(() => {
    const initializeLocale = async () => {
      try {
        await loadSavedLocale();
        const savedLocale = await AsyncStorage.getItem("userLocale");
        console.log("[i18n] Langue enregistrée/lue au démarrage:", savedLocale);
        console.log("[i18n] Langue finalement utilisée au démarrage:", i18n.locale);
      } catch (error) {
        console.log("[i18n] Erreur lecture diagnostic de langue:", error.message);
        console.log("[i18n] Langue finalement utilisée au démarrage:", i18n.locale);
      } finally {
        setLocaleLoaded(true);
      }
    };

    initializeLocale();
  }, []);

  // Appui sur une notification : app ouverte ou en arrière-plan (listener), app fermée (dernière réponse)
  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener(handleNotificationResponse);
    try {
      const lastResponse = Notifications.getLastNotificationResponse();
      if (lastResponse) {
        handleNotificationResponse(lastResponse);
        // Évite de rouvrir Mes leads au prochain lancement normal de l'app
        Notifications.clearLastNotificationResponse();
      }
    } catch (error) {
      console.log("Lecture de la dernière notification impossible :", error.message);
    }
    return () => subscription.remove();
  }, []);

  // Profil chargé : ouvre l'écran demandé par une notification reçue avant la connexion
  useEffect(() => {
    if (user && profileLoaded) openPendingNotificationScreen();
  }, [user, profileLoaded]);

  useEffect(() => {
    let unsubscribeProfile = null;

    const unsubscribeAuth = onAuthStateChanged(auth, (currentUser) => {
      console.log("📱 Auth changed:", currentUser?.uid || "null");
      
      // Nettoyer l'ancien listener Firestore
      if (unsubscribeProfile) {
        unsubscribeProfile();
        unsubscribeProfile = null;
      }

      if (currentUser) {
        setProfileLoaded(false);
        registerForPushNotificationsAsync()
          .then(async (token) => {
            if (!token || auth.currentUser?.uid !== currentUser.uid) return;

            await setDoc(
              doc(db, "users", currentUser.uid),
              { pushToken: token },
              { merge: true }
            );
          })
          .catch((error) => {
            console.error("❌ Erreur enregistrement token push:", error);
          });

        // Écouter le profil en temps réel
        unsubscribeProfile = onSnapshot(
          doc(db, "profiles", currentUser.uid),
          (docSnap) => {
            console.log("📄 Firestore snapshot received, exists:", docSnap.exists());
            
            if (docSnap.exists()) {
              const profile = docSnap.data();
              console.log("📄 Profile onboardingCompleted:", profile.onboardingCompleted);
              setUserProfile(profile);
              // Langue du téléphone recopiée dans le profil si elle est absente ou différente (21.12.2026).
              // Après l'écriture, le profil revient avec la même langue : pas de nouvelle écriture.
              syncProfileLocale(profile.locale);
              const shouldShowOnboarding = profile.onboardingCompleted === false;
              console.log("📄 Should show onboarding:", shouldShowOnboarding);
              setOnboardingCompleted(!shouldShowOnboarding);
            } else if (isAccountDeletionInProgress()) {
              // 28.12.2026 : profil supprimé par deleteMyAccount ; on attend la déconnexion,
              // sans passer par l'onboarding (qui pourrait recréer un profil).
              console.log("📄 Profil supprimé (suppression du compte en cours)");
            } else {
              console.log("📄 No profile yet - showing onboarding");
              setUserProfile(null);
              setOnboardingCompleted(false);
            }
            setProfileLoaded(true);
            setLoading(false);
          },
          (error) => {
            console.log("❌ Erreur Firestore:", error);
            setOnboardingCompleted(true);
            setProfileLoaded(false);
            setLoading(false);
          }
        );
      } else {
        setProfileLoaded(false);
        setUser(null);
        setUserProfile(null);
        setOnboardingCompleted(true);
        setLoading(false);
      }

      setUser(currentUser);
    });

    return () => {
      unsubscribeAuth();
      if (unsubscribeProfile) {
        unsubscribeProfile();
      }
    };
  }, []);

  if (loading || !localeLoaded) {
    return null;
  }

  console.log("🎯 Rendering with:", { 
    user: !!user, 
    onboardingCompleted, 
    key: user ? (onboardingCompleted ? "app" : "onboarding") : "guest" 
  });

  return (
    <CartProvider>
      <SafeAreaProvider>
        <StatusBar
          barStyle="light-content"
          translucent
          backgroundColor="transparent"
        />
        <NotificationBadgeProvider uid={user?.uid} profileLoaded={profileLoaded}>
          {/* La clé est sur le conteneur (et non plus sur le Stack) pour repartir d'un état
              de navigation neuf à chaque changement : déconnecté / onboarding / app. */}
          {/* Ancienne ligne (avant le 21.12.2026) :
              <NavigationContainer key={user ? (onboardingCompleted ? "app" : "onboarding") : "guest"}>
              Ajout de la référence de navigation : l'appui sur une notification « nouveau lead » ouvre Mes leads. */}
          <NavigationContainer
            key={user ? (onboardingCompleted ? "app" : "onboarding") : "guest"}
            ref={navigationRef}
            onReady={openPendingNotificationScreen}
          >
            <Stack.Navigator
            // key={user ? (onboardingCompleted ? "app" : "onboarding") : "guest"}  ← ancienne position de la clé
            screenOptions={{ headerShown: false }}
          >
            {user ? (
              onboardingCompleted ? (
                // User connecté + onboarding complété → Home en premier
                <>
                  <Stack.Screen name="Home" component={Home} />
                  <Stack.Screen name="OnboardingProfile" component={OnboardingProfile} />
                  <Stack.Screen name="SubscriptionChoice" component={SubscriptionChoice} />
                  <Stack.Screen name="Abonnements" component={Abonnements} />
                  <Stack.Screen name="Chat" component={Chat} />
                  <Stack.Screen name="LanguageSettings" component={LanguageSettings} options={{ headerShown: false }} />
                  <Stack.Screen name="ViewProfile" component={ViewProfile} />
                  <Stack.Screen name="MesChiens" component={MesChiens} />
                  <Stack.Screen name="MesFactures" component={MesFactures} />
                  <Stack.Screen name="AjouterChien" component={AjouterChien} />
                  <Stack.Screen name="ModifierChien" component={ModifierChien} />
                  <Stack.Screen name="LikesHub" component={LikesHub} />
                  <Stack.Screen name="Favoris" component={Favoris} />
                  <Stack.Screen name="Profile" component={Profile} />
                  <Stack.Screen name="EditField" component={EditField} />
                  <Stack.Screen name="MesMatchs" component={MesMatchs} />
                  <Stack.Screen name="MyReferral" component={MyReferral} options={{ headerShown: false }} />
                  <Stack.Screen name="Conversations" component={Conversations} />
                  <Stack.Screen name="DetailsChien" component={DetailsChien} />
                  <Stack.Screen name="EditProduct" component={EditProduct} />
                  <Stack.Screen name="ChiensParBut" component={ChiensParBut} />
                  <Stack.Screen name="ProfileMenu" component={ProfileMenu} />
                  <Stack.Screen name="Settings" component={Settings} />
                  <Stack.Screen name="DeleteAccount" component={DeleteAccount} />
                  <Stack.Screen name="HelpCenter" component={HelpCenter} />
                  <Stack.Screen name="Support" component={Support} />
                  <Stack.Screen name="InscriptionPro" component={InscriptionPro} />
                  <Stack.Screen name="AddProCard" component={AddProCard} />
                  <Stack.Screen name="InviteFriends" component={InviteFriends} />
                  <Stack.Screen name="InvoiceDetails" component={InvoiceDetails} />
                  <Stack.Screen name="Terms" component={Terms} />
                  <Stack.Screen name="PrivacyPolicy" component={PrivacyPolicy} />
                  <Stack.Screen name="BlockedUsers" component={BlockedUsers} />
                  <Stack.Screen name="Marketplace" component={Marketplace} />
                  <Stack.Screen name="ServicesList" component={ServicesList} />
                  <Stack.Screen name="ServiceDetails" component={ServiceDetails} />
                  <Stack.Screen name="LeadForm" component={LeadForm} />
                  <Stack.Screen name="CreateService" component={CreateService} />
                  <Stack.Screen name="BoutiqueHome" component={BoutiqueHome} />
                  <Stack.Screen name="Cart" component={Cart} />
                  <Stack.Screen name="Checkout" component={Checkout} />
                  <Stack.Screen name="CreateProduct" component={CreateProduct} />
                  <Stack.Screen name="ProductDetails" component={ProductDetails} />
                  <Stack.Screen name="ProductsList" component={ProductsList} />
                  <Stack.Screen name="ServicesHome" component={ServicesHome} />
                  <Stack.Screen name="MesLeads" component={MesLeads} />
                  <Stack.Screen name="RateService" component={RateService} options={{ headerShown: false }} />
                  <Stack.Screen name="MyLeads" component={MyLeads} options={{ headerShown: false }} /> 
                  <Stack.Screen name="MesVentes" component={MesVentes} />
                  <Stack.Screen name="MesFacturesAchat" component={MesFacturesAchat} />
                  <Stack.Screen name="MesProduits" component={MesProduits} />
                  <Stack.Screen name="PaymentScreen" component={PaymentScreen} options={{ headerShown: false }} />
                  <Stack.Screen name="MarketplaceHome" component={MarketplaceHome} />
                </>
              ) : (
                // User connecté + onboarding PAS complété → OnboardingProfile en premier
                <>
                  <Stack.Screen 
                    name="OnboardingProfile" 
                    component={OnboardingProfile}
                    initialParams={{ 
                      userType: userProfile?.userType || "particulier",
                      providerType: userProfile?.providerType 
                    }}
                  />
                  <Stack.Screen name="SubscriptionChoice" component={SubscriptionChoice} />
                  <Stack.Screen name="Home" component={Home} />
                  <Stack.Screen name="Abonnements" component={Abonnements} />
                  <Stack.Screen name="Chat" component={Chat} />
                  <Stack.Screen name="ViewProfile" component={ViewProfile} />
                  <Stack.Screen name="MesChiens" component={MesChiens} />
                  <Stack.Screen name="MesFactures" component={MesFactures} />
                  <Stack.Screen name="AjouterChien" component={AjouterChien} />
                  <Stack.Screen name="ModifierChien" component={ModifierChien} />
                  <Stack.Screen name="LikesHub" component={LikesHub} />
                  <Stack.Screen name="Favoris" component={Favoris} />
                  <Stack.Screen name="Profile" component={Profile} />
                  <Stack.Screen name="EditField" component={EditField} />
                  <Stack.Screen name="MesMatchs" component={MesMatchs} />
                  <Stack.Screen name="Conversations" component={Conversations} />
                  <Stack.Screen name="DetailsChien" component={DetailsChien} />
                  <Stack.Screen name="EditProduct" component={EditProduct} />
                  <Stack.Screen name="ChiensParBut" component={ChiensParBut} />
                  <Stack.Screen name="ProfileMenu" component={ProfileMenu} />
                  <Stack.Screen name="Settings" component={Settings} />
                  <Stack.Screen name="DeleteAccount" component={DeleteAccount} />
                  <Stack.Screen name="HelpCenter" component={HelpCenter} />
                  <Stack.Screen name="Support" component={Support} />
                  <Stack.Screen name="InscriptionPro" component={InscriptionPro} />
                  <Stack.Screen name="AddProCard" component={AddProCard} />
                  <Stack.Screen name="InviteFriends" component={InviteFriends} />
                  <Stack.Screen name="InvoiceDetails" component={InvoiceDetails} />
                  <Stack.Screen name="Terms" component={Terms} />
                  <Stack.Screen name="PrivacyPolicy" component={PrivacyPolicy} />
                  <Stack.Screen name="BlockedUsers" component={BlockedUsers} />
                  <Stack.Screen name="Marketplace" component={Marketplace} />
                  <Stack.Screen name="ServicesList" component={ServicesList} />
                  <Stack.Screen name="ServiceDetails" component={ServiceDetails} />
                  <Stack.Screen name="LeadForm" component={LeadForm} />
                  <Stack.Screen name="CreateService" component={CreateService} />
                  <Stack.Screen name="BoutiqueHome" component={BoutiqueHome} />
                  <Stack.Screen name="Cart" component={Cart} />
                  <Stack.Screen name="Checkout" component={Checkout} />
                  <Stack.Screen name="CreateProduct" component={CreateProduct} />
                  <Stack.Screen name="ProductDetails" component={ProductDetails} />
                  <Stack.Screen name="ProductsList" component={ProductsList} />
                  <Stack.Screen name="ServicesHome" component={ServicesHome} />
                  <Stack.Screen name="MesLeads" component={MesLeads} />
                  <Stack.Screen name="MesVentes" component={MesVentes} />
                  <Stack.Screen name="MesFacturesAchat" component={MesFacturesAchat} />
                  <Stack.Screen name="MesProduits" component={MesProduits} />
                  <Stack.Screen name="MarketplaceHome" component={MarketplaceHome} />
                </>
              )
            ) : (
              // Non connecté
              <>
                <Stack.Screen name="Welcome" component={Welcome} />
                <Stack.Screen name="UserTypeSelect" component={UserTypeSelect} />
                <Stack.Screen name="ProviderTypeSelect" component={ProviderTypeSelect} />
                <Stack.Screen name="AuthMethods" component={AuthMethods} />
                <Stack.Screen name="SignUpEmail" component={SignUpEmail} />
                <Stack.Screen name="SignUpPhone" component={SignUpPhone} />
                <Stack.Screen name="SignIn" component={SignIn} />
                <Stack.Screen name="Terms" component={Terms} />
                <Stack.Screen name="PrivacyPolicy" component={PrivacyPolicy} />
              </>
            )}
            </Stack.Navigator>
          </NavigationContainer>
        </NotificationBadgeProvider>
      </SafeAreaProvider>
    </CartProvider>
  );
}