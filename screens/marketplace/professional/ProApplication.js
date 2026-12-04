import React, { useEffect, useState } from "react";
import {
  View, Text, StyleSheet, ScrollView, TextInput, TouchableOpacity, Alert,
  KeyboardAvoidingView, Platform, Image, ActivityIndicator,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { doc, getDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { storage, db, auth, functions } from "../../../config/firebase";
import ScreenLayout from "../../../components/ScreenLayout";
import ProCardForm, { EMPTY_CARD, validateCardFields } from "../../../components/ProCardForm";
import { proErrorKey, declineCode } from "./proErrors";
import {
  PRO_PLANS, PRO_PLAN_ORDER, SERVICE_CATEGORIES, DECOUVERTE_LEAD_PRICE, getLeadPrice, formatPrice, normalizePlan,
} from "../../../utils/pricing";
import i18n from "../../../utils/i18n";

// Fiche pro d'un prestataire (refonte des écrans, lot 1, 04.12.2026).
// Tout est écrit par le serveur (submitProApplication) : l'app n'écrit plus dans professional_accounts.
// Vétérinaires : validation manuelle ; autres catégories : compte activé automatiquement.
// Offre appliquée : Découverte tant que l'abonnement n'est pas payé (offre demandée gardée par le serveur).

const planLabel = (plan) => i18n.t(`pf_plan_${normalizePlan(plan)}`);

export default function ProApplication({ navigation }) {
  const user = auth.currentUser;

  const [account, setAccount] = useState(undefined); // undefined = chargement, null = aucun compte
  const [reapply, setReapply] = useState(false);
  const [form, setForm] = useState({
    businessType: "osek_patur",
    companyName: "",
    osekNumber: "",
    hpNumber: "",
    street: "",
    city: "",
    postalCode: "",
    phone: "",
    email: user?.email || "",
    serviceCategory: null,
    requestedPlan: "decouverte",
  });
  const [logo, setLogo] = useState(null);
  const [proDocument, setProDocument] = useState(null);
  const [card, setCard] = useState(EMPTY_CARD);
  const [cardError, setCardError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const set = (field, value) => setForm((f) => ({ ...f, [field]: value }));
  const isVet = form.serviceCategory === "veterinaire";

  useEffect(() => {
    if (!user) return;
    getDoc(doc(db, "professional_accounts", user.uid))
      .then((snap) => setAccount(snap.exists() ? snap.data() : null))
      .catch(() => setAccount(null));
  }, []);

  const pickLogo = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(i18n.t("permission_required"), i18n.t("gallery_access_required"));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"], allowsEditing: true, aspect: [1, 1], quality: 0.8,
    });
    if (!result.canceled) setLogo(result.assets[0]);
  };

  const pickDocument = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/*"], copyToCacheDirectory: true });
      if (result.assets && result.assets.length > 0) setProDocument(result.assets[0]);
    } catch (error) {
      Alert.alert(i18n.t("error"), i18n.t("error_selecting_document"));
    }
  };

  // Envoi dans le dossier Storage de l'utilisateur (le serveur vérifie le chemin)
  const uploadFile = async (file, folder) => {
    if (!file) return null;
    const response = await fetch(file.uri);
    const blob = await response.blob();
    const safeName = String(file.name || "file").replace(/[^A-Za-z0-9._-]/g, "_");
    const storageRef = ref(storage, `${folder}/${user.uid}/${Date.now()}_${safeName}`);
    await uploadBytes(storageRef, blob);
    return getDownloadURL(storageRef);
  };

  const fail = (key) => Alert.alert(i18n.t("error"), i18n.t(key));

  const validate = () => {
    if (form.companyName.trim().length < 2) return fail("pf_err_companyName"), false;
    if (!form.serviceCategory) return fail("pf_err_serviceCategory"), false;
    if (form.phone.replace(/\D/g, "").length < 9) return fail("pf_err_phone"), false;
    if (!form.street.trim() || !form.city.trim()) return fail("pf_err_address"), false;
    const id = form.businessType === "hevra" ? form.hpNumber : form.osekNumber;
    if (form.serviceCategory !== "dogwalker" && id.replace(/\D/g, "").length !== 9) return fail("pf_err_osekNumber"), false;
    if (isVet && !proDocument) return fail("pf_err_documentUrl"), false;
    const cardKey = validateCardFields(card);
    setCardError(cardKey);
    if (cardKey) return fail(cardKey), false;
    return true;
  };

  const handleSubmit = () => {
    if (!validate()) return;
    const plan = normalizePlan(form.requestedPlan);
    const lead = formatPrice(DECOUVERTE_LEAD_PRICE);
    const message = plan === "decouverte"
      ? i18n.t("pf_confirm_decouverte", { lead })
      : i18n.t("pf_confirm_paid", { plan: planLabel(plan), price: formatPrice(PRO_PLANS[plan].monthly), lead });
    Alert.alert(i18n.t("pf_confirm_title"), message, [
      { text: i18n.t("cancel"), style: "cancel" },
      { text: i18n.t("confirm"), onPress: submit },
    ]);
  };

  const submit = async () => {
    setSubmitting(true);
    try {
      let logoUrl = null;
      let documentUrl = null;
      try {
        logoUrl = await uploadFile(logo, "professional/logos");
        documentUrl = isVet ? await uploadFile(proDocument, "professional/documents") : null;
      } catch (uploadError) {
        console.error("Erreur upload fiche pro:", uploadError);
        fail("pf_err_upload");
        return;
      }

      const submitProApplication = httpsCallable(functions, "submitProApplication");
      const result = await submitProApplication({
        proProfile: {
          companyName: form.companyName.trim(),
          businessType: form.businessType,
          osekNumber: form.osekNumber.replace(/\D/g, ""),
          hpNumber: form.hpNumber.replace(/\D/g, ""),
          phone: form.phone.trim(),
          email: form.email.trim(),
          street: form.street.trim(),
          city: form.city.trim(),
          postalCode: form.postalCode.trim(),
          serviceCategory: form.serviceCategory,
          requestedPlan: form.requestedPlan,
          logoUrl,
          documentUrl,
        },
        card: {
          cardNumber: card.cardNumber.replace(/\s/g, ""),
          expiryDate: card.expiryDate,
          cvv: card.cvv,
          cardHolder: card.cardHolder.trim(),
        },
      });
      setReapply(false);
      setAccount({
        status: result?.data?.status,
        subscriptionPlan: result?.data?.effectivePlan || "decouverte",
        requestedPlan: result?.data?.requestedPlan,
        serviceCategory: form.serviceCategory,
      });
    } catch (error) {
      const key = proErrorKey(error);
      if (key.startsWith("invalid_")) setCardError(key);
      Alert.alert(i18n.t("error"), i18n.t(key, { code: declineCode(error) }));
    } finally {
      setSubmitting(false);
    }
  };

  // ---------- Compte déjà existant : statut ----------
  if (account === undefined) {
    return (
      <ScreenLayout title={i18n.t("pf_title")} navigation={navigation} showBack>
        <View style={styles.center}><ActivityIndicator size="large" color="#1976D2" /></View>
      </ScreenLayout>
    );
  }

  const status = account && account.status;
  if (!reapply && (status === "approved" || status === "pending" || status === "rejected")) {
    const view = {
      approved: { icon: "check-decagram", color: "#43A047", title: "pf_status_approved_title", desc: "pf_status_approved_desc" },
      pending: { icon: "clock-outline", color: "#FF9900", title: "pf_status_pending_title", desc: "pf_status_pending_desc" },
      rejected: { icon: "close-octagon", color: "#E53935", title: "pf_status_rejected_title", desc: null },
    }[status];
    return (
      <ScreenLayout title={i18n.t("pf_title")} navigation={navigation} showBack>
        <ScrollView contentContainerStyle={styles.statusContainer}>
          <MaterialCommunityIcons name={view.icon} size={72} color={view.color} />
          <Text style={styles.statusTitle}>{i18n.t(view.title)}</Text>
          {view.desc ? <Text style={styles.statusDesc}>{i18n.t(view.desc)}</Text> : null}
          {status === "rejected" ? (
            <Text style={styles.statusDesc}>
              {i18n.t("account_rejected_reason")} {account.rejectionReason || i18n.t("reason_not_specified")}
            </Text>
          ) : null}
          {status === "approved" ? (
            <Text style={styles.statusPlan}>{i18n.t("pf_applied_plan", { plan: planLabel(account.subscriptionPlan) })}</Text>
          ) : null}
          {status === "approved" ? (
            <TouchableOpacity style={styles.buttonContainer} onPress={() => navigation.replace("CreateService")} activeOpacity={0.8}>
              <LinearGradient colors={["#1976D2", "#42A5F5"]} style={styles.button} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}>
                <MaterialCommunityIcons name="plus-circle" size={20} color="#FFF" />
                <Text style={styles.buttonText}>{i18n.t("pf_create_service")}</Text>
              </LinearGradient>
            </TouchableOpacity>
          ) : null}
          {status === "rejected" ? (
            <TouchableOpacity style={styles.buttonContainer} onPress={() => setReapply(true)} activeOpacity={0.8}>
              <LinearGradient colors={["#1976D2", "#42A5F5"]} style={styles.button} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}>
                <Text style={styles.buttonText}>{i18n.t("pf_reapply")}</Text>
              </LinearGradient>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </ScreenLayout>
    );
  }

  // ---------- Formulaire ----------
  const businessTypes = [
    { id: "osek_patur", label: "biz_osek_patur" },
    { id: "osek_mursheh", label: "biz_osek_mursheh" },
    { id: "hevra", label: "biz_hevra" },
  ];

  return (
    <ScreenLayout title={i18n.t("pf_title")} navigation={navigation} showBack>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <MaterialCommunityIcons name="briefcase-check" size={56} color="#1976D2" />
            <Text style={styles.headerTitle}>{i18n.t("become_provider")}</Text>
            <Text style={styles.headerSubtitle}>{i18n.t("pf_subtitle")}</Text>
          </View>

          <View style={styles.infoBox}>
            <MaterialCommunityIcons name="information" size={20} color="#1976D2" />
            <Text style={styles.infoText}>{i18n.t("pf_activation_info")}</Text>
          </View>

          {/* 1. Activité */}
          <Text style={styles.stepTitle}>{i18n.t("pf_step_info")}</Text>

          <Text style={styles.label}>{i18n.t("company_name")} *</Text>
          <TextInput style={styles.input} placeholder={i18n.t("company_name_example")} placeholderTextColor="#9CA3AF"
            value={form.companyName} onChangeText={(t) => set("companyName", t)} />

          <Text style={styles.label}>{i18n.t("business_type")} *</Text>
          <View style={styles.radioGroup}>
            {businessTypes.map((b) => (
              <TouchableOpacity key={b.id} style={[styles.radioOption, form.businessType === b.id && styles.radioOptionActive]}
                onPress={() => set("businessType", b.id)}>
                <MaterialCommunityIcons name={form.businessType === b.id ? "radiobox-marked" : "radiobox-blank"} size={22}
                  color={form.businessType === b.id ? "#1976D2" : "#9CA3AF"} />
                <Text style={styles.radioText}>{i18n.t(b.label)}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.label}>
            {form.businessType === "hevra" ? `${i18n.t("hp_number")} (${i18n.t("biz_company_short")})` : i18n.t("osek_number")}
            {form.serviceCategory === "dogwalker" ? ` (${i18n.t("optional")})` : " *"}
          </Text>
          <TextInput style={styles.input} placeholder="123456789" placeholderTextColor="#9CA3AF" keyboardType="number-pad" maxLength={9}
            value={form.businessType === "hevra" ? form.hpNumber : form.osekNumber}
            onChangeText={(t) => set(form.businessType === "hevra" ? "hpNumber" : "osekNumber", t.replace(/\D/g, ""))} />
          {form.serviceCategory === "dogwalker" ? <Text style={styles.hint}>{i18n.t("dogwalker_no_osek_required")}</Text> : null}

          <Text style={styles.label}>{i18n.t("professional_phone")} *</Text>
          <TextInput style={styles.input} placeholder="054-123-4567" placeholderTextColor="#9CA3AF" keyboardType="phone-pad"
            value={form.phone} onChangeText={(t) => set("phone", t)} />

          <Text style={styles.label}>{i18n.t("professional_email")}</Text>
          <TextInput style={styles.input} placeholder={i18n.t("email_example")} placeholderTextColor="#9CA3AF" keyboardType="email-address"
            autoCapitalize="none" value={form.email} onChangeText={(t) => set("email", t)} />

          <Text style={styles.label}>{i18n.t("business_address")} *</Text>
          <TextInput style={styles.input} placeholder={i18n.t("street")} placeholderTextColor="#9CA3AF"
            value={form.street} onChangeText={(t) => set("street", t)} />
          <View style={styles.row}>
            <TextInput style={[styles.input, styles.half]} placeholder={i18n.t("city")} placeholderTextColor="#9CA3AF"
              value={form.city} onChangeText={(t) => set("city", t)} />
            <TextInput style={[styles.input, styles.half]} placeholder={i18n.t("postal_code")} placeholderTextColor="#9CA3AF"
              keyboardType="number-pad" value={form.postalCode} onChangeText={(t) => set("postalCode", t)} />
          </View>

          <Text style={styles.label}>{i18n.t("company_logo_optional")}</Text>
          <TouchableOpacity style={styles.uploadButton} onPress={pickLogo}>
            {logo ? <Image source={{ uri: logo.uri }} style={styles.logoPreview} /> : (
              <View style={styles.uploadPlaceholder}>
                <MaterialCommunityIcons name="camera-plus" size={36} color="#9CA3AF" />
                <Text style={styles.uploadText}>{i18n.t("add_logo")}</Text>
              </View>
            )}
          </TouchableOpacity>

          {/* 2. Catégorie */}
          <Text style={styles.stepTitle}>{i18n.t("pf_step_category")}</Text>
          <View style={styles.categoryGrid}>
            {SERVICE_CATEGORIES.map((cat) => (
              <TouchableOpacity key={cat.id} style={[styles.categoryCard, form.serviceCategory === cat.id && styles.categoryCardActive]}
                onPress={() => set("serviceCategory", cat.id)}>
                <Text style={[styles.categoryText, form.serviceCategory === cat.id && styles.categoryTextActive]}>{i18n.t(cat.labelKey)}</Text>
                {cat.needsDocument ? <MaterialCommunityIcons name="certificate" size={14} color="#FF9900" /> : null}
              </TouchableOpacity>
            ))}
          </View>

          {isVet ? (
            <>
              <Text style={styles.label}>{i18n.t("pf_document_label")}</Text>
              <TouchableOpacity style={styles.documentButton} onPress={pickDocument}>
                <MaterialCommunityIcons name={proDocument ? "file-check" : "file-upload"} size={24} color={proDocument ? "#43A047" : "#1976D2"} />
                <Text style={styles.documentButtonText}>{proDocument ? proDocument.name : i18n.t("select_document")}</Text>
              </TouchableOpacity>
              <Text style={styles.hint}>{i18n.t("pf_document_hint")}</Text>
            </>
          ) : null}

          {/* 3. Offre */}
          <Text style={styles.stepTitle}>{i18n.t("pf_step_plan")}</Text>
          {PRO_PLAN_ORDER.map((planId) => {
            const plan = PRO_PLANS[planId];
            const active = form.requestedPlan === planId;
            return (
              <TouchableOpacity key={planId} style={[styles.planCard, active && styles.planCardActive]} onPress={() => set("requestedPlan", planId)}
                activeOpacity={0.8}>
                <View style={styles.planHeader}>
                  <MaterialCommunityIcons name={active ? "radiobox-marked" : "radiobox-blank"} size={22} color={active ? "#1976D2" : "#9CA3AF"} />
                  <Text style={styles.planName}>{planLabel(planId)}</Text>
                  <View style={styles.planPriceBox}>
                    {plan.strikePrice ? <Text style={styles.planStrike}>{formatPrice(plan.strikePrice)}</Text> : null}
                    <Text style={styles.planPrice}>{formatPrice(plan.monthly)}</Text>
                    <Text style={styles.planPer}>{i18n.t("per_month")}</Text>
                  </View>
                </View>
                <Text style={styles.planDesc}>{i18n.t(`pf_plan_${planId}_desc`)}</Text>
                {form.serviceCategory ? (
                  <Text style={styles.planLead}>{i18n.t("pf_lead_price_line", { price: formatPrice(getLeadPrice(form.serviceCategory, planId)) })}</Text>
                ) : null}
              </TouchableOpacity>
            );
          })}
          <View style={styles.warningBox}>
            <MaterialCommunityIcons name="information-outline" size={20} color="#B26A00" />
            <Text style={styles.warningText}>{i18n.t("pf_payment_notice")}</Text>
          </View>

          {/* 4. Carte */}
          <Text style={styles.stepTitle}>{i18n.t("pf_step_card")}</Text>
          <Text style={styles.hint}>{i18n.t("pf_card_why")}</Text>
          <ProCardForm value={card} onChange={(v) => { setCard(v); setCardError(null); }} errorKey={cardError} />

          <View style={styles.conditionsBox}>
            <MaterialCommunityIcons name="shield-check" size={20} color="#43A047" />
            <Text style={styles.conditionsText}>{i18n.t("professional_terms_agreement")}</Text>
          </View>

          <TouchableOpacity style={styles.sellerLink} onPress={() => navigation.replace("InscriptionPro", { activityType: "seller" })}>
            <Text style={styles.sellerLinkText}>{i18n.t("pf_seller_link")}</Text>
          </TouchableOpacity>
        </ScrollView>

        <View style={styles.footer}>
          <TouchableOpacity style={styles.buttonContainer} onPress={handleSubmit} disabled={submitting} activeOpacity={0.8}>
            <LinearGradient colors={["#1976D2", "#42A5F5"]} style={styles.button} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}>
              {submitting ? (
                <>
                  <ActivityIndicator color="#FFF" />
                  <Text style={styles.buttonText}>{i18n.t("pf_submitting")}</Text>
                </>
              ) : (
                <>
                  <MaterialCommunityIcons name="send" size={20} color="#FFF" />
                  <Text style={styles.buttonText}>{i18n.t("pf_submit")}</Text>
                </>
              )}
            </LinearGradient>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </ScreenLayout>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  container: { padding: 16, paddingBottom: 130 },
  header: { alignItems: "center", marginBottom: 16 },
  headerTitle: { fontSize: 22, fontWeight: "bold", color: "#003366", marginTop: 12, textAlign: "center" },
  headerSubtitle: { fontSize: 14, color: "#6B7280", textAlign: "center", marginTop: 6, paddingHorizontal: 16 },
  infoBox: { flexDirection: "row", backgroundColor: "#E3F2FD", padding: 12, borderRadius: 10, gap: 8, marginBottom: 8 },
  infoText: { flex: 1, fontSize: 13, color: "#1976D2", lineHeight: 18 },
  stepTitle: { fontSize: 18, fontWeight: "bold", color: "#003366", marginTop: 24, marginBottom: 4 },
  label: { fontSize: 14, fontWeight: "600", color: "#003366", marginBottom: 8, marginTop: 12 },
  input: { backgroundColor: "#FFF", borderWidth: 1, borderColor: "#E5E7EB", borderRadius: 10, padding: 12, fontSize: 15, color: "#003366" },
  hint: { fontSize: 12, color: "#6B7280", marginTop: 6 },
  row: { flexDirection: "row", gap: 12, marginTop: 8 },
  half: { flex: 1 },
  radioGroup: { gap: 8 },
  radioOption: { flexDirection: "row", alignItems: "center", backgroundColor: "#FFF", padding: 12, borderRadius: 10, borderWidth: 1, borderColor: "#E5E7EB", gap: 10 },
  radioOptionActive: { backgroundColor: "#E3F2FD", borderColor: "#1976D2" },
  radioText: { fontSize: 14, color: "#003366", fontWeight: "500", flex: 1 },
  uploadButton: { borderRadius: 12, overflow: "hidden", borderWidth: 2, borderColor: "#E5E7EB", borderStyle: "dashed" },
  logoPreview: { width: "100%", height: 140 },
  uploadPlaceholder: { height: 120, justifyContent: "center", alignItems: "center", backgroundColor: "#F9FAFB" },
  uploadText: { fontSize: 14, color: "#6B7280", marginTop: 6 },
  categoryGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  categoryCard: { flexDirection: "row", alignItems: "center", backgroundColor: "#FFF", borderWidth: 1, borderColor: "#E5E7EB", borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, gap: 6 },
  categoryCardActive: { backgroundColor: "#E3F2FD", borderColor: "#1976D2" },
  categoryText: { fontSize: 13, color: "#6B7280", fontWeight: "500" },
  categoryTextActive: { color: "#1976D2", fontWeight: "bold" },
  documentButton: { flexDirection: "row", alignItems: "center", backgroundColor: "#FFF", padding: 14, borderRadius: 10, borderWidth: 1, borderColor: "#E5E7EB", gap: 12 },
  documentButtonText: { flex: 1, fontSize: 14, color: "#003366" },
  planCard: { backgroundColor: "#FFF", borderWidth: 1, borderColor: "#E5E7EB", borderRadius: 12, padding: 14, marginTop: 10 },
  planCardActive: { borderColor: "#1976D2", borderWidth: 2, backgroundColor: "#F5FAFF" },
  planHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  planName: { fontSize: 17, fontWeight: "bold", color: "#003366", flex: 1 },
  planPriceBox: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  planStrike: { fontSize: 13, color: "#9CA3AF", textDecorationLine: "line-through" },
  planPrice: { fontSize: 20, fontWeight: "bold", color: "#1976D2" },
  planPer: { fontSize: 12, color: "#6B7280" },
  planDesc: { fontSize: 13, color: "#4B5563", marginTop: 6, lineHeight: 18 },
  planLead: { fontSize: 13, color: "#1976D2", fontWeight: "600", marginTop: 4 },
  warningBox: { flexDirection: "row", backgroundColor: "#FFF8E1", padding: 12, borderRadius: 10, gap: 8, marginTop: 12 },
  warningText: { flex: 1, fontSize: 13, color: "#8A5300", lineHeight: 18 },
  conditionsBox: { flexDirection: "row", backgroundColor: "#E8F5E9", padding: 12, borderRadius: 10, gap: 8, marginTop: 20 },
  conditionsText: { flex: 1, fontSize: 12, color: "#2E7D32", lineHeight: 16 },
  sellerLink: { marginTop: 16, alignItems: "center", padding: 8 },
  sellerLinkText: { color: "#1976D2", fontSize: 14, fontWeight: "600", textAlign: "center" },
  footer: { position: "absolute", bottom: 0, left: 0, right: 0, backgroundColor: "#FFF", padding: 16, borderTopWidth: 1, borderTopColor: "#E5E7EB" },
  buttonContainer: { borderRadius: 12, overflow: "hidden", marginTop: 8, alignSelf: "stretch" },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 16, paddingHorizontal: 16 },
  buttonText: { fontSize: 16, fontWeight: "bold", color: "#FFF" },
  statusContainer: { padding: 24, alignItems: "center", paddingTop: 48 },
  statusTitle: { fontSize: 22, fontWeight: "bold", color: "#003366", marginTop: 16, textAlign: "center" },
  statusDesc: { fontSize: 15, color: "#4B5563", marginTop: 10, textAlign: "center", lineHeight: 22 },
  statusPlan: { fontSize: 14, color: "#1976D2", fontWeight: "600", marginTop: 12, textAlign: "center" },
});
