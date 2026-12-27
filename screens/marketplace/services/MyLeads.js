// Ancien (avant le 27.12.2026) : import React, { useEffect, useState } from "react";
import React, { useCallback, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import ScreenLayout from "../../../components/ScreenLayout";
import { auth } from "../../../config/firebase";
// Ancien (avant le 27.12.2026) : import { getLeadsByCustomer } from "../../../utils/marketplace";
import { getLeadsByCustomer, getReviewByLead } from "../../../utils/marketplace";
import i18n from "../../../utils/i18n";
// Ajout du 27.12.2026 (étape E) : délai de notation calculé comme la règle Firestore
import {
  canRateLead,
  daysUntilRating,
  ratingCountdownText,
  canEditReview, // 27.12.2026 : avis modifiable 7 jours
  getReviewEditDeadline,
} from "../../../utils/leadRating";

export default function MyLeads({ navigation }) {
  const user = auth.currentUser;
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // 27.12.2026 : avis déjà donnés, par lead (pour la règle des 7 jours)
  const [reviewsByLead, setReviewsByLead] = useState({});

  // Ancien (avant le 27.12.2026) : chargement une seule fois, à l'ouverture de l'écran
  // useEffect(() => {
  //   loadLeads();
  // }, []);
  // Nouveau : rechargement à chaque retour sur l'écran (par exemple après la notation), comme MesLeads
  useFocusEffect(
    useCallback(() => {
      loadLeads();
    }, [])
  );

  const getLocale = () => {
    if (i18n.locale === "he") return "he-IL";
    if (i18n.locale === "ru") return "ru-RU";
    if (i18n.locale === "en") return "en-US";
    return "fr-FR";
  };

  const loadLeads = async () => {
    setLoading(true);
    try {
      const data = await getLeadsByCustomer(user.uid);
      setLeads(data);
      // 27.12.2026 : charger l'avis de chaque lead déjà noté (date de création de l'avis)
      const ratedLeads = data.filter((l) => l.hasBeenRated);
      const entries = await Promise.all(
        ratedLeads.map(async (l) => [l.id, await getReviewByLead(l.id)])
      );
      setReviewsByLead(Object.fromEntries(entries));
    } catch (error) {
      console.error("Erreur loadLeads:", error);
    } finally {
      setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadLeads();
    setRefreshing(false);
  };

  // Ancienne version (avant le 27.12.2026), basée sur canRateAfter :
  // const canRate = (lead) => {
  //   if (!lead.canRateAfter) return false;
  //   const canRateDate = lead.canRateAfter.toDate
  //     ? lead.canRateAfter.toDate()
  //     : new Date(lead.canRateAfter);
  //   return new Date() >= canRateDate;
  // };
  // Nouvelle version : createdAt + 10 jours (comme la règle), jamais sur un lead bloqué
  const canRate = (lead) => canRateLead(lead);

  const formatDate = (timestamp) => {
    if (!timestamp) return "";
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    return date.toLocaleDateString(getLocale(), {
      day: "numeric",
      month: "long",
      year: "numeric"
    });
  };

  // Ancienne version (avant le 27.12.2026), basée sur canRateAfter :
  // const daysUntilCanRate = (lead) => {
  //   if (!lead.canRateAfter) return 0;
  //   const canRateDate = lead.canRateAfter.toDate
  //     ? lead.canRateAfter.toDate()
  //     : new Date(lead.canRateAfter);
  //   const now = new Date();
  //   const diff = canRateDate - now;
  //   const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
  //   if (days < 0) return 0;
  //   return days;
  // };
  const daysUntilCanRate = (lead) => daysUntilRating(lead);

  const getCategoryIcon = (category) => {
    if (category === "veterinaire") return "medical-bag";
    if (category === "toiletteur") return "content-cut";
    if (category === "dogwalker") return "walk";
    if (category === "educateur") return "school";
    if (category === "pension") return "home-heart";
    if (category === "transport") return "car";
    if (category === "photographe") return "camera";
    return "store";
  };

  // Ajout du 27.12.2026 : date limite de modification de l'avis (création + 7 jours)
  const formatEditDeadline = (review) => {
    const deadline = getReviewEditDeadline(review);
    if (!deadline) return "";
    return deadline.toLocaleString(getLocale(), {
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  // Ajout du 23.12.2026 (étape D) : demande non transmise au prestataire (bloquée par le serveur)
  const isBlockedLead = (lead) =>
    lead.status === "blocked" || lead.paymentStatus === "blocked";

  const getBlockedReasonText = (lead) => {
    if (lead.blockedReason === "daily_limit") return i18n.t("myl_reason_daily_limit");
    if (lead.blockedReason === "unverified_account") return i18n.t("myl_reason_unverified");
    return i18n.t("myl_reason_other");
  };

  if (loading) {
    return (
      <ScreenLayout title={i18n.t("my_requests")} navigation={navigation} showBack>
        <View style={styles.loading}>
          <ActivityIndicator size="large" color="#1976D2" />
          <Text style={styles.loadingText}>{i18n.t("loading")}...</Text>
        </View>
      </ScreenLayout>
    );
  }

  if (leads.length === 0) {
    return (
      <ScreenLayout title={i18n.t("my_requests")} navigation={navigation} showBack>
        <View style={styles.empty}>
          <MaterialCommunityIcons name="clipboard-text-outline" size={80} color="#9CA3AF" />
          <Text style={styles.emptyTitle}>{i18n.t("no_requests")}</Text>
          <Text style={styles.emptyText}>{i18n.t("no_provider_contacted_yet")}</Text>
          <TouchableOpacity
            style={styles.emptyButton}
            onPress={() => navigation.navigate("ServicesHome")}
          >
            <Text style={styles.emptyButtonText}>{i18n.t("discover_services")}</Text>
          </TouchableOpacity>
        </View>
      </ScreenLayout>
    );
  }

  return (
    <ScreenLayout title={i18n.t("my_requests")} navigation={navigation} showBack>
      <ScrollView 
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        }
      >
        
        <View style={styles.infoBox}>
          <MaterialCommunityIcons name="information" size={20} color="#1976D2" />
          <Text style={styles.infoText}>{i18n.t("can_rate_after_10_days")}</Text>
        </View>

        <View style={styles.leadsList}>
          {leads.map((lead) => {
            const blocked = isBlockedLead(lead);
            // 27.12.2026 : avis du lead (chargé avec la liste) ; modifiable 7 jours après sa création
            const review = reviewsByLead[lead.id] || null;
            const reviewEditable = !!lead.hasBeenRated && canEditReview(review);
            return (
            <View key={lead.id} style={styles.leadCard}>

              <View style={styles.leadHeader}>
                <View style={styles.leadIcon}>
                  <MaterialCommunityIcons
                    // Ancien (23.12.2026) : name={getCategoryIcon(lead.category)}
                    name={getCategoryIcon(lead.serviceCategory || lead.category)}
                    size={24}
                    color="#1976D2"
                  />
                </View>
                <View style={styles.leadInfo}>
                  <Text style={styles.leadName}>{lead.providerName}</Text>
                  <Text style={styles.leadDate}>{formatDate(lead.createdAt)}</Text>
                </View>
                {blocked && (
                  <View style={styles.notSentBadge}>
                    <MaterialCommunityIcons name="close-circle-outline" size={14} color="#B91C1C" />
                    <Text style={styles.notSentText}>{i18n.t("myl_not_sent")}</Text>
                  </View>
                )}
                {!blocked && lead.hasBeenRated && (
                  <View style={styles.ratedBadge}>
                    <MaterialCommunityIcons name="star" size={14} color="#FFD700" />
                    <Text style={styles.ratedText}>{i18n.t("rated")}</Text>
                  </View>
                )}
              </View>

              <Text style={styles.leadMessage} numberOfLines={2}>{lead.message}</Text>

              {blocked && (
                <View style={styles.notSentBox}>
                  <MaterialCommunityIcons name="information-outline" size={16} color="#B91C1C" />
                  <Text style={styles.notSentReason}>{getBlockedReasonText(lead)}</Text>
                </View>
              )}

              {/* Ancien (23.12.2026) : {canRate(lead) && ( — sans exclure les demandes non transmises */}
              {/* Ancien (27.12.2026, avant la règle des 7 jours) : {!blocked && canRate(lead) && ( */}
              {!blocked && canRate(lead) && (!lead.hasBeenRated || reviewEditable) && (
                <TouchableOpacity
                  style={styles.rateButton}
                  onPress={() => navigation.navigate("RateService", { lead: lead })}
                  activeOpacity={0.8}
                >
                  <LinearGradient
                    colors={lead.hasBeenRated ? ["#6B7280", "#9CA3AF"] : ["#FFD700", "#FFC107"]}
                    style={styles.rateGradient}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                  >
                    <MaterialCommunityIcons 
                      name={lead.hasBeenRated ? "pencil" : "star"} 
                      size={18} 
                      color={lead.hasBeenRated ? "#FFF" : "#003366"} 
                    />
                    <Text style={[styles.rateButtonText, lead.hasBeenRated && styles.rateButtonTextWhite]}>
                      {lead.hasBeenRated ? i18n.t("edit_my_rating") : i18n.t("rate_this_provider")}
                    </Text>
                  </LinearGradient>
                </TouchableOpacity>
              )}

              {/* Ajout du 27.12.2026 : avis modifiable 7 jours, puis définitif */}
              {!blocked && lead.hasBeenRated && reviewEditable && (
                <Text style={styles.editableUntilText}>
                  {i18n.t("rs_editable_until", { date: formatEditDeadline(review) })}
                </Text>
              )}
              {!blocked && lead.hasBeenRated && !reviewEditable && (
                <View style={styles.finalBox}>
                  <MaterialCommunityIcons name="lock-outline" size={16} color="#6B7280" />
                  <Text style={styles.waitingText}>
                    {i18n.t("rs_rating_final")}
                    {review && review.rating ? ` : ${review.rating}/5` : ""}
                  </Text>
                </View>
              )}

              {/* Ancien (23.12.2026) : {!canRate(lead) && ( */}
              {!blocked && !canRate(lead) && (
                <View style={styles.waitingBox}>
                  <MaterialCommunityIcons name="clock-outline" size={16} color="#6B7280" />
                  {/* Ancien texte (avant le 27.12.2026), assemblé morceau par morceau :
                  <Text style={styles.waitingText}>
                    {i18n.t("can_rate_in")} {daysUntilCanRate(lead)} {daysUntilCanRate(lead) > 1 ? i18n.t("days") : i18n.t("day")}
                  </Text> */}
                  <Text style={styles.waitingText}>
                    {ratingCountdownText(daysUntilCanRate(lead))}
                  </Text>
                </View>
              )}

            </View>
            );
          })}
          {/* Ancien (23.12.2026) : la liste se terminait par ))} (map sans variable « blocked ») */}
        </View>

      </ScrollView>
    </ScreenLayout>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
    paddingBottom: 100,
  },
  loading: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: "#6B7280",
  },
  empty: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 40,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#003366",
    marginTop: 16,
    marginBottom: 8,
  },
  emptyText: {
    fontSize: 14,
    color: "#6B7280",
    textAlign: "center",
    marginBottom: 24,
  },
  emptyButton: {
    backgroundColor: "#1976D2",
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 10,
  },
  emptyButtonText: {
    color: "#FFF",
    fontSize: 15,
    fontWeight: "bold",
  },
  infoBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E3F2FD",
    padding: 12,
    borderRadius: 10,
    marginBottom: 20,
  },
  infoText: {
    flex: 1,
    fontSize: 13,
    color: "#1976D2",
    marginLeft: 10,
  },
  leadsList: {
    gap: 16,
  },
  leadCard: {
    backgroundColor: "#FFF",
    borderRadius: 16,
    padding: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
    marginBottom: 16,
  },
  leadHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
  },
  leadIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "#E3F2FD",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  leadInfo: {
    flex: 1,
  },
  leadName: {
    fontSize: 16,
    fontWeight: "bold",
    color: "#003366",
    marginBottom: 2,
  },
  leadDate: {
    fontSize: 13,
    color: "#6B7280",
  },
  ratedBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFF9E6",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  ratedText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#B8860B",
    marginLeft: 4,
  },
  leadMessage: {
    fontSize: 14,
    color: "#6B7280",
    lineHeight: 20,
    marginBottom: 16,
  },
  rateButton: {
    borderRadius: 10,
    overflow: "hidden",
  },
  rateGradient: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
  },
  rateButtonText: {
    fontSize: 14,
    fontWeight: "bold",
    color: "#003366",
    marginLeft: 8,
  },
  rateButtonTextWhite: {
    color: "#FFF",
  },
  waitingBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F3F4F6",
    paddingVertical: 12,
    borderRadius: 10,
  },
  waitingText: {
    fontSize: 13,
    color: "#6B7280",
    marginLeft: 8,
  },
  // ===== Ajouts du 27.12.2026 : avis modifiable 7 jours, puis définitif =====
  editableUntilText: {
    fontSize: 12,
    color: "#6B7280",
    textAlign: "center",
    marginTop: 6,
  },
  finalBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F3F4F6",
    paddingVertical: 12,
    borderRadius: 10,
  },
  // ===== Ajouts du 23.12.2026 : demande non transmise =====
  notSentBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF2F2",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    gap: 4,
  },
  notSentText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#B91C1C",
  },
  notSentBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    gap: 8,
  },
  notSentReason: {
    flex: 1,
    fontSize: 13,
    color: "#B91C1C",
  },
});