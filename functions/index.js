const functions = require("firebase-functions");
const admin = require("firebase-admin");
const nodemailer = require("nodemailer");
const twilio = require("twilio");
const axios = require("axios");
const crypto = require("crypto");

admin.initializeApp();

// ========================================
// CONFIGURATION AVEC .ENV
// ========================================
const gmailEmail = process.env.GMAIL_EMAIL;
const gmailPassword = process.env.GMAIL_PASSWORD;
const twilioSid = process.env.TWILIO_ACCOUNT_SID;
const twilioToken = process.env.TWILIO_AUTH_TOKEN;
const twilioFrom = process.env.TWILIO_FROM_NUMBER;
const adminPhone = process.env.ADMIN_PHONE;

// CONFIGURATION EMAIL
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: gmailEmail,
    pass: gmailPassword,
  },
});

// CONFIGURATION TWILIO
const client = twilioSid && twilioToken ? new twilio(twilioSid, twilioToken) : null;

exports.findNearbyParks = functions
  .runWith({ secrets: ["GOOGLE_MAPS_API_KEY"] })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError("unauthenticated", "Sign in to search nearby parks.");
    }

    const latitude = data?.latitude;
    const longitude = data?.longitude;
    const radiusMeters = data?.radiusMeters;
    const allowedRadii = [1000, 2000, 5000, 10000];

    if (
      !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      !allowedRadii.includes(radiusMeters)
    ) {
      throw new functions.https.HttpsError("invalid-argument", "Invalid location or search radius.");
    }

    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) {
      throw new functions.https.HttpsError("failed-precondition", "Google Places is not configured.");
    }

    try {
      const response = await axios.post(
        "https://places.googleapis.com/v1/places:searchNearby",
        {
          includedTypes: [
            "park",
            "dog_park",
            "city_park",
            "state_park",
            "national_park",
            "garden",
            "botanical_garden",
            "picnic_ground",
          ],
          maxResultCount: 20,
          rankPreference: "DISTANCE",
          locationRestriction: {
            circle: {
              center: { latitude, longitude },
              radius: radiusMeters,
            },
          },
          languageCode: ["fr", "en", "he", "ru"].includes(data?.languageCode)
            ? data.languageCode
            : "fr",
        },
        {
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": apiKey,
            "X-Goog-FieldMask": "places.id,places.displayName,places.location,places.googleMapsUri",
          },
          timeout: 15000,
        }
      );

      return (response.data.places || [])
        .filter((place) => place.id && place.location && place.displayName?.text)
        .map((place) => ({
          id: place.id,
          name: place.displayName.text,
          latitude: place.location.latitude,
          longitude: place.location.longitude,
          mapsUrl: place.googleMapsUri || `https://www.google.com/maps/search/?api=1&query_place_id=${place.id}`,
        }));
    } catch (error) {
      console.error("Google Places nearby search failed:", error.response?.data || error.message);
      throw new functions.https.HttpsError("unavailable", "Nearby parks could not be loaded.");
    }
  });

const maskPhoneNumber = (phoneNumber) => {
  if (typeof phoneNumber !== "string") return "<invalid>";
  const prefixLength = Math.max(1, phoneNumber.length - 7);
  return `${phoneNumber.slice(0, prefixLength)}***${phoneNumber.slice(-4)}`;
};

const normalizePhoneNumber = (phoneNumber) => {
  if (typeof phoneNumber !== "string" || !/^\+[1-9]\d{7,14}$/.test(phoneNumber)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid phone number");
  }
  return phoneNumber;
};

const getOtpDocumentId = (phoneNumber) =>
  crypto.createHash("sha256").update(phoneNumber).digest("hex");

const hashOtp = (phoneNumber, code) =>
  crypto.createHmac("sha256", twilioToken).update(`${phoneNumber}:${code}`).digest("hex");

exports.sendOTP = functions.https.onCall(async (data) => {
  const receivedPhoneNumber = data?.phoneNumber;
  const phoneNumber = normalizePhoneNumber(receivedPhoneNumber);
  console.info("OTP phone format", {
    receivedMasked: maskPhoneNumber(receivedPhoneNumber),
    validatedE164Masked: maskPhoneNumber(phoneNumber),
    unchanged: receivedPhoneNumber === phoneNumber,
  });
  const purpose = data?.purpose;
  const userType = data?.userType;
  const providerType = data?.providerType;

  if (!client || !twilioFrom || !twilioFrom.startsWith("whatsapp:")) {
    throw new functions.https.HttpsError("failed-precondition", "WhatsApp is not configured");
  }
  if (purpose !== "signup" && purpose !== "signin") {
    throw new functions.https.HttpsError("invalid-argument", "Invalid OTP purpose");
  }
  if (purpose === "signup" && !["particulier", "professionnel"].includes(userType)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid user type");
  }
  if (purpose === "signup" && userType === "professionnel" && !["prestataire", "vendeur"].includes(providerType)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid provider type");
  }

  const db = admin.firestore();
  const otpRef = db.collection("phone_otp_requests").doc(getOtpDocumentId(phoneNumber));
  const rateLimitRef = db.collection("phone_otp_rate_limits").doc(getOtpDocumentId(phoneNumber));
  const now = Date.now();
  let sendCount = 1;

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(rateLimitRef);
    const existing = snapshot.exists ? snapshot.data() : {};
    const cooldownUntil = existing.cooldownUntil?.toMillis?.() || 0;
    const windowStartedAt = existing.windowStartedAt?.toMillis?.() || 0;

    if (cooldownUntil > now) {
      throw new functions.https.HttpsError("resource-exhausted", "Please wait before requesting another code");
    }

    sendCount = windowStartedAt > now - 60 * 60 * 1000 ? existing.sendCount || 0 : 0;
    if (sendCount >= 5) {
      throw new functions.https.HttpsError("resource-exhausted", "Too many OTP requests");
    }
    sendCount += 1;

    transaction.set(otpRef, {
      purpose,
      userType: userType || null,
      providerType: providerType || null,
      status: "sending",
      codeHash: null,
      attempts: 0,
      expiresAt: admin.firestore.Timestamp.fromMillis(now + 5 * 60 * 1000),
    });
    transaction.set(rateLimitRef, {
      sendCount,
      windowStartedAt: admin.firestore.Timestamp.fromMillis(
        windowStartedAt > now - 60 * 60 * 1000 ? windowStartedAt : now
      ),
      cooldownUntil: admin.firestore.Timestamp.fromMillis(now + 60 * 1000),
      cleanupAt: admin.firestore.Timestamp.fromMillis(now + 24 * 60 * 60 * 1000),
    });
  });

  const code = crypto.randomInt(0, 1000000).toString().padStart(6, "0");
  console.info("OTP generated", {
    phoneMasked: maskPhoneNumber(phoneNumber),
    codeLength: code.length,
    sixDigitFormat: /^\d{6}$/.test(code),
  });
  try {
    await client.messages.create({
      from: twilioFrom,
      to: `whatsapp:${phoneNumber}`,
      body: `Votre code CupiDog est ${code}. Il expire dans 5 minutes. Ne le partagez avec personne.`,
    });

    const codeHash = hashOtp(phoneNumber, code);
    await otpRef.update({
      status: "sent",
      codeHash,
      expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 5 * 60 * 1000),
    });
    console.info("OTP hash stored", {
      phoneMasked: maskPhoneNumber(phoneNumber),
      hashStored: true,
      hashLength: codeHash.length,
    });
    return { success: true };
  } catch (error) {
    await otpRef.update({ status: "send_failed", codeHash: null });
    console.error("WhatsApp OTP delivery failed:", error.message);
    throw new functions.https.HttpsError("unavailable", "Unable to send WhatsApp code");
  }
});

exports.verifyOTP = functions.https.onCall(async (data) => {
  const receivedPhoneNumber = data?.phoneNumber;
  const phoneNumber = normalizePhoneNumber(receivedPhoneNumber);
  const code = data?.code;
  console.info("OTP verification input", {
    receivedMasked: maskPhoneNumber(receivedPhoneNumber),
    validatedE164Masked: maskPhoneNumber(phoneNumber),
    unchanged: receivedPhoneNumber === phoneNumber,
    codeLength: typeof code === "string" ? code.length : null,
  });
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid verification code");
  }

  const db = admin.firestore();
  const otpRef = db.collection("phone_otp_requests").doc(getOtpDocumentId(phoneNumber));
  const verification = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(otpRef);
    if (!snapshot.exists) return { valid: false };

    const otp = snapshot.data();
    if (otp.status !== "sent" || otp.expiresAt.toMillis() <= Date.now()) {
      transaction.update(otpRef, { status: "expired", codeHash: null });
      return { valid: false };
    }

    const expectedHash = Buffer.from(otp.codeHash, "hex");
    const submittedHash = Buffer.from(hashOtp(phoneNumber, code), "hex");
    const hashMatches = expectedHash.length === submittedHash.length &&
      crypto.timingSafeEqual(expectedHash, submittedHash);
    console.info("OTP hash comparison", {
      phoneMasked: maskPhoneNumber(phoneNumber),
      status: otp.status,
      storedHashPresent: typeof otp.codeHash === "string",
      storedHashLength: expectedHash.length,
      calculatedHashLength: submittedHash.length,
      hashMatches,
      expiresAt: otp.expiresAt?.toDate?.().toISOString() || null,
    });
    if (!hashMatches) {
      const attempts = (otp.attempts || 0) + 1;
      if (attempts >= 5) {
        transaction.update(otpRef, { attempts, status: "locked", codeHash: null });
      } else {
        transaction.update(otpRef, { attempts });
      }
      return { valid: false };
    }

    transaction.update(otpRef, { status: "used", codeHash: null });
    return {
      valid: true,
      purpose: otp.purpose,
      userType: otp.userType,
      providerType: otp.providerType,
    };
  });

  if (!verification.valid) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid or expired verification code");
  }

  let userRecord;
  let createdNewUser = false;
  try {
    userRecord = await admin.auth().getUserByPhoneNumber(phoneNumber);
  } catch (error) {
    if (error.code !== "auth/user-not-found" || verification.purpose !== "signup") {
      throw new functions.https.HttpsError("not-found", "No account exists for this phone number");
    }
    userRecord = await admin.auth().createUser({ phoneNumber });
    createdNewUser = true;
  }

  const profileRef = db.collection("profiles").doc(userRecord.uid);
  const profileSnapshot = await profileRef.get();
  if (verification.purpose === "signup" && profileSnapshot.exists) {
    throw new functions.https.HttpsError("already-exists", "An account already exists for this phone number");
  }

  if (!profileSnapshot.exists) {
    let userType = verification.userType || userRecord.customClaims?.userType;
    let providerType = verification.providerType || userRecord.customClaims?.providerType;

    if (verification.purpose === "signin") {
      const professionalSnapshot = await db.collection("professional_accounts").doc(userRecord.uid).get();
      if (professionalSnapshot.exists) {
        const activityType = professionalSnapshot.data().activityType;
        userType = "professionnel";
        providerType = activityType === "seller" || activityType === "vendeur"
          ? "vendeur"
          : "prestataire";
      }
    }

    if (userType !== "professionnel") {
      userType = "particulier";
      providerType = null;
    }

    const profileData = {
      uid: userRecord.uid,
      phone: phoneNumber,
      email: userRecord.email || "",
      createdAt: userRecord.metadata?.creationTime
        ? admin.firestore.Timestamp.fromDate(new Date(userRecord.metadata.creationTime))
        : admin.firestore.FieldValue.serverTimestamp(),
      authProvider: "phone",
      userType,
      ...(userType === "professionnel" && {
        providerType,
        providerStatus: "pending",
        subscription: "none",
      }),
      name: userRecord.displayName || "",
      displayName: userRecord.displayName || "",
      photoUrl: userRecord.photoURL || null,
      city: "",
      bio: "",
      hideProfile: false,
      nomadMode: true,
      emailVerified: false,
      phoneVerified: true,
      onboardingCompleted: false,
      purpose: "",
      gender: "",
      abonnement: "gratuit",
    };

    try {
      await profileRef.create(profileData);
    } catch (error) {
      if (createdNewUser) {
        await admin.auth().deleteUser(userRecord.uid).catch(() => {});
      }
      throw new functions.https.HttpsError("internal", "Unable to create user profile");
    }
  }

  const customToken = await admin.auth().createCustomToken(userRecord.uid);
  return { customToken };
});

const resolveTranzilaToken = (tranzilaData) => {
  const payload = tranzilaData || {};
  const candidates = [
    payload.Token,
    payload.token,
    payload.TranzilaToken,
    payload.tranzilaToken,
    payload.TokenId,
    payload.tokenId,
    payload.TokenID,
    payload.tokenID,
    payload.ConfirmationCode,
    payload.Confirmationcode,
  ];

  return candidates.find((value) => typeof value === "string" && value.trim().length > 0) || null;
};

// ========================================
// FUNCTION 1 : Nouveau compte professionnel créé
// (Alerte Admin + Email de Bienvenue Client)
// ========================================
// Libellé d'une offre pour les e-mails (Découverte incluse)
function proPlanLabel(plan) {
  const p = String(plan || "").toLowerCase();
  if (p === "pro") return "PRO (159₪/mois)";
  if (p === "pro+" || p === "pro_plus") return "PRO+ (299₪/mois)";
  if (p === "decouverte") return "Découverte (0₪/mois, 65₪ par lead)";
  return null;
}

// E-mail (et WhatsApp) à l'admin pour un nouveau compte pro. Textes échappés (04.12.2026).
async function notifyAdminNewProAccount(userId, data) {
  const companyName = cleanText(data.companyName || "Inconnu", 120);
  const clientEmail = data.email || data.userEmail || "";
  const status = data.status || "awaiting_token";
  const autoApproved = data.autoApproved === true && status === "approved";
  const requested = proPlanLabel(data.requestedPlan || data.subscriptionPlan);
  const title = autoApproved
    ? "Nouveau compte professionnel (activé automatiquement)"
    : (data.reviewReason === "veterinarian" ? "Nouveau compte professionnel à valider (vétérinaire)" : "Nouveau compte professionnel à valider");

  // Justificatif (19.12.2026) : seulement « reçu / absent » — jamais le lien ni le fichier dans l'e-mail
  const hasDocument = Boolean(data.teoudatOsek || data.legalDocumentUrl);
  const isVet = data.serviceCategory === "veterinaire";
  const documentLine = hasDocument ? "reçu" : (isVet ? "absent (obligatoire pour un vétérinaire)" : "absent");

  // Lien vers le tableau de bord (page Comptes PRO), au lieu de la console Firebase (19.12.2026)
  const dashboardUrl = String(process.env.ADMIN_DASHBOARD_URL || "").trim().replace(/\/+$/, "");
  const reviewHtml = dashboardUrl
    ? `<p><strong>👉 Valider ou refuser dans le tableau de bord :</strong>
         <a href="${escapeHtml(dashboardUrl)}/?tab=comptes-pro">page Comptes PRO</a></p>`
    : "<p><strong>👉 Valider ou refuser dans le tableau de bord :</strong> Tableau de bord → Comptes PRO</p>";

  const html = `
    <h2>${escapeHtml(title)}</h2>
    <p><strong>Type :</strong> ${data.activityType === "service_provider" ? "Prestataire de services" : "Vendeur de produits"}</p>
    <p><strong>Entreprise :</strong> ${escapeHtml(companyName)}</p>
    <p><strong>Email :</strong> ${escapeHtml(clientEmail || "Non renseigné")}</p>
    <p><strong>Téléphone :</strong> ${escapeHtml(data.phone || "Non renseigné")}</p>
    ${data.serviceCategory ? `<p><strong>Catégorie :</strong> ${escapeHtml(data.serviceCategory)}</p>` : ""}
    ${requested ? `<p><strong>Offre demandée :</strong> ${escapeHtml(requested)} — offre appliquée : Découverte tant que le premier mois n'est pas payé</p>` : ""}
    <p><strong>Adresse :</strong> ${escapeHtml(data.address?.street || "")}, ${escapeHtml(data.address?.city || "")}</p>
    <p><strong>Justificatif :</strong> ${escapeHtml(documentLine)}</p>
    <p><strong>Statut :</strong> ${escapeHtml(status)}</p>
    <hr>
    ${autoApproved
      ? "<p>Aucune action nécessaire : le compte a été activé par le serveur.</p>"
      : reviewHtml}
    ${/* Ancien texte (avant le 19.12.2026) : « Firebase Console → professional_accounts → {uid},
         change status: "pending" en status: "approved" » */ ""}
    <hr>
    <p><em>Email envoyé automatiquement par CupiDog</em></p>
  `;

  const promises = [transporter.sendMail({
    from: "CupiDog <" + gmailEmail + ">",
    to: gmailEmail,
    subject: `🔔 ${title} - ${companyName}`,
    html,
  })];

  if (client && twilioFrom && adminPhone) {
    promises.push(client.messages.create({
      from: twilioFrom,
      to: adminPhone,
      body: cleanText(`🐾 CupiDog : ${title} : ${companyName} — justificatif ${hasDocument ? "reçu" : "absent"}`, 300),
    }));
  }
  await Promise.all(promises);
}

// Correction du 04.12.2026 : textes échappés, offre Découverte, statut (activé automatiquement / à valider).
// L'e-mail de bienvenue « dossier en cours de révision » n'est envoyé que si le compte n'est pas déjà
// activé ; l'e-mail « compte activé » est envoyé par onProfessionalAccountWrite.
exports.onNewProfessionalAccount = functions.firestore
  .document("professional_accounts/{userId}")
  .onCreate(async (snap, context) => {
    const data = snap.data() || {};
    const userId = context.params.userId;
    const companyName = cleanText(data.companyName || "", 120);
    const clientEmail = data.email || data.userEmail || "";

    try {
      await notifyAdminNewProAccount(userId, data);

      if (data.status !== "approved" && clientEmail && EMAIL_REGEX.test(String(clientEmail).trim())) {
        await transporter.sendMail({
          from: "CupiDog <" + gmailEmail + ">",
          to: String(clientEmail).trim(),
          subject: `Bienvenue chez CupiDog, ${companyName || "professionnel"} ! 🐾`,
          html: `
            <div style="font-family: sans-serif; line-height: 1.6;">
              <h1 style="color: #FF6B6B;">Bienvenue dans l'aventure CupiDog !</h1>
              <p>Bonjour <strong>${escapeHtml(companyName)}</strong>,</p>
              <p>Merci pour votre inscription en tant que professionnel. Votre dossier est actuellement en cours de révision par notre équipe.</p>
              <p><strong>Prochaine étape :</strong> Une fois votre profil validé, vous recevrez une notification et vous pourrez commencer à proposer vos services ou produits sur l'application.</p>
              <br>
              <p>À très vite,</p>
              <p>L'équipe CupiDog 🐾</p>
            </div>
          `,
        });
      }
      console.log(`✅ Notifications nouveau compte pro envoyées (${userId.slice(0, 4)}…)`);
      return null;
    } catch (error) {
      console.error("❌ Erreur lors des notifications :", error.message);
      return null;
    }
  });

// ========================================
// FUNCTION 2 : Notification nouveau message
// ========================================
exports.sendMessageNotification = functions.firestore
  .document('conversations/{conversationId}/messages/{messageId}')
  .onCreate(async (snap, context) => {
    try {
      const messageData = snap.data();
      const senderId = messageData.senderId;
      const messageText = messageData.text;
      const conversationId = context.params.conversationId;

      const conversationDoc = await admin.firestore().collection('conversations').doc(conversationId).get();
      if (!conversationDoc.exists) return null;

      const conversationData = conversationDoc.data();
      const recipientId = conversationData.participants.find(id => id !== senderId);
      if (!recipientId) return null;

      const userDoc = await admin.firestore().collection('users').doc(recipientId).get();
      const pushToken = userDoc.data()?.pushToken;
      if (!pushToken) return null;

      const dogName = conversationData.dogName || 'CupiDog';
      const profilesRef = admin.firestore().collection('profiles');
      const profileQuery = await profilesRef.where('uid', '==', senderId).get();
      const senderName = profileQuery.empty ? "Quelqu'un" : profileQuery.docs[0].data().name;

      await admin.messaging().send({
        token: pushToken,
        notification: {
          title: `${senderName} - ${dogName}`,
          body: messageText.substring(0, 100),
        },
        data: { type: 'message', conversationId, senderId },
      });

      console.log('✅ Notification message envoyée !');
      return null;
    } catch (error) {
      console.error('❌ Erreur notification message:', error);
      return null;
    }
  });

// ========================================
// FUNCTION 3 : Notification nouveau like
// ========================================
exports.sendLikeNotification = functions.firestore
  .document('likes/{likeId}')
  .onCreate(async (snap, context) => {
    try {
      const likeData = snap.data();
      const { fromUserId, toOwnerId, toDogId } = likeData;

      const ownerDoc = await admin.firestore().collection('users').doc(toOwnerId).get();
      const pushToken = ownerDoc.data()?.pushToken;
      if (!pushToken) return null;

      const profileQuery = await admin.firestore().collection('profiles').where('uid', '==', fromUserId).get();
      const userName = profileQuery.empty ? "Quelqu'un" : profileQuery.docs[0].data().name;

      const dogDoc = await admin.firestore().collection('users').doc(toOwnerId).collection('dogs').doc(toDogId).get();
      const dogName = dogDoc.data()?.dogName || 'ton chien';

      await admin.messaging().send({
        token: pushToken,
        notification: {
          title: '❤️ Nouveau like!',
          body: `${userName} a liké ${dogName}`,
        },
        data: { type: 'like', fromUserId, dogId: toDogId },
      });

      console.log('✅ Notification like envoyée !');
      return null;
    } catch (error) {
      console.error('❌ Erreur notification like:', error);
      return null;
    }
  });

// ========================================
// FUNCTION 4 : Notification nouveau match
// ========================================
exports.sendMatchNotification = functions.firestore
  .document('matches/{matchId}')
  .onCreate(async (snap, context) => {
    try {
      const { userA, userB } = snap.data();

      const [u1, u2] = await Promise.all([
        admin.firestore().collection('users').doc(userA).get(),
        admin.firestore().collection('users').doc(userB).get()
      ]);

      const profiles = admin.firestore().collection('profiles');
      const [p1, p2] = await Promise.all([
        profiles.where('uid', '==', userA).get(),
        profiles.where('uid', '==', userB).get()
      ]);

      const name1 = p1.empty ? "Quelqu'un" : p1.docs[0].data().name;
      const name2 = p2.empty ? "Quelqu'un" : p2.docs[0].data().name;

      const sends = [];
      if (u1.data()?.pushToken) {
        sends.push(admin.messaging().send({
          token: u1.data().pushToken,
          notification: { title: '🎉 Match!', body: `Vous avez matché avec ${name2}!` },
          data: { type: 'match', matchId: context.params.matchId, otherUserId: userB }
        }));
      }
      if (u2.data()?.pushToken) {
        sends.push(admin.messaging().send({
          token: u2.data().pushToken,
          notification: { title: '🎉 Match!', body: `Vous avez matché avec ${name1}!` },
          data: { type: 'match', matchId: context.params.matchId, otherUserId: userA }
        }));
      }

      await Promise.all(sends);
      console.log('✅ Notifications match envoyées !');
      return null;
    } catch (error) {
      console.error('❌ Erreur notification match:', error);
      return null;
    }
  });

// ========================================
// FUNCTION 5 : Enregistrement de token CB pro
// ========================================
exports.registerProTranzilaToken = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required");
  }

  const { cardNumber, expiryDate, cvv, cardHolder } = data || {};

  if (!cardNumber || !expiryDate || !cvv) {
    throw new functions.https.HttpsError("invalid-argument", "Missing payment fields");
  }

  const tranzilaPrivateKey = process.env.TRANZILA_PRIVATE_KEY;
  const ccno = cardNumber.replace(/\s/g, "");
  const expdate = expiryDate.replace("/", "");
  const params = new URLSearchParams({
    supplier: "cupidog",
    TranzilaTK: "cupidogtok",
    apikey: tranzilaPrivateKey,
    sum: "0",
    currency: "1",
    ccno,
    expdate,
    mycvv: cvv,
    cred_type: "1",
    tranmode: "V",
    response_return_format: "json",
    card_holder: cardHolder || "",
  });

  let tranzilaData;
  if (process.env.TRANZILA_TEST_MODE === "true") {
    console.log("⚠️ TRANZILA_TEST_MODE actif — tokenisation de carte simulée");
    tranzilaData = { Response: "000", ConfirmationCode: "TEST-TOKEN-" + Date.now(), Token: "TEST_TOKEN_" + Date.now() };
  } else {
    try {
      const response = await axios.post(
        "https://secure5.tranzila.com/cgi-bin/tranzila71u.cgi",
        params.toString(),
        { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
      );
      tranzilaData = typeof response.data === "string"
        ? Object.fromEntries(new URLSearchParams(response.data))
        : response.data;
    } catch (err) {
      console.error("Tranzila token registration error:", err.message);
      throw new functions.https.HttpsError("unavailable", "Payment gateway unreachable");
    }
  }

  const responseCode = tranzilaData.Response || tranzilaData.response;
  if (responseCode !== "000") {
    throw new functions.https.HttpsError("aborted", `payment_declined:${responseCode}`);
  }

  const token = resolveTranzilaToken(tranzilaData);
  if (!token) {
    throw new functions.https.HttpsError("internal", "No token returned by Tranzila");
  }

  const db = admin.firestore();
  await db.collection("professional_accounts").doc(context.auth.uid).set({
    tranzilaToken: token,
    cardOnFile: true,
    cardLastFourDigits: ccno.slice(-4),
    tokenRegisteredAt: admin.firestore.FieldValue.serverTimestamp(),
    status: "pending",
  }, { merge: true });

  return { success: true, token };
});

// ========================================
// OUTILS COMMUNS : échappement, masquage, alertes admin
// ========================================
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Texte brut sûr (WhatsApp, push) : sans caractères de contrôle, longueur limitée
function cleanText(value, maxLength = 200) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

const EMAIL_REGEX = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

// Numéro au format +XXXXXXXX (8 à 15 chiffres), sinon null
function normalizePhone(raw) {
  let phone = String(raw || "").replace(/[\s\-().]/g, "");
  if (!phone) return null;
  if (!phone.startsWith("+")) phone = "+972" + phone.replace(/^0/, "");
  phone = phone.replace(/^\+9720/, "+972");
  return /^\+\d{8,15}$/.test(phone) ? phone : null;
}

function maskPhone(phone) {
  const p = String(phone || "");
  return p.length > 6 ? `${p.slice(0, 6)}•••${p.slice(-2)}` : "•••";
}

const roundMoney = (n) => Math.round(Number(n) * 100) / 100;

// E-mail d'alerte à l'admin (jamais de coordonnées client dans "lines")
async function sendAdminAlert(subject, lines) {
  if (!gmailEmail) return;
  try {
    await transporter.sendMail({
      from: "CupiDog <" + gmailEmail + ">",
      to: gmailEmail,
      subject,
      html: `<div style="font-family:sans-serif;line-height:1.6;">${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}</div>`,
    });
  } catch (err) {
    console.error("Erreur envoi alerte admin:", err.message);
  }
}

// ========================================
// TABLES DES PRIX (abonnements et boosts) — source officielle, côté serveur
// ========================================
const SUBSCRIPTION_PLANS = {
  vente: 99,
  saillie: 149,
  essentiel: 249,
  premium: 399,
  pro: 159,
  pro_plus: 299,
};
const PLAN_ALIASES = { "pro+": "pro_plus" };

const BOOSTS = {
  boost_3days: { price: 59, days: 3 },
  boost_7days: { price: 99, days: 7 },
  boost_stud: { price: 99, priceSubscribed: 49, days: 7 },
  boost_sale: { price: 69, priceSubscribed: 39, days: 7 },
};
// Abonnements donnant droit au tarif boost réduit (même liste que Abonnements.js hasSubscription)
const BOOST_SUBSCRIBER_PLANS = ["essentiel", "premium", "pro", "pro_plus", "freemium"];

// Ancienne version de l'app : elle envoie le libellé traduit du boost dans "plan".
// Ces libellés viennent de locales/{fr,en,he,ru}.js (boost_3days, boost_7days, "Boost " + stud / sale).
const LEGACY_BOOST_LABELS = {
  "Boost 3 jours": "boost_3days",
  "3-day Boost": "boost_3days",
  "בוסט 3 ימים": "boost_3days",
  "Буст на 3 дня": "boost_3days",
  "Boost 7 jours": "boost_7days",
  "7-day Boost": "boost_7days",
  "בוסט 7 ימים": "boost_7days",
  "Буст на 7 дней": "boost_7days",
  "Boost Saillie": "boost_stud",
  "Boost Stud": "boost_stud",
  "Boost הרבעה": "boost_stud",
  "Boost Вязка": "boost_stud",
  "Boost Vente": "boost_sale",
  "Boost Sale": "boost_sale",
  "Boost מכירה": "boost_sale",
  "Boost Продажа": "boost_sale",
};

// ========================================
// CIBLE DES BOOSTS (chien, service ou vendeur) et activation dans active_boosts
// - boost_stud / boost_sale  => un chien de l'acheteur dont le but correspond
// - boost_3days / boost_7days => le service du prestataire, ou tous les produits du vendeur
// ========================================
const DAY_MS = 24 * 60 * 60 * 1000;
const BOOST_DOG_PURPOSES = {
  boost_stud: ["saillie", "stud", "הרבעה", "вязка"],
  boost_sale: ["vente", "sale", "מכירה", "продажа"],
};
const normalizePurpose = (p) => String(p || "").trim().toLowerCase();

function invalidTarget() {
  return new functions.https.HttpsError("invalid-argument", "invalid_target");
}

// "service" (prestataire), "seller" (vendeur) ou null.
// Correction C4 (22.11.2026) : seul professional_accounts fait foi ; profiles.providerType
// est choisi par l'utilisateur à l'inscription et n'est plus utilisé ici.
// Ancien repli, conservé pour mémoire :
//   const profileSnap = await db.collection("profiles").doc(uid).get();
//   const providerType = profileSnap.exists ? String(profileSnap.data().providerType || "").toLowerCase() : "";
//   if (providerType === "prestataire") return "service";
//   if (providerType === "vendeur") return "seller";
async function getBoostAccountKind(db, uid) {
  const proSnap = await db.collection("professional_accounts").doc(uid).get();
  const activity = proSnap.exists ? String(proSnap.data().activityType || "").toLowerCase() : "";
  if (activity === "service_provider") return "service";
  if (activity === "seller" || activity === "vendeur") return "seller";
  return null;
}

// Renvoie { status: "resolved", targetType, targetId, purpose } ou { status: "awaiting", targetType }.
// Une cible fournie par l'app est toujours vérifiée (refus "invalid_target" si elle ne convient pas).
async function resolveBoostTarget(db, uid, boostId, rawType, rawId) {
  const dogPurposes = BOOST_DOG_PURPOSES[boostId];
  const hasTarget = rawType !== undefined && rawType !== null && rawType !== "";

  if (hasTarget) {
    const targetType = String(rawType);
    const targetId = String(rawId || "").trim();
    if (!targetId || targetId.includes("/")) throw invalidTarget();

    if (dogPurposes) {
      if (targetType !== "dog") throw invalidTarget();
      const dogSnap = await db.collection("users").doc(uid).collection("dogs").doc(targetId).get();
      if (!dogSnap.exists || !dogPurposes.includes(normalizePurpose(dogSnap.data().purpose))) throw invalidTarget();
      return { status: "resolved", targetType, targetId, purpose: dogSnap.data().purpose || null };
    }
    if (targetType === "service") {
      const serviceSnap = await db.collection("marketplace_services").doc(targetId).get();
      if (!serviceSnap.exists || serviceSnap.data().providerId !== uid) throw invalidTarget();
      return { status: "resolved", targetType, targetId, purpose: null };
    }
    if (targetType === "seller") {
      if (targetId !== uid || (await getBoostAccountKind(db, uid)) !== "seller") throw invalidTarget();
      return { status: "resolved", targetType, targetId, purpose: null };
    }
    throw invalidTarget();
  }

  // Pas de cible (ancienne version de l'app) : choix automatique s'il n'y a qu'une possibilité
  if (dogPurposes) {
    const dogsSnap = await db.collection("users").doc(uid).collection("dogs").get();
    const matching = dogsSnap.docs.filter((d) => dogPurposes.includes(normalizePurpose(d.data().purpose)));
    if (matching.length === 1) {
      return { status: "resolved", targetType: "dog", targetId: matching[0].id, purpose: matching[0].data().purpose || null };
    }
    return { status: "awaiting", targetType: "dog" };
  }

  const kind = await getBoostAccountKind(db, uid);
  if (kind === "seller") {
    return { status: "resolved", targetType: "seller", targetId: uid, purpose: null };
  }
  if (kind === "service") {
    const servicesSnap = await db.collection("marketplace_services").where("providerId", "==", uid).get();
    if (servicesSnap.size === 1) {
      return { status: "resolved", targetType: "service", targetId: servicesSnap.docs[0].id, purpose: null };
    }
    return { status: "awaiting", targetType: "service" };
  }
  return { status: "awaiting", targetType: null };
}

// Active un boost sur sa cible. Le compte à rebours démarre maintenant ; si la cible est
// déjà boostée, la durée s'ajoute à la fin du boost en cours.
async function activateBoost(db, boostRef, target) {
  const activeRef = db.collection("active_boosts").doc(`${target.targetType}_${target.targetId}`);
  return db.runTransaction(async (tx) => {
    const [boostSnap, activeSnap] = await Promise.all([tx.get(boostRef), tx.get(activeRef)]);
    if (!boostSnap.exists) throw new Error("boost introuvable");
    const boost = boostSnap.data() || {};
    if (boost.targetId) {
      throw new functions.https.HttpsError("failed-precondition", "already_assigned");
    }
    const days = (BOOSTS[boost.boostId] && BOOSTS[boost.boostId].days) || Number(boost.durationDays) || 0;
    if (!(days > 0)) throw new Error("durée de boost invalide");

    const now = Date.now();
    const current = activeSnap.exists ? activeSnap.data() || {} : null;
    const currentEnd = current && current.endsAt && current.endsAt.toDate ? current.endsAt.toDate().getTime() : 0;
    const start = currentEnd > now ? currentEnd : now;
    const startsAt = new Date(start);
    const endsAt = new Date(start + days * DAY_MS);

    tx.set(activeRef, {
      targetType: target.targetType,
      targetId: target.targetId,
      ownerId: boost.userId,
      purpose: target.purpose || null,
      lastBoostId: boost.boostId,
      boostDocIds: admin.firestore.FieldValue.arrayUnion(boostRef.id),
      ...(currentEnd > now ? {} : { startsAt }),
      endsAt,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    tx.set(boostRef, {
      targetType: target.targetType,
      targetId: target.targetId,
      status: "active",
      startsAt,
      endsAt,
      activatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    return { startsAt, endsAt };
  });
}

// ========================================
// FUNCTION 6 : Paiement Tranzila + mise à jour Firestore
// ========================================
exports.processPayment = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required");
  }

  const { plan, price, cardNumber, expiryDate, cvv, boostId: rawBoostId, targetType, targetId } = data || {};

  if ((!plan && !rawBoostId) || price === undefined || price === null || !cardNumber || !expiryDate || !cvv) {
    throw new functions.https.HttpsError("invalid-argument", "Missing payment fields");
  }

  const userId = context.auth.uid;
  const db = admin.firestore();

  // 1. Identifier l'achat : boost (identifiant fixe ou ancien libellé traduit) ou abonnement
  let boostId = null;
  let planId = null;
  if (rawBoostId !== undefined && rawBoostId !== null) {
    boostId = String(rawBoostId);
    if (!BOOSTS[boostId]) {
      throw new functions.https.HttpsError("invalid-argument", "unknown_boost");
    }
  } else if (LEGACY_BOOST_LABELS[String(plan).trim()]) {
    boostId = LEGACY_BOOST_LABELS[String(plan).trim()];
  } else {
    const normalized = String(plan).trim().toLowerCase();
    planId = PLAN_ALIASES[normalized] || normalized;
    if (!Object.prototype.hasOwnProperty.call(SUBSCRIPTION_PLANS, planId)) {
      throw new functions.https.HttpsError("invalid-argument", "unknown_plan");
    }
  }

  // 2. Prix fixé par le serveur (jamais celui envoyé par l'app)
  let serverPrice;
  if (boostId) {
    const boost = BOOSTS[boostId];
    serverPrice = boost.price;
    if (boost.priceSubscribed !== undefined) {
      const profileSnap = await db.collection("profiles").doc(userId).get();
      const currentPlan = profileSnap.exists ? (profileSnap.data().abonnement || "") : "";
      if (BOOST_SUBSCRIBER_PLANS.includes(currentPlan)) serverPrice = boost.priceSubscribed;
    }
  } else {
    serverPrice = SUBSCRIPTION_PLANS[planId];
  }

  // Ne jamais débiter plus que le prix affiché au client
  const displayedPrice = Number(price);
  if (!Number.isFinite(displayedPrice) || displayedPrice + 0.005 < serverPrice) {
    throw new functions.https.HttpsError("failed-precondition", "price_changed");
  }

  // Cible du boost vérifiée AVANT le débit (cible fournie invalide => refus, rien n'est débité)
  const boostTarget = boostId
    ? await resolveBoostTarget(db, userId, boostId, targetType, targetId)
    : null;

  const tranzilaPrivateKey = process.env.TRANZILA_PRIVATE_KEY;
  const ccno = String(cardNumber).replace(/\s/g, "");
  const expdate = String(expiryDate).replace("/", ""); // MM/YY → MMYY

  const params = new URLSearchParams({
    supplier: "cupidog",
    TranzilaTK: "cupidogtok",
    apikey: tranzilaPrivateKey,
    sum: String(serverPrice),
    currency: "1", // ILS
    ccno,
    expdate,
    mycvv: cvv,
    cred_type: "1",
    tranmode: "V", // V = Validation (sandbox/test, pas de débit réel)
    response_return_format: "json",
  });

  let tranzilaData;
  if (process.env.TRANZILA_TEST_MODE === "true") {
    console.log("⚠️ TRANZILA_TEST_MODE actif — paiement simulé");
    tranzilaData = { Response: "000", ConfirmationCode: "TEST-" + Date.now() };
  } else {
    try {
      const response = await axios.post(
        "https://secure5.tranzila.com/cgi-bin/tranzila71u.cgi",
        params.toString(),
        { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
      );
      tranzilaData = typeof response.data === "string"
        ? Object.fromEntries(new URLSearchParams(response.data))
        : response.data;
    } catch (err) {
      console.error("Tranzila HTTP error:", err.message);
      throw new functions.https.HttpsError("unavailable", "Payment gateway unreachable");
    }
  }

  const responseCode = tranzilaData.Response || tranzilaData.response;
  // Seul le code de réponse est journalisé (jamais la réponse complète de Tranzila)
  console.log(`Tranzila processPayment : code ${responseCode}`);
  if (responseCode !== "000") {
    throw new functions.https.HttpsError("aborted", `payment_declined:${responseCode}`);
  }

  const confirmation = tranzilaData.ConfirmationCode || tranzilaData.Confirmationcode || "";

  // 3a. Boost : enregistré dans "boosts", jamais dans profiles.abonnement.
  // Il est d'abord créé "awaiting_target", puis activé sur sa cible si elle est connue.
  // Sinon il attend : le compte à rebours démarrera au choix de la cible (assignBoostTarget).
  if (boostId) {
    const boost = BOOSTS[boostId];
    const boostRef = db.collection("boosts").doc();
    await Promise.all([
      boostRef.set({
        userId,
        boostId,
        price: serverPrice,
        durationDays: boost.days,
        startsAt: null,
        endsAt: null,
        status: "awaiting_target",
        expectedTargetType: boostTarget ? boostTarget.targetType : null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        paymentMethod: "card",
        lastFourDigits: ccno.slice(-4),
        tranzilaConfirmation: confirmation,
      }),
      db.collection("invoices").add({
        userId,
        type: "boost",
        boostId,
        amount: serverPrice,
        status: "paid",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        paidAt: admin.firestore.FieldValue.serverTimestamp(),
        tranzilaConfirmation: confirmation,
      }),
    ]);

    let activation = null;
    if (boostTarget && boostTarget.status === "resolved") {
      try {
        activation = await activateBoost(db, boostRef, boostTarget);
      } catch (err) {
        // Paiement déjà fait : le boost reste "awaiting_target" et pourra être attribué plus tard
        console.error(`Activation du boost ${boostRef.id} impossible :`, err.message);
      }
    }

    return {
      success: true,
      confirmation,
      type: "boost",
      boostId,
      boostDocId: boostRef.id,
      amount: serverPrice,
      status: activation ? "active" : "awaiting_target",
      targetType: activation ? boostTarget.targetType : (boostTarget ? boostTarget.targetType : null),
      targetId: activation ? boostTarget.targetId : null,
      startsAt: activation ? activation.startsAt.toISOString() : null,
      endsAt: activation ? activation.endsAt.toISOString() : null,
    };
  }

  // 3b. Abonnement
  const expiresAt = new Date();
  expiresAt.setMonth(expiresAt.getMonth() + 1);

  await Promise.all([
    db.collection("subscriptions").add({
      userId,
      plan: planId,
      price: serverPrice,
      status: "active",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      subscriptionEndDate: expiresAt,
      autoRenew: true,
      paymentMethod: "card",
      lastFourDigits: ccno.slice(-4),
      tranzilaConfirmation: confirmation,
    }),
    db.collection("profiles").doc(userId).update({
      abonnement: planId,
      subscriptionEndDate: expiresAt,
    }),
    db.collection("invoices").add({
      userId,
      type: "subscription",
      plan: planId,
      amount: serverPrice,
      status: "paid",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      paidAt: admin.firestore.FieldValue.serverTimestamp(),
      tranzilaConfirmation: confirmation,
    }),
  ]);

  return { success: true, confirmation, type: "subscription", plan: planId, amount: serverPrice };
});

// ========================================
// FUNCTION 6b : Attribution de la cible d'un boost en attente
// (boost acheté sans cible, par exemple avec l'ancienne version de l'app).
// Le compte à rebours démarre au moment de l'attribution.
// ========================================
exports.assignBoostTarget = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required");
  }

  const { boostDocId, targetType, targetId } = data || {};
  if (!boostDocId || String(boostDocId).includes("/") || !targetType || !targetId) {
    throw new functions.https.HttpsError("invalid-argument", "Missing fields");
  }

  const uid = context.auth.uid;
  const db = admin.firestore();
  const boostRef = db.collection("boosts").doc(String(boostDocId));
  const boostSnap = await boostRef.get();
  if (!boostSnap.exists || boostSnap.data().userId !== uid) {
    throw new functions.https.HttpsError("not-found", "boost_not_found");
  }

  const boost = boostSnap.data() || {};
  if (boost.targetId) {
    throw new functions.https.HttpsError("failed-precondition", "already_assigned");
  }
  // "active" sans cible = boost acheté avant l'ajout des cibles (21.11.2026)
  if (!["awaiting_target", "active"].includes(boost.status) || !BOOSTS[boost.boostId]) {
    throw new functions.https.HttpsError("failed-precondition", "boost_not_assignable");
  }

  const target = await resolveBoostTarget(db, uid, boost.boostId, targetType, targetId);
  const activation = await activateBoost(db, boostRef, target);

  return {
    success: true,
    boostDocId: boostRef.id,
    targetType: target.targetType,
    targetId: target.targetId,
    startsAt: activation.startsAt.toISOString(),
    endsAt: activation.endsAt.toISOString(),
  };
});

// ========================================
// FUNCTION 6c : Boosts terminés => statut "expired" (historique)
// Les listes de l'app n'affichent que les active_boosts dont endsAt est dans le futur ;
// cette tâche ne sert qu'à tenir la collection "boosts" à jour.
// ========================================
exports.expireBoosts = functions.pubsub
  .schedule("every 60 minutes")
  .timeZone("Asia/Jerusalem")
  .onRun(async () => {
    try {
      const db = admin.firestore();
      const snap = await db.collection("boosts")
        .where("status", "==", "active")
        .where("endsAt", "<=", new Date())
        .limit(400)
        .get();

      // Un boost "active" sans cible (acheté avant l'ajout des cibles) n'est pas expiré :
      // il attend encore son attribution.
      const toExpire = snap.docs.filter((d) => d.data().targetId);
      if (toExpire.length === 0) return null;

      const batch = db.batch();
      toExpire.forEach((d) => batch.update(d.ref, {
        status: "expired",
        expiredAt: admin.firestore.FieldValue.serverTimestamp(),
      }));
      await batch.commit();
      console.log(`${toExpire.length} boost(s) marqué(s) expiré(s)`);
      return null;
    } catch (error) {
      console.error("❌ Erreur expireBoosts:", error.message);
      return null;
    }
  });

// ========================================
// GRILLE DES PRIX DES LEADS (source officielle, côté serveur)
// Le prix envoyé par l'app (leadData.leadPrice) n'est jamais utilisé pour débiter.
// ========================================
const LEAD_PRICES = {
  veterinaire: { pro: 45, pro_plus: 34 },
  toiletteur: { pro: 35, pro_plus: 26 },
  educateur: { pro: 35, pro_plus: 26 },
  pension: { pro: 30, pro_plus: 22 },
  dogwalker: { pro: 25, pro_plus: 19 },
  assurance: { pro: 50, pro_plus: 38 },
  transport: { pro: 25, pro_plus: 19 },
  photographe: { pro: 35, pro_plus: 26 },
};
const DECOUVERTE_LEAD_PRICE = 65;

// Ramène l'offre enregistrée à "decouverte", "pro" ou "pro_plus".
// Offre absente ou inconnue => Découverte.
function normalizeProPlan(rawPlan) {
  const plan = String(rawPlan || "").toLowerCase().trim();
  if (plan === "pro") return "pro";
  if (plan === "pro+" || plan === "pro_plus") return "pro_plus";
  if (plan && plan !== "decouverte") {
    console.warn(`Offre pro inconnue "${plan}", tarif Découverte appliqué`);
  }
  return "decouverte";
}

// ========================================
// LIMITES DES LEADS (30.11.2026)
// - au plus 5 leads par client et par jour civil d'Israël, tous prestataires confondus :
//   au-delà, le lead est BLOQUÉ (ni transmis, ni facturé) ;
// - 1 seul lead facturé par client et par prestataire sur 30 jours : les suivants sont
//   transmis gratuitement ;
// - compte client sans téléphone ni e-mail vérifié : lead BLOQUÉ.
// ========================================
const LEAD_DAILY_LIMIT = 5;
const LEAD_FREE_REPEAT_DAYS = 30;

// "20261130" : jour civil en Israël (remise à zéro à minuit, heure d'Israël)
function israelDayKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date).replace(/-/g, "");
}

// Texte multi-lignes sûr (message d'un lead) : sans caractères de contrôle sauf retour à la ligne
function cleanMultiline(value, maxLength = 2000) {
  return String(value ?? "")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, maxLength);
}

// Réserve une place dans le quota du jour et indique si le lead est facturable.
// Transaction : exact même si plusieurs demandes arrivent en même temps.
// Renvoie { allowed: false, reason: "daily_limit" } ou { allowed: true, charge: true|false }.
async function reserveLeadQuota(db, { customerId, providerId, leadId }) {
  const dayKey = israelDayKey();
  const quotaRef = db.collection("lead_quota").doc(`${customerId}_${dayKey}`);
  const pairRef = db.collection("lead_pairs").doc(`${customerId}_${providerId}`);

  return db.runTransaction(async (tx) => {
    const [quotaSnap, pairSnap] = await Promise.all([tx.get(quotaRef), tx.get(pairRef)]);
    const count = quotaSnap.exists ? Number(quotaSnap.data().count || 0) : 0;
    if (count >= LEAD_DAILY_LIMIT) {
      return { allowed: false, reason: "daily_limit" };
    }

    const pair = pairSnap.exists ? pairSnap.data() || {} : {};
    const lastCharged = pair.lastChargedAt && pair.lastChargedAt.toMillis ? pair.lastChargedAt.toMillis() : 0;
    const charge = !(lastCharged && Date.now() - lastCharged < LEAD_FREE_REPEAT_DAYS * DAY_MS);

    tx.set(quotaRef, {
      customerId,
      day: dayKey,
      count: admin.firestore.FieldValue.increment(1),
      leadIds: admin.firestore.FieldValue.arrayUnion(leadId),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    if (charge) {
      tx.set(pairRef, {
        customerId,
        providerId,
        lastChargedAt: admin.firestore.FieldValue.serverTimestamp(),
        lastChargedLeadId: leadId,
      }, { merge: true });
    }
    return { allowed: true, charge };
  });
}

// Messages envoyés au client quand un lead est bloqué (ancienne version de l'app)
const LEAD_BLOCK_MESSAGES = {
  daily_limit: {
    fr: "Votre demande n'a pas été transmise : limite de 5 demandes par jour atteinte. Réessayez demain.",
    en: "Your request was not sent: daily limit of 5 requests reached. Please try again tomorrow.",
    he: "הבקשה שלך לא נשלחה: הגעת למגבלה של 5 בקשות ביום. אפשר לנסות שוב מחר.",
    ru: "Ваша заявка не отправлена: достигнут лимит 5 заявок в день. Попробуйте завтра.",
  },
  unverified_account: {
    fr: "Votre demande n'a pas été transmise : vérifiez votre téléphone ou votre e-mail pour envoyer une demande.",
    en: "Your request was not sent: please verify your phone or email to send a request.",
    he: "הבקשה שלך לא נשלחה: יש לאמת את הטלפון או את האימייל כדי לשלוח בקשה.",
    ru: "Ваша заявка не отправлена: подтвердите телефон или email, чтобы отправить заявку.",
  },
};

// Notification push au client, dans sa langue (profiles.locale) ; sinon hébreu + anglais
async function notifyLeadBlocked(db, customerId, reason) {
  try {
    const messages = LEAD_BLOCK_MESSAGES[reason];
    if (!messages) return;
    const [userSnap, profileSnap] = await Promise.all([
      db.collection("users").doc(customerId).get(),
      db.collection("profiles").doc(customerId).get(),
    ]);
    const pushToken = userSnap.exists ? userSnap.data().pushToken : null;
    if (!pushToken) return;
    const locale = profileSnap.exists ? String(profileSnap.data().locale || "").slice(0, 2).toLowerCase() : "";
    const body = messages[locale] || `${messages.he}\n${messages.en}`;
    await admin.messaging().send({
      token: pushToken,
      notification: { title: "CupiDog", body },
      data: { type: "lead_blocked", reason },
    });
  } catch (err) {
    console.error("Notification lead bloqué :", err.message);
  }
}

// Notification au prestataire pour un nouveau lead transmis (21.12.2026), dans sa langue
// (profiles.locale) ; sinon hébreu + anglais. Ni prix ni coordonnées du client dans le texte.
// L'app ouvre « Mes leads » à l'appui (data.type = "new_lead").
const NEW_LEAD_MESSAGES = {
  fr: { title: "Nouvelle demande", body: "Un client vous a envoyé une demande. Ouvrez « Mes leads » pour la voir." },
  en: { title: "New request", body: "A customer sent you a request. Open \"My leads\" to see it." },
  he: { title: "בקשה חדשה", body: "לקוח שלח לך בקשה. אפשר לראות אותה ב„הלידים שלי”." },
  ru: { title: "Новая заявка", body: "Клиент отправил вам заявку. Откройте «Мои лиды», чтобы её посмотреть." },
};

async function notifyProviderNewLead(db, providerId, leadId) {
  try {
    const [userSnap, profileSnap] = await Promise.all([
      db.collection("users").doc(providerId).get(),
      db.collection("profiles").doc(providerId).get(),
    ]);
    const pushToken = userSnap.exists ? userSnap.data().pushToken : null;
    if (!pushToken) return;
    const locale = profileSnap.exists ? String(profileSnap.data().locale || "").slice(0, 2).toLowerCase() : "";
    const msg = NEW_LEAD_MESSAGES[locale] || {
      title: `${NEW_LEAD_MESSAGES.he.title} / ${NEW_LEAD_MESSAGES.en.title}`,
      body: `${NEW_LEAD_MESSAGES.he.body}\n${NEW_LEAD_MESSAGES.en.body}`,
    };
    await admin.messaging().send({
      token: pushToken,
      notification: { title: msg.title, body: msg.body },
      data: { type: "new_lead", leadId: String(leadId) },
    });
  } catch (err) {
    console.error("Notification nouveau lead :", err.message);
  }
}

// ========================================
// COORDONNÉES DES LEADS (décision du 22.12.2026)
// - lead_contacts/{leadId} est le COFFRE : copie complète des coordonnées du client, lisible
//   seulement par le client et l'admin (jamais par le prestataire), écrit par le serveur.
// - Les coordonnées sont recopiées DANS le lead seulement quand le paiement a réussi
//   (paid ou free_duplicate) : contactsLocked = false. Sinon elles sont retirées du lead
//   (après recopie dans le coffre) : contactsLocked = true.
// - Le message de la demande reste dans le lead (ce n'est pas une coordonnée).
// ========================================
const LEAD_CONTACT_FIELDS = ["customerName", "customerPhone", "customerEmail"];

// Coordonnées présentes (chaînes non vides) dans un objet lead ou coffre
function pickLeadContacts(source) {
  const contacts = {};
  for (const key of LEAD_CONTACT_FIELDS) {
    const value = source ? source[key] : null;
    if (typeof value === "string" && value.trim()) contacts[key] = value;
  }
  return contacts;
}

// Copie dans le coffre (fusion) : une valeur déjà enregistrée n'est jamais remplacée par du vide
async function saveLeadContactsToVault(db, leadId, lead, contacts) {
  if (!Object.keys(contacts).length) return;
  await db.collection("lead_contacts").doc(leadId).set({
    leadId,
    customerId: lead.customerId || null,
    providerId: lead.providerId || lead.blockedProviderId || null,
    ...contacts,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
}

// Paiement pas (encore) réussi : coordonnées recopiées dans le coffre puis retirées du lead
async function lockLeadContacts(db, leadId, lead) {
  try {
    const leadRef = db.collection("marketplace_leads").doc(leadId);
    const inLead = pickLeadContacts(lead);
    await saveLeadContactsToVault(db, leadId, lead, inLead);
    const updates = { contactsLocked: true };
    for (const key of LEAD_CONTACT_FIELDS) {
      if (lead && Object.prototype.hasOwnProperty.call(lead, key)) {
        updates[key] = admin.firestore.FieldValue.delete();
      }
    }
    await leadRef.update(updates);
  } catch (err) {
    console.error(`Coordonnées du lead ${leadId} non verrouillées :`, err.message);
  }
}

// Paiement réussi (ou lead gratuit) : coordonnées recopiées du coffre dans le lead
async function unlockLeadContacts(db, leadId, lead) {
  try {
    const leadRef = db.collection("marketplace_leads").doc(leadId);
    const inLead = pickLeadContacts(lead);
    const vaultSnap = await db.collection("lead_contacts").doc(leadId).get();
    const inVault = vaultSnap.exists ? pickLeadContacts(vaultSnap.data()) : {};
    // Lead de l'ancienne version (coordonnées dans le lead) : copie de sécurité dans le coffre
    if (!vaultSnap.exists) await saveLeadContactsToVault(db, leadId, lead, inLead);
    await leadRef.update({ ...inVault, ...inLead, contactsLocked: false });
  } catch (err) {
    console.error(`Coordonnées du lead ${leadId} non débloquées :`, err.message);
  }
}

// ========================================
// FUNCTION 5b : Envoi d'une demande (lead) par le serveur — nouvelle version de l'app.
// Les limites sont vérifiées AVANT la création : un lead refusé n'existe jamais.
// Codes d'erreur pour l'app : account_not_verified, lead_daily_limit, own_service,
// service_unavailable.
// ========================================
exports.submitLead = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required");
  }

  const { serviceId, customerName, customerPhone, customerEmail, message } = data || {};
  if (typeof serviceId !== "string" || !serviceId.trim() || serviceId.includes("/")) {
    throw new functions.https.HttpsError("invalid-argument", "Missing serviceId");
  }

  const uid = context.auth.uid;
  const db = admin.firestore();

  const serviceSnap = await db.collection("marketplace_services").doc(serviceId.trim()).get();
  const service = serviceSnap.exists ? serviceSnap.data() || {} : null;
  if (!service || service.status !== "active" || !service.providerId) {
    throw new functions.https.HttpsError("failed-precondition", "service_unavailable");
  }
  if (service.providerId === uid) {
    throw new functions.https.HttpsError("failed-precondition", "own_service");
  }

  const profileSnap = await db.collection("profiles").doc(uid).get();
  const profile = profileSnap.exists ? profileSnap.data() || {} : {};
  if (!(await isAccountVerified(uid, profile))) {
    throw new functions.https.HttpsError("failed-precondition", "account_not_verified");
  }

  const leadRef = db.collection("marketplace_leads").doc();
  const quota = await reserveLeadQuota(db, { customerId: uid, providerId: service.providerId, leadId: leadRef.id });
  if (!quota.allowed) {
    throw new functions.https.HttpsError("resource-exhausted", "lead_daily_limit");
  }

  const email = typeof customerEmail === "string" && EMAIL_REGEX.test(customerEmail.trim()) ? customerEmail.trim() : "";
  const canRateAfter = new Date(Date.now() + 10 * DAY_MS);

  // Version du 22.12.2026 : coordonnées écrites seulement dans le coffre (lead_contacts) ;
  // processLeadPayment les recopie dans le lead quand le paiement a réussi.
  // Le coffre et le lead sont écrits ensemble (le coffre existe avant le déclencheur).
  // Ancienne écriture, conservée pour retour arrière :
  // await leadRef.set({
  //   serviceId: serviceSnap.id, providerId: service.providerId,
  //   providerName: cleanText(service.businessName || "", 120) || null,
  //   serviceCategory: service.category || null, customerId: uid,
  //   customerName: cleanText(customerName || "", 80),
  //   customerPhone: cleanText(customerPhone || "", 30),
  //   customerEmail: email, message: cleanMultiline(message), status: "pending",
  //   createdAt: admin.firestore.FieldValue.serverTimestamp(), canRateAfter,
  //   hasBeenRated: false, reviewId: null, quotaReserved: true, chargeable: quota.charge,
  //   source: "submitLead",
  // });
  const contacts = {
    customerName: cleanText(customerName || "", 80),
    customerPhone: cleanText(customerPhone || "", 30),
    customerEmail: email,
  };
  const batch = db.batch();
  batch.set(db.collection("lead_contacts").doc(leadRef.id), {
    leadId: leadRef.id,
    customerId: uid,
    providerId: service.providerId,
    ...contacts,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  batch.set(leadRef, {
    serviceId: serviceSnap.id,
    providerId: service.providerId,
    providerName: cleanText(service.businessName || "", 120) || null,
    serviceCategory: service.category || null,
    customerId: uid,
    message: cleanMultiline(message),
    status: "pending",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    canRateAfter,
    hasBeenRated: false,
    reviewId: null,
    // Quota déjà réservé : processLeadPayment ne le compte pas une seconde fois
    quotaReserved: true,
    chargeable: quota.charge,
    source: "submitLead",
    // Coordonnées cachées tant que le paiement n'a pas réussi
    contactsLocked: true,
  });
  await batch.commit();

  return { success: true, leadId: leadRef.id, free: !quota.charge };
});

// ========================================
// FUNCTION 6 : Débit automatique des leads
// ========================================
exports.processLeadPayment = functions.firestore
  .document("marketplace_leads/{leadId}")
  .onCreate(async (snap, context) => {
    try {
      const leadData = snap.data();
      const leadId = context.params.leadId;
      const providerId = leadData.providerId;
      const db = admin.firestore();

      if (!providerId) {
        console.warn("Lead sans providerId, débit ignoré");
        return null;
      }

      // Verrou anti-double débit : un déclencheur peut être exécuté plusieurs fois.
      // Collection absente des règles Firestore => inaccessible depuis l'app.
      const lockRef = db.collection("lead_charges").doc(leadId);
      const lockAcquired = await db.runTransaction(async (tx) => {
        const lockSnap = await tx.get(lockRef);
        if (lockSnap.exists) return false;
        tx.set(lockRef, {
          providerId,
          status: "processing",
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return true;
      });
      if (!lockAcquired) {
        console.log(`Lead ${leadId} déjà traité, débit ignoré`);
        return null;
      }

      const providerDoc = await db.collection("professional_accounts").doc(providerId).get();
      if (!providerDoc.exists) {
        console.warn(`Compte pro introuvable pour le lead ${leadId}`);
        await lockRef.update({ status: "skipped", reason: "no_pro_account" });
        // Pas de paiement : coordonnées cachées (22.12.2026)
        await lockLeadContacts(db, leadId, leadData);
        return null;
      }

      const providerData = providerDoc.data() || {};
      // Offre réellement appliquée (04.12.2026) : Découverte tant que le premier mois n'est pas payé
      // Ancien calcul : const plan = normalizeProPlan(providerData.subscriptionPlan);
      const plan = effectiveProPlan(providerData);

      // Catégorie lue dans le service (jamais dans le lead) ;
      // le service doit appartenir au pro facturé.
      let category = "";
      let failureReason = null;
      const serviceId = leadData.serviceId;
      if (!serviceId) {
        failureReason = "missing_service_id";
      } else {
        const serviceDoc = await db.collection("marketplace_services").doc(String(serviceId)).get();
        if (!serviceDoc.exists) {
          failureReason = "service_not_found";
        } else {
          const serviceData = serviceDoc.data() || {};
          category = String(serviceData.category || "").toLowerCase();
          if (serviceData.providerId !== providerId) {
            failureReason = "service_provider_mismatch";
          } else if (!LEAD_PRICES[category]) {
            failureReason = "unknown_category";
          }
        }
      }

      const amount = failureReason
        ? 0
        : (plan === "decouverte" ? DECOUVERTE_LEAD_PRICE : LEAD_PRICES[category][plan]);

      // Limites des leads (30.11.2026).
      // - lead créé par submitLead (nouvelle version) : quota déjà réservé, on lit "chargeable" ;
      // - lead créé directement par l'app (ancienne version) : vérification ici, avant tout débit.
      if (!failureReason) {
        const leadRef = db.collection("marketplace_leads").doc(leadId);
        let chargeable = leadData.chargeable === true;
        let blockReason = null;

        if (leadData.quotaReserved !== true) {
          const customerId = leadData.customerId;
          const customerProfileSnap = customerId ? await db.collection("profiles").doc(customerId).get() : null;
          const customerProfile = customerProfileSnap && customerProfileSnap.exists ? customerProfileSnap.data() || {} : {};
          if (!customerId || !(await isAccountVerified(customerId, customerProfile))) {
            blockReason = "unverified_account";
          } else {
            const quota = await reserveLeadQuota(db, { customerId, providerId, leadId });
            if (!quota.allowed) blockReason = quota.reason;
            else chargeable = quota.charge;
          }
        }

        if (blockReason) {
          // Le lead disparaît chez le prestataire (sa liste cherche providerId == lui), sans être supprimé
          await Promise.all([
            leadRef.update({
              status: "blocked",
              paymentStatus: "blocked",
              blockedReason: blockReason,
              blockedAt: admin.firestore.FieldValue.serverTimestamp(),
              blockedProviderId: providerId,
              providerId: null,
            }),
            lockRef.update({ status: "blocked", reason: blockReason }),
          ]);
          console.log(`Lead ${leadId} bloqué : ${blockReason}`);
          // Coordonnées gardées dans le coffre et retirées du lead (22.12.2026)
          await lockLeadContacts(db, leadId, { ...leadData, providerId: null, blockedProviderId: providerId });
          await notifyLeadBlocked(db, leadData.customerId, blockReason);
          return null;
        }

        // Lead transmis (payant ou gratuit) : le prestataire est prévenu une seule fois
        // (le verrou lead_charges empêche un second passage), 21.12.2026
        await notifyProviderNewLead(db, providerId, leadId);

        if (!chargeable) {
          // Même client, même prestataire, moins de 30 jours : transmis gratuitement
          await Promise.all([
            leadRef.update({
              paymentStatus: "free_duplicate",
              amountCharged: 0,
              freeReason: "same_customer_30_days",
            }),
            lockRef.update({ status: "free_duplicate" }),
          ]);
          console.log(`Lead ${leadId} transmis gratuitement (même client < ${LEAD_FREE_REPEAT_DAYS} jours)`);
          // Lead gratuit : coordonnées visibles par le prestataire (22.12.2026)
          await unlockLeadContacts(db, leadId, leadData);
          return null;
        }
      } else {
        // Service mal configuré : le lead reste chez le prestataire, qui est donc prévenu aussi (21.12.2026)
        await notifyProviderNewLead(db, providerId, leadId);
      }

      const invoiceRef = db.collection("invoices").doc(`lead_${leadId}`);
      const invoiceData = {
        userId: providerId,
        type: "lead",
        leadId,
        serviceId: serviceId || null,
        serviceCategory: category || "unknown",
        plan,
        amount,
        currency: "ILS",
        status: "pending_payment",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      await invoiceRef.set(invoiceData);

      if (failureReason) {
        console.error(`Lead ${leadId} non débité : ${failureReason}`);
        await Promise.all([
          invoiceRef.update({ status: "failed", failureReason }),
          db.collection("marketplace_leads").doc(leadId).update({
            paymentStatus: "failed",
            invoiceId: invoiceRef.id,
          }),
          lockRef.update({ status: "failed", reason: failureReason }),
        ]);
        await lockLeadContacts(db, leadId, leadData); // 22.12.2026
        return null;
      }

      if (!providerData.tranzilaToken) {
        await db.collection("marketplace_leads").doc(leadId).update({
          paymentStatus: "pending_token",
          invoiceId: invoiceRef.id,
        });
        await lockRef.update({ status: "pending_token", amount });
        // Pas de carte : coordonnées cachées jusqu'au paiement (nouvel essai après mise à jour de la carte)
        await lockLeadContacts(db, leadId, leadData);

        if (providerData.email || leadData.providerEmail) {
          try {
            await transporter.sendMail({
              from: "CupiDog <" + gmailEmail + ">",
              to: providerData.email || leadData.providerEmail,
              subject: "⚠️ Enregistrez votre carte pour débiter les leads",
              html: `
                <div style="font-family:sans-serif;line-height:1.6;">
                  <h2>Débit des leads CupiDog</h2>
                  <p>Un nouveau lead a été reçu, mais aucun token de carte bancaire n'est encore enregistré pour votre compte.</p>
                  <p>Pour continuer à débiter automatiquement les leads, merci d'enregistrer votre carte bancaire dans votre espace professionnel.</p>
                  <p>Montant estimé : <strong>${amount}₪</strong></p>
                </div>
              `,
            });
          } catch (mailErr) {
            console.error("Erreur envoi email pro pour token CB:", mailErr.message);
          }
        }

        return null;
      }

      const tranzilaPrivateKey = process.env.TRANZILA_PRIVATE_KEY;
      if (!tranzilaPrivateKey) {
        console.warn("TRANZILA_PRIVATE_KEY manquant, débit ignoré");
        await invoiceRef.update({ status: "failed", failureReason: "missing_tranzila_key" });
        await db.collection("marketplace_leads").doc(leadId).update({
          paymentStatus: "failed",
          invoiceId: invoiceRef.id,
        });
        await lockRef.update({ status: "failed", reason: "missing_tranzila_key" });
        await lockLeadContacts(db, leadId, leadData); // 22.12.2026
        return null;
      }

      const params = new URLSearchParams({
        supplier: "cupidog",
        TranzilaTK: "cupidogtok",
        apikey: tranzilaPrivateKey,
        sum: amount.toString(),
        currency: "1",
        token: providerData.tranzilaToken,
        cred_type: "1",
        tranmode: "V",
        response_return_format: "json",
      });

      let tranzilaData;
      if (process.env.TRANZILA_TEST_MODE === "true") {
        console.log("⚠️ TRANZILA_TEST_MODE actif — débit de lead simulé");
        tranzilaData = { Response: "000", ConfirmationCode: "TEST-LEAD-" + Date.now() };
      } else {
        try {
          const response = await axios.post(
            "https://secure5.tranzila.com/cgi-bin/tranzila71u.cgi",
            params.toString(),
            { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
          );
          tranzilaData = typeof response.data === "string"
            ? Object.fromEntries(new URLSearchParams(response.data))
            : response.data;
        } catch (err) {
          console.error("Tranzila lead payment error:", err.message);
          await invoiceRef.update({ status: "failed", failureReason: err.message });
          await db.collection("marketplace_leads").doc(leadId).update({
            paymentStatus: "failed",
            invoiceId: invoiceRef.id,
          });
          await lockRef.update({ status: "failed", reason: "tranzila_request_error" });
          await lockLeadContacts(db, leadId, leadData); // 22.12.2026
          return null;
        }
      }

      const responseCode = tranzilaData.Response || tranzilaData.response;
      if (responseCode !== "000") {
        await invoiceRef.update({ status: "failed", failureReason: responseCode });
        await db.collection("marketplace_leads").doc(leadId).update({
          paymentStatus: "failed",
          invoiceId: invoiceRef.id,
        });
        await lockRef.update({ status: "failed", reason: `tranzila_${responseCode}` });
        await lockLeadContacts(db, leadId, leadData); // 22.12.2026
        return null;
      }

      const confirmation = tranzilaData.ConfirmationCode || tranzilaData.Confirmationcode || "";
      await Promise.all([
        lockRef.update({
          status: "paid",
          amount,
          paidAt: admin.firestore.FieldValue.serverTimestamp(),
        }),
        invoiceRef.update({
          status: "paid",
          paidAt: admin.firestore.FieldValue.serverTimestamp(),
          tranzilaConfirmation: confirmation,
        }),
        db.collection("marketplace_leads").doc(leadId).update({
          paymentStatus: "paid",
          invoiceId: invoiceRef.id,
          paidAt: admin.firestore.FieldValue.serverTimestamp(),
          amountCharged: amount,
        }),
      ]);
      // Paiement réussi : coordonnées visibles par le prestataire (22.12.2026)
      await unlockLeadContacts(db, leadId, leadData);

      return null;
    } catch (error) {
      console.error("❌ Erreur processLeadPayment:", error);
      return null;
    }
  });

// ========================================
// FUNCTION 7 : Paiement CB commande marketplace
// Sécurité (C6) : commande vérifiée AVANT le débit, montant recalculé depuis
// marketplace_products, verrou anti-double débit, commission 15 % côté serveur,
// stock et compteur "sold" mis à jour dans la même transaction que le passage en "paid".
// ========================================
const MARKETPLACE_COMMISSION_RATE = 0.15;

exports.processMarketplacePayment = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required");
  }

  // Champs encore envoyés par l'app (items, customerPhone, customerName, customerEmail,
  // shippingAddress) : acceptés pour compatibilité, mais jamais utilisés pour le débit
  // ni pour les envois. Seules les données de la commande en base font foi.
  const { orderId, amount, cardNumber, expiryDate, cvv } = data || {};

  if (!orderId || !cardNumber || !expiryDate || !cvv) {
    throw new functions.https.HttpsError("invalid-argument", "Missing payment fields");
  }

  const uid = context.auth.uid;
  const db = admin.firestore();
  const orderRef = db.collection("marketplace_orders").doc(String(orderId));

  // 1. Vérification de la commande + recalcul du montant + verrou (une seule transaction)
  const verified = await db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new functions.https.HttpsError("not-found", "order_not_found");
    }
    const order = orderSnap.data() || {};
    if (order.customerId !== uid) {
      throw new functions.https.HttpsError("permission-denied", "order_not_owned");
    }
    if (order.status !== "pending") {
      throw new functions.https.HttpsError("failed-precondition", "order_not_pending");
    }

    const submittedItems = Array.isArray(order.items) ? order.items : [];
    if (submittedItems.length === 0 || submittedItems.length > 50) {
      throw new functions.https.HttpsError("invalid-argument", "order_empty");
    }

    // Quantités par produit (un même produit peut apparaître deux fois)
    const qtyByProduct = {};
    for (const item of submittedItems) {
      const productId = typeof item.productId === "string" ? item.productId.trim() : "";
      const quantity = Number(item.quantity);
      if (!productId || productId.includes("/")) {
        throw new functions.https.HttpsError("invalid-argument", "invalid_product");
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        throw new functions.https.HttpsError("invalid-argument", "invalid_quantity");
      }
      qtyByProduct[productId] = (qtyByProduct[productId] || 0) + quantity;
    }

    const productIds = Object.keys(qtyByProduct);
    const productSnaps = await tx.getAll(...productIds.map((id) => db.collection("marketplace_products").doc(id)));
    const products = {};
    productSnaps.forEach((snap) => {
      if (snap.exists) products[snap.id] = snap.data() || {};
    });

    for (const productId of productIds) {
      const product = products[productId];
      const unitPrice = product ? Number(product.price) : NaN;
      if (!product || product.status !== "active" || !Number.isFinite(unitPrice) || unitPrice <= 0) {
        throw new functions.https.HttpsError("failed-precondition", "product_unavailable");
      }
      if (typeof product.stock === "number" && qtyByProduct[productId] > product.stock) {
        throw new functions.https.HttpsError("failed-precondition", "out_of_stock");
      }
    }

    // Articles recalculés : prix, nom et vendeur lus en base
    const items = submittedItems.map((item) => {
      const productId = item.productId.trim();
      const product = products[productId];
      const unitPrice = roundMoney(product.price);
      const commission = roundMoney(unitPrice * MARKETPLACE_COMMISSION_RATE);
      return {
        productId,
        sellerId: product.sellerId || null,
        sellerName: cleanText(product.sellerName || item.sellerName || "", 80) || null,
        productName: cleanText(product.name || item.productName || "", 120),
        price: unitPrice,
        quantity: Number(item.quantity),
        commission,
        sellerPayout: roundMoney(unitPrice - commission),
      };
    });

    const total = roundMoney(items.reduce((sum, i) => sum + i.price * i.quantity, 0));
    const totalCommission = roundMoney(items.reduce((sum, i) => sum + i.commission * i.quantity, 0));
    if (!(total > 0)) {
      throw new functions.https.HttpsError("failed-precondition", "invalid_total");
    }

    // Ne jamais débiter plus que le montant affiché au client
    const displayedAmount = amount === undefined || amount === null ? null : Number(amount);
    if (displayedAmount !== null && (!Number.isFinite(displayedAmount) || displayedAmount + 0.005 < total)) {
      throw new functions.https.HttpsError("failed-precondition", "price_changed");
    }

    tx.update(orderRef, {
      status: "payment_processing",
      paymentAttemptAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return { order, items, total, totalCommission, displayedAmount, qtyByProduct };
  });

  // Remet la commande en "pending" pour permettre un nouvel essai (refus certain de Tranzila)
  const releaseOrder = async (reason) => {
    await orderRef.update({
      status: "pending",
      lastPaymentError: reason,
      lastPaymentFailedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  };

  const tranzilaPrivateKey = process.env.TRANZILA_PRIVATE_KEY;
  if (!tranzilaPrivateKey && process.env.TRANZILA_TEST_MODE !== "true") {
    await releaseOrder("missing_tranzila_key");
    throw new functions.https.HttpsError("failed-precondition", "payment_not_configured");
  }

  const ccno = String(cardNumber).replace(/\s/g, "");
  const expdate = String(expiryDate).replace("/", "");

  const params = new URLSearchParams({
    supplier: "cupidog",
    TranzilaTK: "cupidogtok",
    apikey: tranzilaPrivateKey || "",
    sum: String(verified.total),
    currency: "1",
    ccno,
    expdate,
    mycvv: cvv,
    cred_type: "1",
    tranmode: "V",
    response_return_format: "json",
  });

  // 2. Débit du montant recalculé
  let tranzilaData;
  if (process.env.TRANZILA_TEST_MODE === "true") {
    console.log("⚠️ TRANZILA_TEST_MODE actif — paiement marketplace simulé");
    tranzilaData = { Response: "000", ConfirmationCode: "TEST-MKT-" + Date.now() };
  } else {
    try {
      const response = await axios.post(
        "https://secure5.tranzila.com/cgi-bin/tranzila71u.cgi",
        params.toString(),
        { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
      );
      tranzilaData = typeof response.data === "string"
        ? Object.fromEntries(new URLSearchParams(response.data))
        : response.data;
    } catch (err) {
      // On ne sait pas si le débit a eu lieu : la commande reste en "payment_processing"
      // (pas de nouvel essai possible => pas de double débit) et l'admin est prévenu.
      console.error(`Tranzila HTTP error (commande ${orderId}):`, err.message);
      await orderRef.update({ paymentError: "gateway_unreachable" }).catch(() => {});
      await sendAdminAlert("⚠️ CupiDog : commande bloquée (Tranzila injoignable)", [
        `Commande : ${orderId}`,
        `Montant : ₪${verified.total}`,
        "Tranzila n'a pas répondu : vérifier dans l'interface Tranzila si le débit a eu lieu, puis passer la commande en 'paid' ou la remettre en 'pending'.",
      ]);
      throw new functions.https.HttpsError("unavailable", "Payment gateway unreachable");
    }
  }

  const responseCode = tranzilaData.Response || tranzilaData.response;
  console.log(`Tranzila marketplace (commande ${orderId}) : code ${responseCode}`);
  if (responseCode !== "000") {
    await releaseOrder(`declined_${responseCode}`);
    throw new functions.https.HttpsError("aborted", `payment_declined:${responseCode}`);
  }

  const confirmation = tranzilaData.ConfirmationCode || tranzilaData.Confirmationcode || "";

  // 3. Passage en "paid" + stock + compteur "sold" dans la même transaction
  let stockConflict = false;
  try {
    await db.runTransaction(async (tx) => {
      stockConflict = false; // une transaction peut être rejouée
      const orderSnap = await tx.get(orderRef);
      const current = orderSnap.exists ? orderSnap.data() || {} : {};
      if (current.status !== "payment_processing") {
        throw new Error(`statut inattendu : ${current.status}`);
      }

      const productIds = Object.keys(verified.qtyByProduct);
      const productRefs = productIds.map((id) => db.collection("marketplace_products").doc(id));
      const productSnaps = await tx.getAll(...productRefs);

      productSnaps.forEach((snap, index) => {
        if (!snap.exists) return;
        const product = snap.data() || {};
        const quantity = verified.qtyByProduct[productIds[index]];
        const update = {
          sold: admin.firestore.FieldValue.increment(quantity),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        if (typeof product.stock === "number") {
          if (product.stock < quantity) stockConflict = true;
          const newStock = Math.max(0, product.stock - quantity);
          update.stock = newStock;
          if (newStock === 0) update.status = "out_of_stock";
        }
        tx.update(productRefs[index], update);
      });

      tx.update(orderRef, {
        status: "paid",
        paymentMethod: "credit_card",
        paidAt: admin.firestore.FieldValue.serverTimestamp(),
        tranzilaConfirmation: confirmation,
        lastFourDigits: ccno.slice(-4),
        amountCharged: verified.total,
        amountDisplayed: verified.displayedAmount,
        itemsAsSubmitted: verified.order.items || [],
        items: verified.items,
        subtotal: verified.total,
        total: verified.total,
        totalCommission: verified.totalCommission,
        commissionRate: MARKETPLACE_COMMISSION_RATE,
        sellerIds: [...new Set(verified.items.map((i) => i.sellerId).filter(Boolean))],
        stockConflict,
      });
    });
  } catch (err) {
    // Débit effectué mais commande non enregistrée : l'admin doit intervenir
    console.error(`❌ Commande ${orderId} débitée mais non enregistrée :`, err.message);
    await sendAdminAlert("🚨 CupiDog : commande débitée mais non enregistrée", [
      `Commande : ${orderId}`,
      `Montant débité : ₪${verified.total}`,
      `Confirmation Tranzila : ${confirmation}`,
      "La commande est restée en 'payment_processing'. À passer en 'paid' manuellement (stock à vérifier).",
    ]);
    return { success: true, orderId, confirmation, recorded: false };
  }

  if (stockConflict) {
    await sendAdminAlert("⚠️ CupiDog : stock insuffisant après paiement", [
      `Commande : ${orderId}`,
      "Le stock d'au moins un produit était inférieur à la quantité payée (stock mis à 0). À vérifier avec le vendeur.",
    ]);
  }

  // 4. Envois : uniquement aux coordonnées de la commande vérifiée, textes échappés
  const order = verified.order;
  const items = verified.items;
  const shipping = order.shippingAddress || {};
  const zip = shipping.postalCode || shipping.zip || "";
  const addressText = cleanText(
    [shipping.street, shipping.city].filter(Boolean).join(", ") + (zip ? " " + zip : ""),
    200
  ) || "Non renseignée";
  const customerName = cleanText(order.customerName || "", 80);
  const customerPhone = normalizePhone(order.customerPhone);
  const customerEmail = typeof order.customerEmail === "string" && EMAIL_REGEX.test(order.customerEmail.trim())
    ? order.customerEmail.trim()
    : null;

  const itemRowsHtml = (list) => list
    .map((i) => `<tr>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;">${escapeHtml(i.productName)}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:center;">${i.quantity}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right;">₪${(i.price * i.quantity).toFixed(0)}</td>
    </tr>`)
    .join("");

  // WhatsApp de confirmation client via Twilio
  if (client && customerPhone) {
    try {
      const body = cleanText(
        `✅ Commande CupiDog confirmée ! Réf: ${orderId} — Total: ₪${verified.total.toFixed(0)} — Livraison : ${addressText}`,
        300
      );
      await client.messages.create({
        from: twilioFrom,
        to: `whatsapp:${customerPhone}`,
        body,
      });
      console.log(`📱 WhatsApp client envoyé (commande ${orderId}, ${maskPhone(customerPhone)})`);
    } catch (smsErr) {
      console.error(`❌ Erreur WhatsApp Twilio (commande ${orderId}):`, smsErr.message);
    }
  } else if (order.customerPhone) {
    console.warn(`Téléphone client invalide, WhatsApp non envoyé (commande ${orderId})`);
  }

  // Push notifications + e-mails vendeurs
  try {
    const sellerIds = [...new Set(items.map((i) => i.sellerId).filter(Boolean))];

    await Promise.all(sellerIds.map(async (sellerId) => {
      try {
        const [sellerDoc, sellerProDoc] = await Promise.all([
          db.collection("users").doc(sellerId).get(),
          db.collection("professional_accounts").doc(sellerId).get(),
        ]);
        const sellerData = sellerDoc.data() || {};
        const sellerProData = sellerProDoc.data() || {};
        const sellerItems = items.filter((i) => i.sellerId === sellerId);
        const sellerTotal = sellerItems.reduce((sum, i) => sum + i.price * i.quantity, 0);

        // Push notification (seulement si pushToken présent)
        const pushToken = sellerData.pushToken;
        if (pushToken) {
          const body = sellerItems.length === 1
            ? `${cleanText(sellerItems[0].productName, 60)} x${sellerItems[0].quantity} — ₪${sellerTotal.toFixed(0)}`
            : `${sellerItems.length} articles — ₪${sellerTotal.toFixed(0)}`;
          await admin.messaging().send({
            token: pushToken,
            notification: { title: "🛒 Nouvelle commande !", body },
            data: { type: "new_order", orderId: String(orderId) },
          });
        }

        // Email vendeur — priorité : professional_accounts, fallback : users
        const sellerEmail = sellerProData.email || sellerData.email;
        if (sellerEmail && gmailEmail && EMAIL_REGEX.test(String(sellerEmail).trim())) {
          await transporter.sendMail({
            from: "CupiDog <" + gmailEmail + ">",
            to: String(sellerEmail).trim(),
            subject: `🛒 Nouvelle commande CupiDog - ${orderId}`,
            html: `
              <div style="font-family:sans-serif;line-height:1.6;max-width:560px;">
                <h1 style="color:#FF6B6B;">🛒 Nouvelle commande !</h1>
                <p>Bonjour,</p>
                <p>Vous avez reçu une nouvelle commande sur <strong>CupiDog</strong>.</p>
                <p><strong>Référence :</strong> ${escapeHtml(orderId)}</p>
                <h3 style="margin-bottom:4px;">Produits commandés</h3>
                <table style="width:100%;border-collapse:collapse;font-size:14px;">
                  <thead>
                    <tr style="background:#f5f5f5;">
                      <th style="padding:6px 8px;text-align:left;">Produit</th>
                      <th style="padding:6px 8px;">Qté</th>
                      <th style="padding:6px 8px;text-align:right;">Montant</th>
                    </tr>
                  </thead>
                  <tbody>${itemRowsHtml(sellerItems)}</tbody>
                  <tfoot>
                    <tr>
                      <td colspan="2" style="padding:8px;font-weight:bold;">Total</td>
                      <td style="padding:8px;font-weight:bold;text-align:right;">₪${sellerTotal.toFixed(0)}</td>
                    </tr>
                  </tfoot>
                </table>
                <hr style="margin:16px 0;">
                <h3 style="margin-bottom:4px;">Adresse de livraison</h3>
                <p style="margin:0;">${escapeHtml(addressText)}</p>
                <h3 style="margin-bottom:4px;margin-top:16px;">Coordonnées client</h3>
                <p style="margin:0;"><strong>Nom :</strong> ${escapeHtml(customerName || "Non renseigné")}</p>
                <p style="margin:0;"><strong>Téléphone :</strong> ${escapeHtml(customerPhone || "Non renseigné")}</p>
                <hr style="margin:16px 0;">
                <p><em>Email envoyé automatiquement par CupiDog</em></p>
              </div>
            `,
          });
          console.log(`📧 Email vendeur envoyé (commande ${orderId}, vendeur ${sellerId})`);
        }
      } catch (sellerErr) {
        console.error(`❌ Erreur notification vendeur ${sellerId}:`, sellerErr.message);
      }
    }));
  } catch (notifErr) {
    console.error("❌ Erreur notifications vendeurs:", notifErr.message);
  }

  // Email de confirmation client
  if (customerEmail && gmailEmail) {
    try {
      await transporter.sendMail({
        from: "CupiDog <" + gmailEmail + ">",
        to: customerEmail,
        subject: "✅ Votre commande CupiDog est confirmée !",
        html: `
          <div style="font-family:sans-serif;line-height:1.6;max-width:560px;">
            <h1 style="color:#FF6B6B;">✅ Commande confirmée !</h1>
            <p>Bonjour <strong>${escapeHtml(customerName)}</strong>,</p>
            <p>Merci pour votre commande sur <strong>CupiDog</strong>. Elle a bien été enregistrée et sera traitée dans les plus brefs délais.</p>
            <p><strong>Numéro de commande :</strong> ${escapeHtml(orderId)}</p>
            <h3 style="margin-bottom:4px;">Récapitulatif</h3>
            <table style="width:100%;border-collapse:collapse;font-size:14px;">
              <thead>
                <tr style="background:#f5f5f5;">
                  <th style="padding:6px 8px;text-align:left;">Produit</th>
                  <th style="padding:6px 8px;">Qté</th>
                  <th style="padding:6px 8px;text-align:right;">Montant</th>
                </tr>
              </thead>
              <tbody>${itemRowsHtml(items)}</tbody>
              <tfoot>
                <tr>
                  <td colspan="2" style="padding:8px;font-weight:bold;">Total payé</td>
                  <td style="padding:8px;font-weight:bold;text-align:right;">₪${verified.total.toFixed(0)}</td>
                </tr>
              </tfoot>
            </table>
            <hr style="margin:16px 0;">
            <h3 style="margin-bottom:4px;">Adresse de livraison</h3>
            <p style="margin:0;">${escapeHtml(addressText)}</p>
            <br>
            <p>À très vite,</p>
            <p>L'équipe CupiDog 🐾</p>
            <hr style="margin:16px 0;">
            <p><em>Email envoyé automatiquement par CupiDog</em></p>
          </div>
        `,
      });
      console.log(`📧 Email confirmation client envoyé (commande ${orderId})`);
    } catch (emailErr) {
      console.error(`❌ Erreur email client (commande ${orderId}):`, emailErr.message);
    }
  } else if (order.customerEmail) {
    console.warn(`E-mail client invalide, confirmation non envoyée (commande ${orderId})`);
  }

  return { success: true, orderId, confirmation, amount: verified.total };
});

// ========================================
// FUNCTION 7b : Alerte admin pour les commandes bloquées en "payment_processing"
// (plus de 15 minutes, par exemple si la fonction s'est arrêtée pendant le paiement)
// ========================================
exports.checkStuckMarketplaceOrders = functions.pubsub
  .schedule("every 30 minutes")
  .timeZone("Asia/Jerusalem")
  .onRun(async () => {
    try {
      const db = admin.firestore();
      const snap = await db.collection("marketplace_orders")
        .where("status", "==", "payment_processing")
        .get();

      const limit = Date.now() - 15 * 60 * 1000;
      const stuck = snap.docs.filter((d) => {
        const o = d.data() || {};
        const attempt = o.paymentAttemptAt?.toDate ? o.paymentAttemptAt.toDate().getTime() : 0;
        return attempt < limit && !o.stuckAlertSentAt;
      });

      if (stuck.length === 0) return null;

      await sendAdminAlert(`⚠️ CupiDog : ${stuck.length} commande(s) bloquée(s) en paiement`, [
        "Ces commandes sont en 'payment_processing' depuis plus de 15 minutes :",
        ...stuck.map((d) => {
          const o = d.data() || {};
          const attempt = o.paymentAttemptAt?.toDate ? o.paymentAttemptAt.toDate().toISOString() : "?";
          return `• ${d.id} — tentative : ${attempt}${o.paymentError ? " — " + o.paymentError : ""}`;
        }),
        "Vérifier dans l'interface Tranzila si le débit a eu lieu, puis passer la commande en 'paid' ou la remettre en 'pending'.",
      ]);

      await Promise.all(stuck.map((d) => d.ref.update({
        stuckAlertSentAt: admin.firestore.FieldValue.serverTimestamp(),
      })));
      return null;
    } catch (error) {
      console.error("❌ Erreur checkStuckMarketplaceOrders:", error.message);
      return null;
    }
  });

// ========================================
// FUNCTION 7 : Génération des factures mensuelles
// ========================================
exports.generateMonthlyInvoices = functions.pubsub
  .schedule('0 0 1 * *')
  .timeZone('Asia/Jerusalem')
  .onRun(async (context) => {
    try {
      const db = admin.firestore();
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
      const end = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);

      const proSnapshot = await db.collection('professional_accounts').where('status', '==', 'approved').get();
      const proDocs = proSnapshot.docs.filter(doc => {
        const data = doc.data() || {};
        const activityType = (data.activityType || '').toLowerCase();
        return activityType === 'service_provider' || activityType === 'seller' || activityType === 'vendeur';
      });

      for (const proDoc of proDocs) {
        const proId = proDoc.id;
        const proData = proDoc.data() || {};
        const email = proData.email || '';
        const companyName = proData.companyName || 'Professionnel';
        const activityType = (proData.activityType || '').toLowerCase();

        if (activityType === 'service_provider') {
          const leadsQuery = await db.collection('marketplace_leads')
            .where('providerId', '==', proId)
            .where('createdAt', '>=', start)
            .where('createdAt', '<', end)
            .get();

          const leadItems = leadsQuery.docs.map(leadDoc => {
            const lead = leadDoc.data() || {};
            return {
              leadId: leadDoc.id,
              customerName: lead.customerName || 'Client',
              date: lead.createdAt?.toDate ? lead.createdAt.toDate() : null,
              // Montant réellement débité ; leadPrice (envoyé par l'app) seulement pour les anciens leads
              amount: Number(lead.amountCharged ?? lead.leadPrice ?? 0),
            };
          });

          const subtotal = leadItems.reduce((sum, item) => sum + (item.amount || 0), 0);
          const monthlyPlanAmount = (proData.subscriptionPlan === 'pro_plus' || proData.subscriptionPlan === 'pro+') ? 299 : (proData.subscriptionPlan === 'pro' ? 159 : 0);
          const totalHt = subtotal + monthlyPlanAmount;

          const invoiceNumber = `FAC-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-${proId.slice(-6)}`;

          const invoiceRef = db.collection('invoices').doc();
          await invoiceRef.set({
            userId: proId,
            documentType: 'קבלה',
            type: 'monthly_pro_invoice',
            invoiceNumber,
            providerId: proId,
            providerName: companyName,
            periodStart: start,
            periodEnd: end,
            leadCount: leadItems.length,
            leadItems,
            leadsSubtotal: subtotal,
            subscriptionPlan: proData.subscriptionPlan || 'freemium',
            subscriptionAmount: monthlyPlanAmount,
            total: totalHt,
            currency: 'ILS',
            status: 'unpaid',
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          });

          if (email && gmailEmail) {
            const leadsHtml = leadItems.length > 0
              ? leadItems.map(item => `
                <tr>
                  <td style="padding:6px 8px;border-bottom:1px solid #eee;">${item.customerName}</td>
                  <td style="padding:6px 8px;border-bottom:1px solid #eee;">${item.date ? item.date.toLocaleDateString('fr-FR') : 'N/A'}</td>
                  <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right;">₪${Number(item.amount).toFixed(0)}</td>
                </tr>`).join('')
              : '<tr><td colspan="3" style="padding:8px;">Aucun lead ce mois-ci</td></tr>';

            await transporter.sendMail({
              from: 'CupiDog <' + gmailEmail + '>',
              to: email,
              subject: `🧾 קבלה חודשית CupiDog - ${invoiceNumber}`,
              html: `
                <div style="font-family:sans-serif;line-height:1.6;max-width:600px;">
                  <h2 style="color:#FF6B6B;">קבלה חודשית CupiDog</h2>
                  <p>Bonjour <strong>${companyName}</strong>,</p>
                  <p>Votre reçu mensuel pour le mois écoulé a été généré.</p>
                  <p><strong>Numéro :</strong> ${invoiceNumber}</p>
                  <table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:12px;">
                    <thead>
                      <tr style="background:#f5f5f5;">
                        <th style="padding:6px 8px;text-align:left;">Client</th>
                        <th style="padding:6px 8px;text-align:left;">Date</th>
                        <th style="padding:6px 8px;text-align:right;">Montant</th>
                      </tr>
                    </thead>
                    <tbody>${leadsHtml}</tbody>
                  </table>
                  <p style="margin-top:12px;"><strong>Abonnement :</strong> ₪${monthlyPlanAmount.toFixed(0)}</p>
                  <p><strong>TVA :</strong> 0%</p>
                  <p><strong>Total HT :</strong> ₪${totalHt.toFixed(0)}</p>
                  <hr style="margin:16px 0;">
                  <p><strong>Nom :</strong> Eliyahou Bialik</p>
                  <p><strong>ת.ז :</strong> (à renseigner)</p>
                  <p><strong>פטור ממע"מ - עוסק פטור</strong></p>
                  <p><em>Email envoyé automatiquement par CupiDog</em></p>
                </div>
              `,
            });
          }
        }

        if (activityType === 'seller' || activityType === 'vendeur') {
          const ordersSnapshot = await db.collection('marketplace_orders').get();
          const sales = [];
          let totalSales = 0;

          ordersSnapshot.forEach(orderDoc => {
            const order = orderDoc.data() || {};
            const createdAt = order.createdAt?.toDate ? order.createdAt.toDate() : null;
            if (!createdAt || createdAt < start || createdAt >= end) return;
            if (!Array.isArray(order.items)) return;

            order.items.forEach(item => {
              if (item.sellerId !== proId) return;
              const itemTotal = Number(item.price || 0) * Number(item.quantity || 0);
              const commission = itemTotal * 0.15;
              sales.push({
                orderId: orderDoc.id,
                productName: item.productName || 'Produit',
                quantity: item.quantity || 0,
                total: itemTotal,
                commission,
              });
              totalSales += itemTotal;
            });
          });

          const commissionTotal = totalSales * 0.15;
          const totalHt = commissionTotal;
          const invoiceNumber = `FAC-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-${proId.slice(-6)}`;

          const invoiceRef = db.collection('invoices').doc();
          await invoiceRef.set({
            userId: proId,
            documentType: 'קבלה',
            type: 'monthly_seller_invoice',
            invoiceNumber,
            sellerId: proId,
            sellerName: companyName,
            periodStart: start,
            periodEnd: end,
            sales,
            salesTotal: totalSales,
            commissionRate: 0.15,
            commissionAmount: commissionTotal,
            total: totalHt,
            currency: 'ILS',
            status: 'unpaid',
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          });

          if (email && gmailEmail) {
            const salesHtml = sales.length > 0
              ? sales.map(item => `
                <tr>
                  <td style="padding:6px 8px;border-bottom:1px solid #eee;">${item.productName}</td>
                  <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:center;">${item.quantity}</td>
                  <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right;">₪${Number(item.total).toFixed(0)}</td>
                </tr>`).join('')
              : '<tr><td colspan="3" style="padding:8px;">Aucune vente ce mois-ci</td></tr>';

            await transporter.sendMail({
              from: 'CupiDog <' + gmailEmail + '>',
              to: email,
              subject: `🧾 קבלה חודשית vendeur CupiDog - ${invoiceNumber}`,
              html: `
                <div style="font-family:sans-serif;line-height:1.6;max-width:600px;">
                  <h2 style="color:#FF6B6B;">קבלה חודשית vendeur CupiDog</h2>
                  <p>Bonjour <strong>${companyName}</strong>,</p>
                  <p>Votre reçu mensuel de vente a été généré.</p>
                  <p><strong>Numéro :</strong> ${invoiceNumber}</p>
                  <table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:12px;">
                    <thead>
                      <tr style="background:#f5f5f5;">
                        <th style="padding:6px 8px;text-align:left;">Produit</th>
                        <th style="padding:6px 8px;text-align:center;">Qté</th>
                        <th style="padding:6px 8px;text-align:right;">Montant</th>
                      </tr>
                    </thead>
                    <tbody>${salesHtml}</tbody>
                  </table>
                  <p style="margin-top:12px;"><strong>Commission CupiDog 15% :</strong> ₪${commissionTotal.toFixed(0)}</p>
                  <p><strong>TVA :</strong> 0%</p>
                  <p><strong>Total HT :</strong> ₪${totalHt.toFixed(0)}</p>
                  <hr style="margin:16px 0;">
                  <p><strong>Nom :</strong> Eliyahou Bialik</p>
                  <p><strong>ת.ז :</strong> (à renseigner)</p>
                  <p><strong>פטור ממע"מ - עוסק פטור</strong></p>
                  <p><em>Email envoyé automatiquement par CupiDog</em></p>
                </div>
              `,
            });
          }
        }
      }

      return null;
    } catch (error) {
      console.error('❌ Erreur generateMonthlyInvoices:', error);
      return null;
    }
  });

// ========================================
// FUNCTION 8 : Vérifier abonnements (24h)
// ========================================
exports.checkExpiringSubscriptions = functions.pubsub
  .schedule('every 24 hours')
  .timeZone('Asia/Jerusalem')
  .onRun(async (context) => {
    try {
      const threeDaysFromNow = new Date();
      threeDaysFromNow.setDate(threeDaysFromNow.getDate() + 3);

      const profilesSnap = await admin.firestore().collection('profiles').get();
      const notifications = [];

      for (const profileDoc of profilesSnap.docs) {
        const profileData = profileDoc.data();
        if (profileData.abonnement && profileData.abonnement !== 'gratuit') {
          const expirationDate = profileData.subscriptionEndDate?.toDate();
          if (expirationDate && expirationDate <= threeDaysFromNow && expirationDate > new Date()) {
            const userDoc = await admin.firestore().collection('users').doc(profileData.uid).get();
            const pushToken = userDoc.data()?.pushToken;
            if (pushToken) {
              const daysLeft = Math.ceil((expirationDate - new Date()) / (1000 * 60 * 60 * 24));
              notifications.push(admin.messaging().send({
                token: pushToken,
                notification: { title: '⏰ Abonnement', body: `Plus que ${daysLeft} jour(s) restants.` },
                data: { type: 'subscription_expiring', daysLeft: daysLeft.toString() }
              }));
            }
          }
        }
      }
      await Promise.all(notifications);
      return null;
    } catch (error) {
      console.error('❌ Erreur abonnements:', error);
      return null;
    }
  });

// ========================================
// FUNCTION : Déplacement du justificatif hors de profiles (correction Storage 2b)
// L'ancienne version de l'app écrit profiles.legalDocumentUrl, lisible par tout
// utilisateur connecté. Le lien est copié dans un document privé, puis retiré du profil.
// - compte pro existant  => professional_accounts/{uid}.legalDocumentUrl
// - pas de compte pro    => professional_documents/{uid} (collection serveur, inaccessible
//   depuis l'app). On ne crée PAS professional_accounts ici : cela déclencherait
//   onNewProfessionalAccount et bloquerait la future inscription pro de l'ancienne version.
// ========================================
exports.onProfileLegalDoc = functions.firestore
  .document("profiles/{uid}")
  .onWrite(async (change, context) => {
    try {
      if (!change.after.exists) return null;
      const data = change.after.data() || {};
      const url = data.legalDocumentUrl;
      if (!url) return null;

      const uid = context.params.uid;
      const db = admin.firestore();
      const proRef = db.collection("professional_accounts").doc(uid);
      const docInfo = {
        legalDocumentUrl: url,
        legalDocumentVerified: data.legalDocumentVerified === true,
        legalDocumentMovedAt: admin.firestore.FieldValue.serverTimestamp(),
        legalDocumentActivityType: data.activityType || null,
      };

      const proSnap = await proRef.get();
      if (proSnap.exists) {
        await proRef.set(docInfo, { merge: true });
      } else {
        await db.collection("professional_documents").doc(uid).set(docInfo, { merge: true });
      }

      // Le lien est désormais conservé ailleurs : on le retire du profil public.
      await change.after.ref.update({
        legalDocumentUrl: admin.firestore.FieldValue.delete(),
      });

      console.log(`Justificatif de ${uid} déplacé hors de profiles (${proSnap.exists ? "professional_accounts" : "professional_documents"})`);
      return null;
    } catch (error) {
      console.error("❌ Erreur onProfileLegalDoc:", error);
      return null;
    }
  });

// ========================================
// AVIS (correction I6, 30.11.2026) : note et nombre d'avis d'un service recalculés
// par le serveur à chaque avis créé ou modifié. Un seul avis compté par lead (le plus ancien).
// ========================================
exports.onReviewWrite = functions.firestore
  .document("marketplace_reviews/{reviewId}")
  .onWrite(async (change) => {
    try {
      const data = change.after.exists ? change.after.data() : change.before.data();
      const serviceId = data && typeof data.serviceId === "string" ? data.serviceId : "";
      if (!serviceId || serviceId.includes("/")) return null;

      const db = admin.firestore();
      const serviceRef = db.collection("marketplace_services").doc(serviceId);
      const serviceSnap = await serviceRef.get();
      if (!serviceSnap.exists) return null;

      const reviewsSnap = await db.collection("marketplace_reviews").where("serviceId", "==", serviceId).get();
      const byLead = {};
      reviewsSnap.docs.forEach((d) => {
        const r = d.data() || {};
        const rating = Number(r.rating);
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) return;
        const key = r.leadId ? `lead_${r.leadId}` : `review_${d.id}`;
        const created = r.createdAt && r.createdAt.toMillis ? r.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        if (!byLead[key] || created < byLead[key].created) byLead[key] = { rating, created };
      });

      const ratings = Object.values(byLead).map((x) => x.rating);
      const count = ratings.length;
      const average = count ? Math.round((ratings.reduce((s, n) => s + n, 0) / count) * 10) / 10 : 0;

      await serviceRef.update({
        rating: average,
        reviewsCount: count,
        ratingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return null;
    } catch (error) {
      console.error("❌ Erreur onReviewWrite:", error.message);
      return null;
    }
  });

// ========================================
// PARRAINAGE (correction I6, 30.11.2026) : le code saisi à l'onboarding (profiles.usedReferralCode)
// est validé par le serveur. Le filleul ne compte qu'une fois l'onboarding terminé et le
// téléphone ou l'e-mail vérifié. Un filleul ne compte qu'une seule fois (referral_uses/{uid}).
// ========================================
// Récompenses du parrain selon son nouveau total de points (mêmes paliers que utils/referral.js)
const REFERRAL_REWARDS = {
  10: { freeLeadsEarned: 2 },
  25: { boostsEarned: 1 },
  50: { freeMonthsEarned: 1 },
  60: { freeLeadsEarned: 2 },
  75: { boostsEarned: 1 },
  100: { freeMonthsEarned: 1 },
};

async function isAccountVerified(uid, profile) {
  if (profile.phoneVerified === true) return true; // écrit par le serveur (verifyOTP), protégé par la règle C4
  try {
    const userRecord = await admin.auth().getUser(uid);
    return userRecord.emailVerified === true || Boolean(userRecord.phoneNumber);
  } catch (err) {
    return false;
  }
}

// Renvoie "skip", "pending", "rejected", "already" ou "applied"
async function processReferralForProfile(uid, profile, profileRef) {
  const code = typeof profile.usedReferralCode === "string" ? profile.usedReferralCode.trim() : "";
  if (!code || profile.referralAppliedAt || ["applied", "rejected"].includes(profile.referralStatus)) {
    return "skip";
  }

  if (profile.onboardingCompleted !== true || !(await isAccountVerified(uid, profile))) {
    if (profile.referralStatus !== "pending_verification") {
      await profileRef.update({ referralStatus: "pending_verification" });
    }
    return "pending";
  }

  const db = admin.firestore();
  const referralSnap = await db.collection("referrals").where("code", "==", code).limit(1).get();
  if (referralSnap.empty) {
    await profileRef.update({ referralStatus: "rejected", referralRejectReason: "code_not_found" });
    return "rejected";
  }

  const referralRef = referralSnap.docs[0].ref;
  const useRef = db.collection("referral_uses").doc(uid);
  const ts = admin.firestore.FieldValue.serverTimestamp();

  return db.runTransaction(async (tx) => {
    const [useSnap, referralDoc, profileSnap] = await Promise.all([
      tx.get(useRef), tx.get(referralRef), tx.get(profileRef),
    ]);
    const current = profileSnap.exists ? profileSnap.data() || {} : {};
    if (useSnap.exists || current.referralAppliedAt) return "already";

    const referral = referralDoc.data() || {};
    if (referral.referrerId === uid) {
      tx.update(profileRef, { referralStatus: "rejected", referralRejectReason: "own_code" });
      return "rejected";
    }

    const newPoints = Number(referral.points || 0) + 1;
    const updates = {
      points: admin.firestore.FieldValue.increment(1),
      totalReferrals: admin.firestore.FieldValue.increment(1),
      updatedAt: ts,
    };
    const reward = REFERRAL_REWARDS[newPoints];
    if (reward) {
      Object.entries(reward).forEach(([field, value]) => {
        updates[field] = admin.firestore.FieldValue.increment(value);
      });
    }

    tx.update(referralRef, updates);
    tx.set(useRef, { referralId: referralRef.id, referrerId: referral.referrerId || null, code, createdAt: ts });
    tx.set(referralRef.collection("history").doc(uid), {
      referredUserId: uid,
      referredUserName: cleanText(current.name || "", 80),
      createdAt: ts,
    });

    const profileUpdate = { referralStatus: "applied", referralAppliedAt: ts };
    if (!current.referredBy) profileUpdate.referredBy = referral.referrerId || null;
    if (!current.referredByCode) profileUpdate.referredByCode = code;
    if (!current.freeBoosts) profileUpdate.freeBoosts = 1;
    tx.update(profileRef, profileUpdate);
    return "applied";
  });
}

exports.applyReferralCode = functions.firestore
  .document("profiles/{uid}")
  .onWrite(async (change, context) => {
    if (!change.after.exists) return null;
    const after = change.after.data() || {};
    if (!after.usedReferralCode || after.referralAppliedAt) return null;
    try {
      const result = await processReferralForProfile(context.params.uid, after, change.after.ref);
      if (result !== "skip") console.log(`Parrainage ${context.params.uid.slice(0, 4)}… : ${result}`);
    } catch (error) {
      console.error("❌ Erreur applyReferralCode:", error.message);
    }
    return null;
  });

// Reprise des filleuls en attente de vérification (e-mail vérifié plus tard, etc.)
exports.processPendingReferrals = functions.pubsub
  .schedule("every 6 hours")
  .timeZone("Asia/Jerusalem")
  .onRun(async () => {
    try {
      const db = admin.firestore();
      const snap = await db.collection("profiles")
        .where("referralStatus", "==", "pending_verification")
        .limit(200)
        .get();
      let applied = 0;
      for (const d of snap.docs) {
        try {
          const result = await processReferralForProfile(d.id, d.data() || {}, d.ref);
          if (result === "applied") applied++;
        } catch (err) {
          console.error(`Parrainage en attente ${d.id.slice(0, 4)}… :`, err.message);
        }
      }
      if (snap.size) console.log(`Parrainages en attente : ${snap.size}, validés : ${applied}`);
      return null;
    } catch (error) {
      console.error("❌ Erreur processPendingReferrals:", error.message);
      return null;
    }
  });

// ========================================
// SUPPRESSION DE COMPTE (02.12.2026)
// deleteMyAccount (l'utilisateur) et adminDeleteAccount (admin, demandes reçues par e-mail
// ou via cupidog.app/delete-account.html) suivent le même chemin : deleteUserAccountData.
// - Supprimé : compte, profil, chiens, photos, likes, matches, conversations (pour les deux),
//   services, produits, boosts en cours, documents pro, carte enregistrée, parrainage, quotas.
// - Anonymisé : leads, avis.
// - Conservé (comptabilité) : factures, commandes, abonnements, achats de boosts ;
//   identité de facturation d'un pro archivée (réservée à l'admin) pendant la durée légale.
// ========================================

// Réglages comptables (à confirmer avec le comptable ; faciles à changer ici)
const ACCOUNTING_RETENTION_YEARS = 7;
const KEEP_CUSTOMER_NAME_IN_ACCOUNTING = true; // nom du client gardé dans commandes et factures

const ADMIN_UIDS = ["pNoNYjpzYeW1rnQiStF0RYJSiVJ2", "NpQIlnKvd8fUmDnYpdiiekitAl52"]; // mêmes que firestore.rules
const RECENT_LOGIN_MAX_MS = 5 * 60 * 1000;
const DELETED_USER_LABEL = "Utilisateur supprimé";

// Supprime (ou met à jour) tous les documents d'une requête, par lots de 400
async function deleteByQuery(db, query) {
  let total = 0;
  for (;;) {
    const snap = await query.limit(400).get();
    if (snap.empty) return total;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    total += snap.size;
    if (snap.size < 400) return total;
  }
}

async function updateByQuery(db, query, data) {
  const snap = await query.get();
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    snap.docs.slice(i, i + 400).forEach((d) => batch.update(d.ref, data));
    await batch.commit();
  }
  return snap.size;
}

async function deleteStoragePrefix(bucket, prefix) {
  try {
    await bucket.deleteFiles({ prefix, force: true });
  } catch (err) {
    if (err.code !== 404) throw err;
  }
}

// Chemin Storage d'une URL de téléchargement Firebase ("…/o/<chemin encodé>?alt=media…")
function storagePathFromUrl(url) {
  const match = String(url || "").match(/\/o\/([^?]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

// Commandes payées mais pas encore livrées où l'utilisateur est vendeur
async function hasOpenSellerOrders(db, uid) {
  const snap = await db.collection("marketplace_orders")
    .where("sellerIds", "array-contains", uid)
    .where("status", "in", ["paid", "payment_processing"])
    .limit(1)
    .get();
  return !snap.empty;
}

const ACCOUNT_DELETED_MESSAGES = {
  fr: { subject: "Votre compte CupiDog a été supprimé", body: "Votre compte CupiDog et vos données personnelles ont été supprimés. Les pièces comptables (factures, commandes) sont conservées pendant la durée légale. Pour toute question : support@cupidog.app" },
  en: { subject: "Your CupiDog account has been deleted", body: "Your CupiDog account and personal data have been deleted. Accounting records (invoices, orders) are kept for the legal retention period. Questions: support@cupidog.app" },
  he: { subject: "חשבון CupiDog שלך נמחק", body: "חשבון CupiDog שלך והמידע האישי שלך נמחקו. מסמכים חשבונאיים (חשבוניות, הזמנות) נשמרים למשך התקופה הנדרשת בחוק. לשאלות: support@cupidog.app" },
  ru: { subject: "Ваш аккаунт CupiDog удалён", body: "Ваш аккаунт CupiDog и личные данные удалены. Бухгалтерские документы (счета, заказы) хранятся в течение установленного законом срока. Вопросы: support@cupidog.app" },
};

async function sendAccountDeletedEmail(email, locale) {
  if (!email || !gmailEmail || !EMAIL_REGEX.test(email)) return;
  const lang = String(locale || "").slice(0, 2).toLowerCase();
  const chosen = ACCOUNT_DELETED_MESSAGES[lang] ? [ACCOUNT_DELETED_MESSAGES[lang]] : [ACCOUNT_DELETED_MESSAGES.he, ACCOUNT_DELETED_MESSAGES.en];
  try {
    await transporter.sendMail({
      from: "CupiDog <" + gmailEmail + ">",
      to: email,
      subject: chosen.map((m) => m.subject).join(" / "),
      html: `<div style="font-family:sans-serif;line-height:1.6;">${chosen.map((m) => `<p>${escapeHtml(m.body)}</p>`).join("")}</div>`,
    });
  } catch (err) {
    console.error("E-mail de confirmation de suppression :", err.message);
  }
}

// Suppression complète. Chaque étape est notée dans account_deletions/{uid} :
// en cas d'erreur, l'admin peut relancer sans refaire les étapes déjà faites.
async function deleteUserAccountData(uid, requestedBy) {
  const db = admin.firestore();
  const bucket = admin.storage().bucket();
  const ts = admin.firestore.FieldValue.serverTimestamp();
  const logRef = db.collection("account_deletions").doc(uid);
  const logSnap = await logRef.get();
  const done = (logSnap.exists && logSnap.data().steps) || {};

  await logRef.set({ status: "in_progress", requestedBy, startedAt: ts }, { merge: true });

  const step = async (name, fn) => {
    if (done[name]) return;
    const result = await fn();
    await logRef.set({ steps: { [name]: { at: ts, result: result === undefined ? true : result } } }, { merge: true });
  };

  // Informations nécessaires avant suppression (jamais écrites dans le journal)
  const profileSnap = await db.collection("profiles").doc(uid).get();
  const profile = profileSnap.exists ? profileSnap.data() || {} : {};
  let authEmail = null;
  try {
    const userRecord = await admin.auth().getUser(uid);
    authEmail = userRecord.email || null;
  } catch (err) {
    if (err.code !== "auth/user-not-found") throw err;
  }

  // 1. Bloquer le compte pendant la suppression
  await step("auth_disabled", async () => {
    try {
      await admin.auth().updateUser(uid, { disabled: true });
      await admin.auth().revokeRefreshTokens(uid);
    } catch (err) {
      if (err.code !== "auth/user-not-found") throw err;
    }
  });

  // 2. Compte pro : identité de facturation archivée, puis document (avec la carte) supprimé
  await step("professional_account", async () => {
    const proRef = db.collection("professional_accounts").doc(uid);
    const proSnap = await proRef.get();
    if (proSnap.exists) {
      const pro = proSnap.data() || {};
      const purgeAfter = new Date();
      purgeAfter.setFullYear(purgeAfter.getFullYear() + ACCOUNTING_RETENTION_YEARS);
      await db.collection("deleted_accounts_archive").doc(uid).set({
        companyName: pro.companyName || pro.businessName || null,
        businessType: pro.businessType || null,
        osekNumber: pro.osekNumber || null,
        hpNumber: pro.hpNumber || null,
        street: pro.street || null,
        city: pro.city || null,
        postalCode: pro.postalCode || null,
        activityType: pro.activityType || null,
        archivedAt: ts,
        purgeAfter,
      });
      await proRef.delete(); // supprime aussi tranzilaToken et cardLastFourDigits
    }
    await db.collection("professional_documents").doc(uid).delete();
    return proSnap.exists ? "archived" : "none";
  });

  // 3. Services (et leurs avis), produits, boosts en cours
  await step("services", async () => {
    const snap = await db.collection("marketplace_services").where("providerId", "==", uid).get();
    for (const d of snap.docs) {
      await deleteByQuery(db, db.collection("marketplace_reviews").where("serviceId", "==", d.id));
      await db.collection("active_boosts").doc(`service_${d.id}`).delete();
      await d.ref.delete();
    }
    return snap.size;
  });

  await step("products", async () => {
    const snap = await db.collection("marketplace_products").where("sellerId", "==", uid).get();
    for (const d of snap.docs) {
      await deleteStoragePrefix(bucket, `products/${d.id}/`);
      await d.ref.delete();
    }
    await db.collection("active_boosts").doc(`seller_${uid}`).delete();
    return snap.size;
  });

  await step("dogs", async () => {
    const snap = await db.collection("users").doc(uid).collection("dogs").get();
    for (const d of snap.docs) {
      await db.collection("active_boosts").doc(`dog_${d.id}`).delete();
      await d.ref.delete();
    }
    await deleteByQuery(db, db.collection("active_boosts").where("ownerId", "==", uid));
    return snap.size;
  });

  // 4. Leads : anonymisés (pièces liées aux factures du prestataire)
  // Ancienne version (avant le 28.12.2026) : le coffre lead_contacts (créé le 22.12.2026) n'était
  // pas traité ; les coordonnées du client supprimé y restaient.
  // await step("leads", async () => {
  //   const asCustomer = await updateByQuery(db, db.collection("marketplace_leads").where("customerId", "==", uid), {
  //     customerName: DELETED_USER_LABEL,
  //     customerPhone: "",
  //     customerEmail: "",
  //     message: "",
  //     customerDeleted: true,
  //   });
  //   ... (suite identique pour les leads du prestataire)
  // });
  // Nouvelle version (28.12.2026) : coordonnées du coffre vidées comme dans le lead. Le coffre
  // n'est pas supprimé. S'il est un jour recopié dans le lead (nouvel essai de débit après mise
  // à jour de la carte du prestataire), il ne contient plus que le libellé « supprimé ».
  await step("leads", async () => {
    const asCustomer = await updateByQuery(db, db.collection("marketplace_leads").where("customerId", "==", uid), {
      customerName: DELETED_USER_LABEL,
      customerPhone: "",
      customerEmail: "",
      message: "",
      customerDeleted: true,
    });
    const vaults = await updateByQuery(db, db.collection("lead_contacts").where("customerId", "==", uid), {
      customerName: DELETED_USER_LABEL,
      customerPhone: "",
      customerEmail: "",
      customerDeleted: true,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    const providerSnap = await db.collection("marketplace_leads").where("providerId", "==", uid).get();
    for (let i = 0; i < providerSnap.docs.length; i += 400) {
      const batch = db.batch();
      providerSnap.docs.slice(i, i + 400).forEach((d) => {
        const open = ["pending", "contacted"].includes(d.data().status);
        batch.update(d.ref, {
          providerName: DELETED_USER_LABEL,
          providerDeleted: true,
          ...(open ? { status: "provider_deleted" } : {}),
        });
      });
      await batch.commit();
    }
    // Ancien (avant le 28.12.2026) : return { asCustomer, asProvider: providerSnap.size };
    return { asCustomer, vaults, asProvider: providerSnap.size };
  });

  // 5. Avis donnés : note gardée (moyenne du service), auteur anonymisé
  await step("reviews", async () => {
    return updateByQuery(db, db.collection("marketplace_reviews").where("customerId", "==", uid), {
      customerId: "deleted",
      customerDeleted: true,
    });
  });

  // 6. Commandes, factures, abonnements, boosts achetés : conservés (comptabilité), coordonnées effacées
  await step("accounting", async () => {
    const orderUpdate = {
      customerPhone: "",
      customerEmail: "",
      shippingAddress: { street: "", city: "", postalCode: "", notes: "" },
      customerDeleted: true,
      ...(KEEP_CUSTOMER_NAME_IN_ACCOUNTING ? {} : { customerName: DELETED_USER_LABEL }),
    };
    const orders = await updateByQuery(db, db.collection("marketplace_orders").where("customerId", "==", uid), orderUpdate);
    let invoices = 0;
    if (!KEEP_CUSTOMER_NAME_IN_ACCOUNTING) {
      invoices = await updateByQuery(db, db.collection("invoices").where("customerId", "==", uid), {
        customerName: DELETED_USER_LABEL,
      });
    }
    const noCard = { lastFourDigits: admin.firestore.FieldValue.delete(), customerDeleted: true };
    const subscriptions = await updateByQuery(db, db.collection("subscriptions").where("userId", "==", uid), noCard);
    const boosts = await updateByQuery(db, db.collection("boosts").where("userId", "==", uid), noCard);
    return { orders, invoices, subscriptions, boosts };
  });

  // 7. Conversations (option A : supprimées pour les deux), likes, matches, notifications
  await step("conversations", async () => {
    const snap = await db.collection("conversations").where("participants", "array-contains", uid).get();
    for (const d of snap.docs) {
      await deleteByQuery(db, d.ref.collection("messages"));
      await d.ref.delete();
    }
    return snap.size;
  });

  await step("likes_matches_notifications", async () => {
    const likes = (await deleteByQuery(db, db.collection("likes").where("fromUserId", "==", uid)))
      + (await deleteByQuery(db, db.collection("likes").where("toOwnerId", "==", uid)));
    const matches = (await deleteByQuery(db, db.collection("matches").where("users", "array-contains", uid)))
      + (await deleteByQuery(db, db.collection("matches").where("user1", "==", uid)))
      + (await deleteByQuery(db, db.collection("matches").where("user2", "==", uid)));
    const notifications = await deleteByQuery(db, db.collection("notifications").where("userId", "==", uid));
    return { likes, matches, notifications };
  });

  // 8. Parrainage : son code supprimé ; sa trace de filleul anonymisée chez son parrain
  await step("referrals", async () => {
    const snap = await db.collection("referrals").where("referrerId", "==", uid).get();
    for (const d of snap.docs) {
      await deleteByQuery(db, d.ref.collection("history"));
      await d.ref.delete();
    }
    const useSnap = await db.collection("referral_uses").doc(uid).get();
    if (useSnap.exists && useSnap.data().referralId) {
      const historyRef = db.collection("referrals").doc(useSnap.data().referralId).collection("history").doc(uid);
      if ((await historyRef.get()).exists) {
        await historyRef.update({ referredUserName: DELETED_USER_LABEL, referredUserDeleted: true });
      }
    }
    // referral_uses/{uid} est conservé (uid seul) : empêche de compter deux fois le même filleul
    return snap.size;
  });

  // 9. Quotas des leads
  await step("lead_quotas", async () => {
    return (await deleteByQuery(db, db.collection("lead_quota").where("customerId", "==", uid)))
      + (await deleteByQuery(db, db.collection("lead_pairs").where("customerId", "==", uid)))
      + (await deleteByQuery(db, db.collection("lead_pairs").where("providerId", "==", uid)));
  });

  // 10. Fichiers Storage
  await step("storage", async () => {
    const prefixes = [
      `profiles/${uid}_`, `profilePhotos/${uid}/`, `dogs/${uid}/`, `services/${uid}/`,
      `products/${uid}/`, `professional/logos/${uid}/`, `professional/documents/${uid}/`,
      `documents/${uid}_legal_`, `users/${uid}/`,
    ];
    for (const prefix of prefixes) await deleteStoragePrefix(bucket, prefix);

    // Ancienne photo de profil sans uid dans le chemin (profilePhotos/{date}.jpg) :
    // supprimée seulement si aucun autre profil ne l'utilise.
    const photoPath = storagePathFromUrl(profile.photoUrl);
    if (photoPath && photoPath.startsWith("profilePhotos/") && !photoPath.includes(`/${uid}/`)) {
      const others = await db.collection("profiles").where("photoUrl", "==", profile.photoUrl).get();
      if (others.docs.every((d) => d.id === uid)) {
        await bucket.file(photoPath).delete().catch((err) => {
          if (err.code !== 404) throw err;
        });
      }
    }
    return prefixes.length;
  });

  // 11. Profil et documents utilisateur
  await step("profile", async () => {
    await db.collection("users").doc(uid).delete();
    await db.collection("fcm_tokens").doc(uid).delete();
    await db.collection("profiles").doc(uid).delete();
  });

  // 12. Compte de connexion, en dernier
  await step("auth_deleted", async () => {
    try {
      await admin.auth().deleteUser(uid);
    } catch (err) {
      if (err.code !== "auth/user-not-found") throw err;
    }
  });

  await logRef.set({ status: "done", completedAt: ts }, { merge: true });
  await sendAccountDeletedEmail(authEmail || profile.email || null, profile.locale);
}

async function runAccountDeletion(uid, requestedBy) {
  try {
    await deleteUserAccountData(uid, requestedBy);
  } catch (error) {
    console.error(`❌ Suppression du compte ${uid.slice(0, 4)}… :`, error.message);
    await admin.firestore().collection("account_deletions").doc(uid).set({
      status: "failed",
      lastError: String(error.message || error).slice(0, 300),
      failedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true }).catch(() => {});
    await sendAdminAlert("⚠️ CupiDog : suppression de compte échouée", [
      `Compte : ${uid}`,
      `Demandée par : ${requestedBy}`,
      `Erreur : ${String(error.message || error).slice(0, 200)}`,
      "Relancer avec adminDeleteAccount (les étapes déjà faites ne sont pas refaites).",
    ]);
    throw new functions.https.HttpsError("internal", "deletion_failed");
  }
}

// ========================================
// FUNCTION : Suppression de son propre compte (appelée par l'app, Réglages)
// Codes : confirmation_required, requires_recent_login, open_orders, deletion_failed
// ========================================
exports.deleteMyAccount = functions
  .runWith({ timeoutSeconds: 300, memory: "512MB" })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError("unauthenticated", "Authentication required");
    }
    if (!data || data.confirm !== "DELETE") {
      throw new functions.https.HttpsError("failed-precondition", "confirmation_required");
    }

    // Connexion récente exigée (moins de 5 minutes)
    const authTime = Number(context.auth.token.auth_time || 0) * 1000;
    if (!authTime || Date.now() - authTime > RECENT_LOGIN_MAX_MS) {
      throw new functions.https.HttpsError("failed-precondition", "requires_recent_login");
    }

    const uid = context.auth.uid;
    if (await hasOpenSellerOrders(admin.firestore(), uid)) {
      throw new functions.https.HttpsError("failed-precondition", "open_orders");
    }

    await runAccountDeletion(uid, "self");
    return { success: true };
  });

// ========================================
// FUNCTION : Suppression d'un compte par l'admin (demande reçue par e-mail / page web)
// ========================================
exports.adminDeleteAccount = functions
  .runWith({ timeoutSeconds: 300, memory: "512MB" })
  .https.onCall(async (data, context) => {
    if (!context.auth || !ADMIN_UIDS.includes(context.auth.uid)) {
      throw new functions.https.HttpsError("permission-denied", "admin_only");
    }
    const { uid, confirm, ignoreOpenOrders } = data || {};
    if (typeof uid !== "string" || !uid || uid.includes("/") || confirm !== "DELETE") {
      throw new functions.https.HttpsError("invalid-argument", "uid_and_confirmation_required");
    }
    if (ADMIN_UIDS.includes(uid)) {
      throw new functions.https.HttpsError("failed-precondition", "cannot_delete_admin");
    }
    if (ignoreOpenOrders !== true && await hasOpenSellerOrders(admin.firestore(), uid)) {
      throw new functions.https.HttpsError("failed-precondition", "open_orders");
    }

    await runAccountDeletion(uid, `admin:${context.auth.uid}`);
    return { success: true };
  });

// ========================================
// FUNCTION : Effacement des archives de facturation après la durée légale (1er du mois)
// ========================================
exports.purgeExpiredAccountArchives = functions.pubsub
  .schedule("0 3 1 * *")
  .timeZone("Asia/Jerusalem")
  .onRun(async () => {
    try {
      const db = admin.firestore();
      const count = await deleteByQuery(db, db.collection("deleted_accounts_archive").where("purgeAfter", "<=", new Date()));
      if (count) console.log(`${count} archive(s) de facturation effacée(s) (durée légale dépassée)`);
      return null;
    } catch (error) {
      console.error("❌ Erreur purgeExpiredAccountArchives:", error.message);
      return null;
    }
  });

// ========================================
// REFONTE DES PRESTATAIRES — ÉTAPE 2, CÔTÉ SERVEUR (04.12.2026)
// - submitProApplication : fiche pro + carte, écrite entièrement par le serveur ;
//   vétérinaires en validation manuelle, autres catégories activées automatiquement.
// - updateProCard : ajout ou remplacement de la carte d'un pro (sans renvoyer le token).
// - onProfessionalAccountWrite : offre appliquée (Découverte tant que le premier mois n'est
//   pas payé), passage du profil en pro, code de parrainage, e-mail « compte activé ».
// - onServiceWrite : catégorie, offre, classement et prix des leads d'un service fixés par
//   le serveur ; service suspendu si sa catégorie n'est pas celle du compte pro.
// ========================================

const PRO_CATEGORIES = Object.keys(LEAD_PRICES);
const PLAN_RANKING = { pro_plus: 100, pro: 50, decouverte: 10 };

// Offre réellement appliquée : Pro / Pro+ seulement pendant une période payée (planPaidUntil,
// écrit plus tard par le débit mensuel) ; sinon Découverte.
function effectiveProPlan(pro) {
  const plan = normalizeProPlan(pro && pro.subscriptionPlan);
  if (plan === "decouverte") return plan;
  const paidUntil = pro.planPaidUntil && pro.planPaidUntil.toMillis ? pro.planPaidUntil.toMillis() : 0;
  return paidUntil > Date.now() ? plan : "decouverte";
}

// Contrôle de Luhn (cartes de 13 à 19 chiffres)
function luhnValid(digits) {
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

// Carte : 8 ou 9 chiffres (Isracard israélienne, sans Luhn) ou 13 à 19 chiffres (Luhn) ;
// date MM/AA non dépassée ; CVV de 3 ou 4 chiffres. Lève une erreur "invalid_card" sinon.
function validateCardInput(card) {
  const ccno = String((card && card.cardNumber) || "").replace(/[\s-]/g, "");
  const expiry = String((card && card.expiryDate) || "").replace(/\s/g, "");
  const cvv = String((card && card.cvv) || "").trim();
  const invalid = (reason) => new functions.https.HttpsError("invalid-argument", `invalid_card:${reason}`);

  if (!/^\d+$/.test(ccno)) throw invalid("number");
  const isracard = ccno.length === 8 || ccno.length === 9;
  if (!isracard && (ccno.length < 13 || ccno.length > 19 || !luhnValid(ccno))) throw invalid("number");

  const m = expiry.match(/^(\d{2})\/?(\d{2})$/);
  if (!m) throw invalid("expiry");
  const month = Number(m[1]);
  const year = 2000 + Number(m[2]);
  if (month < 1 || month > 12) throw invalid("expiry");
  const endOfMonth = new Date(Date.UTC(year, month, 1));
  if (endOfMonth.getTime() <= Date.now()) throw invalid("expiry");

  if (!/^\d{3,4}$/.test(cvv)) throw invalid("cvv");
  return { ccno, expdate: m[1] + m[2], cvv, cardHolder: cleanText((card && card.cardHolder) || "", 80) };
}

// Enregistrement de la carte chez Tranzila (même appel que registerProTranzilaToken).
// Le token n'est jamais renvoyé à l'app.
async function tokenizeCardWithTranzila({ ccno, expdate, cvv, cardHolder }) {
  let tranzilaData;
  if (process.env.TRANZILA_TEST_MODE === "true") {
    console.log("⚠️ TRANZILA_TEST_MODE actif — tokenisation de carte simulée");
    tranzilaData = { Response: "000", ConfirmationCode: "TEST-TOKEN-" + Date.now(), Token: "TEST_TOKEN_" + Date.now() };
  } else {
    const tranzilaPrivateKey = process.env.TRANZILA_PRIVATE_KEY;
    if (!tranzilaPrivateKey) {
      throw new functions.https.HttpsError("failed-precondition", "payment_not_configured");
    }
    const params = new URLSearchParams({
      supplier: "cupidog",
      TranzilaTK: "cupidogtok",
      apikey: tranzilaPrivateKey,
      sum: "0",
      currency: "1",
      ccno,
      expdate,
      mycvv: cvv,
      cred_type: "1",
      tranmode: "V",
      response_return_format: "json",
      card_holder: cardHolder || "",
    });
    try {
      const response = await axios.post(
        "https://secure5.tranzila.com/cgi-bin/tranzila71u.cgi",
        params.toString(),
        { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
      );
      tranzilaData = typeof response.data === "string"
        ? Object.fromEntries(new URLSearchParams(response.data))
        : response.data;
    } catch (err) {
      console.error("Tranzila tokenisation :", err.message);
      throw new functions.https.HttpsError("unavailable", "Payment gateway unreachable");
    }
  }

  const responseCode = tranzilaData.Response || tranzilaData.response;
  console.log(`Tranzila tokenisation : code ${responseCode}`);
  if (responseCode !== "000") {
    throw new functions.https.HttpsError("aborted", `payment_declined:${responseCode}`);
  }
  const token = resolveTranzilaToken(tranzilaData);
  if (!token) {
    throw new functions.https.HttpsError("internal", "No token returned by Tranzila");
  }
  return token;
}

// Valeurs qu'un service doit avoir d'après le compte pro de son propriétaire.
// Renvoie { updates, suspendReason } ; updates est vide si tout est déjà conforme.
function expectedServiceUpdates(service, pro) {
  const updates = {};
  let suspendReason = null;

  if (!service.providerId) {
    suspendReason = "orphan_service";
  } else if (pro && pro.activityType === "service_provider" && pro.serviceCategory
    && service.category !== pro.serviceCategory) {
    suspendReason = "category_mismatch";
  }

  if (suspendReason) {
    if (service.status !== "suspended") updates.status = "suspended";
    if (service.suspendedReason !== suspendReason) updates.suspendedReason = suspendReason;
  }

  if (pro) {
    const plan = effectiveProPlan(pro);
    if (service.abonnement !== plan) updates.abonnement = plan;
    if (service.ranking !== PLAN_RANKING[plan]) updates.ranking = PLAN_RANKING[plan];
    const grid = LEAD_PRICES[service.category];
    if (grid) {
      const expected = { pro: grid.pro, pro_plus: grid.pro_plus, decouverte: DECOUVERTE_LEAD_PRICE };
      const current = service.leadPrices || {};
      if (current.pro !== expected.pro || current.pro_plus !== expected.pro_plus || current.decouverte !== expected.decouverte) {
        updates.leadPrices = expected;
      }
    }
  }
  return { updates, suspendReason };
}

async function syncServiceWithProAccount(db, serviceRef, service, pro) {
  const { updates, suspendReason } = expectedServiceUpdates(service, pro);
  if (!Object.keys(updates).length) return false;
  updates.serverSyncedAt = admin.firestore.FieldValue.serverTimestamp();
  await serviceRef.update(updates);
  if (updates.status === "suspended") {
    console.log(`Service ${serviceRef.id} suspendu : ${suspendReason}`);
    await sendAdminAlert("⚠️ CupiDog : service suspendu", [
      `Service : ${serviceRef.id}`,
      `Prestataire : ${service.providerId || "(aucun)"}`,
      `Raison : ${suspendReason}`,
    ]);
  }
  return true;
}

const PRO_APPROVED_MESSAGES = {
  fr: { subject: "Votre compte professionnel CupiDog est activé", body: "Votre compte professionnel CupiDog est activé. Vous pouvez maintenant créer votre service dans l'application." },
  en: { subject: "Your CupiDog professional account is active", body: "Your CupiDog professional account is now active. You can create your service in the app." },
  he: { subject: "החשבון המקצועי שלך ב-CupiDog הופעל", body: "החשבון המקצועי שלך ב-CupiDog הופעל. אפשר ליצור עכשיו את השירות שלך באפליקציה." },
  ru: { subject: "Ваш профессиональный аккаунт CupiDog активирован", body: "Ваш профессиональный аккаунт CupiDog активирован. Теперь вы можете создать свою услугу в приложении." },
};

async function sendProApprovedEmail(email, locale) {
  if (!email || !gmailEmail || !EMAIL_REGEX.test(String(email).trim())) return;
  const lang = String(locale || "").slice(0, 2).toLowerCase();
  const chosen = PRO_APPROVED_MESSAGES[lang] ? [PRO_APPROVED_MESSAGES[lang]] : [PRO_APPROVED_MESSAGES.he, PRO_APPROVED_MESSAGES.en];
  try {
    await transporter.sendMail({
      from: "CupiDog <" + gmailEmail + ">",
      to: String(email).trim(),
      subject: chosen.map((m) => m.subject).join(" / "),
      html: `<div style="font-family:sans-serif;line-height:1.6;">${chosen.map((m) => `<p>${escapeHtml(m.body)}</p>`).join("")}</div>`,
    });
  } catch (err) {
    console.error("E-mail compte pro activé :", err.message);
  }
}

// Code de parrainage d'un pro, créé par le serveur s'il n'en a pas (même format que l'app)
async function ensureReferralCode(db, uid, businessName) {
  const existing = await db.collection("referrals").where("referrerId", "==", uid).limit(1).get();
  if (!existing.empty) return existing.docs[0].data().code || null;

  const clean = String(businessName || "").toUpperCase().replace(/[^A-Z0-9]/g, "").substring(0, 6);
  for (let attempt = 0; attempt < 5; attempt++) {
    const random = crypto.randomBytes(4).toString("hex").toUpperCase().substring(0, clean ? 4 : 6);
    const code = clean + random;
    const taken = await db.collection("referrals").where("code", "==", code).limit(1).get();
    if (!taken.empty) continue;
    await db.collection("referrals").add({
      referrerId: uid,
      code,
      businessName: cleanText(businessName || "", 120),
      points: 0,
      totalReferrals: 0,
      isFounder: true,
      freeLeadsEarned: 0,
      boostsEarned: 0,
      freeMonthsEarned: 0,
      createdBy: "server",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return code;
  }
  throw new Error("Impossible de générer un code de parrainage unique");
}

// Profil passé en pro (seul le serveur peut écrire ces champs depuis C4)
async function ensureProProfile(db, uid, pro) {
  const activity = String(pro.activityType || "").toLowerCase();
  let providerType = null;
  if (activity === "service_provider") providerType = "prestataire";
  else if (activity === "seller" || activity === "vendeur") providerType = "vendeur";
  if (!providerType) return false;

  const profileRef = db.collection("profiles").doc(uid);
  const profileSnap = await profileRef.get();
  if (!profileSnap.exists) return false;
  const profile = profileSnap.data() || {};
  const desired = { userType: "professionnel", providerType, providerStatus: "approved" };
  const updates = {};
  Object.entries(desired).forEach(([k, v]) => {
    if (profile[k] !== v) updates[k] = v;
  });
  if (!Object.keys(updates).length) return false;
  await profileRef.update(updates);
  return true;
}

// ========================================
// FUNCTION : Suivi d'un compte pro (création, approbation, offre, catégorie)
// ========================================
exports.onProfessionalAccountWrite = functions.firestore
  .document("professional_accounts/{uid}")
  .onWrite(async (change, context) => {
    if (!change.after.exists) return null;
    const uid = context.params.uid;
    const db = admin.firestore();
    const before = change.before.exists ? change.before.data() || {} : null;
    let after = change.after.data() || {};

    try {
      // 1. Offre appliquée : Découverte tant que le premier mois n'est pas payé ; l'offre
      //    demandée est gardée dans requestedPlan.
      const updates = {};
      // Vendeur enregistré en « awaiting_token » par une ancienne version de l'app : un vendeur ne
      // donne jamais de carte, sa fiche part donc directement en validation (20.12.2026).
      if (after.activityType === "seller" && after.status === "awaiting_token") {
        updates.status = "pending";
      }
      if (after.activityType === "service_provider") {
        const stored = normalizeProPlan(after.subscriptionPlan);
        const effective = effectiveProPlan(after);
        if (after.subscriptionPlan !== effective) {
          updates.subscriptionPlan = effective;
          if (stored !== "decouverte" && after.requestedPlan !== stored) updates.requestedPlan = stored;
        }
      }
      const becameApproved = after.status === "approved" && (!before || before.status !== "approved");
      if (becameApproved && !after.approvedAt) {
        updates.approvedAt = admin.firestore.FieldValue.serverTimestamp();
      }
      if (Object.keys(updates).length) {
        // Cette écriture relance la fonction ; la relance ne trouvera plus rien à corriger
        // et ne refera pas les étapes d'approbation (le compte y est déjà « approved »).
        await change.after.ref.update(updates);
        after = { ...after, ...updates };
      }

      // 2. Profil, code de parrainage et e-mail à l'approbation
      if (after.status === "approved" && (becameApproved || (before && before.activityType !== after.activityType))) {
        await ensureProProfile(db, uid, after);
      }
      if (becameApproved) {
        const businessName = after.companyName || after.businessName || "";
        await ensureReferralCode(db, uid, businessName).catch((err) => console.error("Code de parrainage :", err.message));
        const profileSnap = await db.collection("profiles").doc(uid).get();
        const locale = profileSnap.exists ? profileSnap.data().locale : null;
        await sendProApprovedEmail(after.email || after.userEmail, locale);
        console.log(`Compte pro ${uid.slice(0, 4)}… activé`);
      }
      if (after.status === "rejected" && before && before.status !== "rejected") {
        const profileRef = db.collection("profiles").doc(uid);
        if ((await profileRef.get()).exists) await profileRef.update({ providerStatus: "rejected" });
      }

      // 3. Offre ou catégorie changée : services du pro remis en conformité
      const planChanged = before && (before.subscriptionPlan !== after.subscriptionPlan
        || String(before.planPaidUntil && before.planPaidUntil.toMillis ? before.planPaidUntil.toMillis() : "")
          !== String(after.planPaidUntil && after.planPaidUntil.toMillis ? after.planPaidUntil.toMillis() : ""));
      const categoryChanged = before && before.serviceCategory !== after.serviceCategory;
      if (planChanged || categoryChanged) {
        const services = await db.collection("marketplace_services").where("providerId", "==", uid).get();
        for (const d of services.docs) {
          await syncServiceWithProAccount(db, d.ref, d.data() || {}, after);
        }
      }
      return null;
    } catch (error) {
      console.error("❌ Erreur onProfessionalAccountWrite:", error.message);
      return null;
    }
  });

// ========================================
// FUNCTION : Service créé ou modifié — catégorie, offre, classement et prix fixés par le serveur
// ========================================
exports.onServiceWrite = functions.firestore
  .document("marketplace_services/{serviceId}")
  .onWrite(async (change) => {
    if (!change.after.exists) return null;
    try {
      const db = admin.firestore();
      const service = change.after.data() || {};
      let pro = null;
      if (typeof service.providerId === "string" && service.providerId && !service.providerId.includes("/")) {
        const proSnap = await db.collection("professional_accounts").doc(service.providerId).get();
        pro = proSnap.exists ? proSnap.data() || {} : null;
      }
      await syncServiceWithProAccount(db, change.after.ref, service, pro);
      return null;
    } catch (error) {
      console.error("❌ Erreur onServiceWrite:", error.message);
      return null;
    }
  });

// ========================================
// FUNCTION : Fiche pro d'un prestataire (nouvelle version de l'app)
// Codes : already_registered, application_pending, invalid_profile:<champ>, invalid_card:<raison>,
// payment_declined:<code>, payment_not_configured
// ========================================
exports.submitProApplication = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required");
  }
  const uid = context.auth.uid;
  const db = admin.firestore();
  const p = (data && data.proProfile) || {};
  const invalid = (field) => new functions.https.HttpsError("invalid-argument", `invalid_profile:${field}`);

  // 1. Compte existant
  const proRef = db.collection("professional_accounts").doc(uid);
  const existingSnap = await proRef.get();
  const existing = existingSnap.exists ? existingSnap.data() || {} : null;
  if (existing && existing.status === "approved") {
    throw new functions.https.HttpsError("failed-precondition", "already_registered");
  }
  if (existing && existing.status === "pending" && existing.tranzilaToken) {
    throw new functions.https.HttpsError("failed-precondition", "application_pending");
  }

  // 2. Fiche
  const category = String(p.serviceCategory || "");
  if (!PRO_CATEGORIES.includes(category)) throw invalid("serviceCategory");
  const requestedPlan = normalizeProPlan(p.requestedPlan);
  if (!["decouverte", "pro", "pro_plus"].includes(String(p.requestedPlan || "").toLowerCase().replace("pro+", "pro_plus"))) {
    throw invalid("requestedPlan");
  }
  const companyName = cleanText(p.companyName, 120);
  if (companyName.length < 2) throw invalid("companyName");
  const phone = normalizePhone(p.phone);
  if (!phone) throw invalid("phone");
  const street = cleanText(p.street, 120);
  const city = cleanText(p.city, 80);
  if (!street || !city) throw invalid("address");
  const osekNumber = String(p.osekNumber || "").replace(/\D/g, "");
  const hpNumber = String(p.hpNumber || "").replace(/\D/g, "");
  if (category !== "dogwalker" && osekNumber.length !== 9 && hpNumber.length !== 9) throw invalid("osekNumber");
  const email = typeof p.email === "string" && EMAIL_REGEX.test(p.email.trim()) ? p.email.trim() : "";

  // Fichiers : uniquement dans les dossiers Storage de l'utilisateur
  const ownFile = (url, folder) => {
    if (!url) return null;
    const path = storagePathFromUrl(url);
    return path && path.startsWith(`${folder}/${uid}/`) ? String(url) : undefined;
  };
  const logo = ownFile(p.logoUrl, "professional/logos");
  const document = ownFile(p.documentUrl, "professional/documents");
  if (logo === undefined) throw invalid("logoUrl");
  if (document === undefined) throw invalid("documentUrl");
  const isVet = category === "veterinaire";
  if (isVet && !document) throw invalid("documentUrl");

  // 3. Carte
  const card = validateCardInput(data && data.card);
  const token = await tokenizeCardWithTranzila(card);

  // 4. Compte pro écrit par le serveur
  const ts = admin.firestore.FieldValue.serverTimestamp();
  const status = isVet ? "pending" : "approved";
  const account = {
    userId: uid,
    activityType: "service_provider",
    serviceCategory: category,
    requestedPlan,
    subscriptionPlan: "decouverte",
    businessType: cleanText(p.businessType, 40) || null,
    companyName,
    osekNumber: osekNumber || null,
    hpNumber: hpNumber || null,
    address: { street, city, postalCode: cleanText(p.postalCode, 12) },
    phone,
    email,
    requiresCertification: isVet,
    logo,
    teoudatOsek: document,
    tranzilaToken: token,
    cardOnFile: true,
    cardLastFourDigits: card.ccno.slice(-4),
    tokenRegisteredAt: ts,
    status,
    autoApproved: !isVet,
    reviewReason: isVet ? "veterinarian" : null,
    approvedAt: isVet ? null : ts,
    rejectedAt: null,
    rejectionReason: null,
    submittedAt: ts,
    source: "submitProApplication",
    ...(existing ? {} : { createdAt: ts }),
  };
  await proRef.set(account, { merge: true });

  // Compte déjà existant (ancien parcours inachevé) : onNewProfessionalAccount ne se déclenche
  // pas, on prévient l'admin ici.
  if (existing) {
    await notifyAdminNewProAccount(uid, { ...existing, ...account }).catch((err) => console.error("Alerte admin :", err.message));
  }

  return { success: true, status, requestedPlan, effectivePlan: "decouverte", cardLastFourDigits: card.ccno.slice(-4) };
});

// ========================================
// FUNCTION : Ajouter ou remplacer la carte d'un pro (obligatoire avant tout nouveau service)
// ========================================
// ========================================
// NOUVEL ESSAI DE DÉBIT DES LEADS APRÈS MISE À JOUR DE LA CARTE (décision du 22.12.2026)
// - un seul nouvel essai par lead, jamais deux débits : le verrou lead_charges passe de
//   failed / pending_token à "retrying" dans une transaction AVANT l'appel à Tranzila ;
//   s'il reste en "retrying" (coupure), rien n'est relancé automatiquement ;
// - seulement les leads avec verrou (les anciens leads de test, sans verrou, ne sont jamais
//   repris) et sans erreur de configuration du service ;
// - montant = celui de la facture d'origine (invoices/lead_{id}), jamais recalculé ;
// - au plus 20 leads par mise à jour de carte.
// ========================================
const MAX_LEAD_RETRIES_PER_CARD_UPDATE = 20;
const LEAD_CONFIG_FAILURE_REASONS = ["missing_service_id", "service_not_found", "service_provider_mismatch", "unknown_category"];

// Débit d'un montant avec un token Tranzila (mêmes paramètres que processLeadPayment)
async function chargeLeadWithToken(token, amount) {
  const tranzilaPrivateKey = process.env.TRANZILA_PRIVATE_KEY;
  if (!tranzilaPrivateKey) return { ok: false, reason: "missing_tranzila_key" };
  if (process.env.TRANZILA_TEST_MODE === "true") {
    console.log("⚠️ TRANZILA_TEST_MODE actif — nouvel essai de débit de lead simulé");
    return { ok: true, confirmation: "TEST-LEAD-RETRY-" + Date.now() };
  }
  const params = new URLSearchParams({
    supplier: "cupidog",
    TranzilaTK: "cupidogtok",
    apikey: tranzilaPrivateKey,
    sum: String(amount),
    currency: "1",
    token,
    cred_type: "1",
    tranmode: "V",
    response_return_format: "json",
  });
  try {
    const response = await axios.post(
      "https://secure5.tranzila.com/cgi-bin/tranzila71u.cgi",
      params.toString(),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );
    const result = typeof response.data === "string"
      ? Object.fromEntries(new URLSearchParams(response.data))
      : response.data;
    const code = result.Response || result.response;
    if (code !== "000") return { ok: false, reason: `tranzila_${code}` };
    return { ok: true, confirmation: result.ConfirmationCode || result.Confirmationcode || "" };
  } catch (err) {
    console.error("Tranzila, nouvel essai de lead :", err.message);
    return { ok: false, reason: "tranzila_request_error" };
  }
}

async function retryPendingLeadCharges(db, providerId, token) {
  const summary = { retried: 0, paid: 0, failed: 0 };
  const snap = await db.collection("marketplace_leads")
    .where("providerId", "==", providerId)
    .where("paymentStatus", "in", ["failed", "pending_token"])
    .limit(100)
    .get();
  const failures = [];

  for (const leadDoc of snap.docs) {
    if (summary.retried >= MAX_LEAD_RETRIES_PER_CARD_UPDATE) break;
    const leadId = leadDoc.id;
    const lockRef = db.collection("lead_charges").doc(leadId);
    const invoiceRef = db.collection("invoices").doc(`lead_${leadId}`);

    // Réservation du nouvel essai : une seule fois par lead
    const claim = await db.runTransaction(async (tx) => {
      const [lockSnap, invoiceSnap] = await Promise.all([tx.get(lockRef), tx.get(invoiceRef)]);
      if (!lockSnap.exists) return null; // ancien lead, jamais repris
      const lock = lockSnap.data() || {};
      if (!["failed", "pending_token"].includes(lock.status) || lock.retriedAt) return null;
      if (LEAD_CONFIG_FAILURE_REASONS.includes(lock.reason)) return null;
      if (lock.providerId && lock.providerId !== providerId) return null;
      if (!invoiceSnap.exists) return null;
      const amount = Number(invoiceSnap.data().amount);
      if (!(amount > 0)) return null;
      tx.update(lockRef, {
        status: "retrying",
        previousStatus: lock.status,
        retriedAt: admin.firestore.FieldValue.serverTimestamp(),
        retryAmount: amount,
      });
      return { amount };
    });
    if (!claim) continue;
    summary.retried++;

    const result = await chargeLeadWithToken(token, claim.amount);
    const leadRef = db.collection("marketplace_leads").doc(leadId);
    if (result.ok) {
      await Promise.all([
        lockRef.update({ status: "paid", amount: claim.amount, paidAt: admin.firestore.FieldValue.serverTimestamp() }),
        invoiceRef.update({
          status: "paid",
          paidAt: admin.firestore.FieldValue.serverTimestamp(),
          tranzilaConfirmation: result.confirmation,
          paidOnRetry: true,
        }),
        leadRef.update({
          paymentStatus: "paid",
          invoiceId: invoiceRef.id,
          paidAt: admin.firestore.FieldValue.serverTimestamp(),
          amountCharged: claim.amount,
          retriedAt: admin.firestore.FieldValue.serverTimestamp(),
        }),
      ]);
      await unlockLeadContacts(db, leadId, leadDoc.data() || {});
      summary.paid++;
    } else {
      await Promise.all([
        lockRef.update({ status: "retry_failed", reason: result.reason }),
        invoiceRef.update({ status: "failed", failureReason: result.reason, failedOnRetry: true }),
        leadRef.update({
          paymentStatus: "retry_failed",
          retriedAt: admin.firestore.FieldValue.serverTimestamp(),
        }),
      ]);
      summary.failed++;
      failures.push(`${leadId.slice(0, 6)}… : ${claim.amount} ₪ (${result.reason})`);
    }
  }

  if (failures.length) {
    await sendAdminAlert("⚠️ Leads : nouvel essai de débit refusé", [
      `Prestataire ${providerId.slice(0, 6)}… : la carte vient d'être mise à jour, mais ${failures.length} débit(s) ont échoué.`,
      ...failures,
      "Aucun autre essai automatique ne sera fait pour ces leads.",
    ]);
  }
  return summary;
}

exports.updateProCard = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required");
  }
  const uid = context.auth.uid;
  const db = admin.firestore();
  const proRef = db.collection("professional_accounts").doc(uid);
  const proSnap = await proRef.get();
  const pro = proSnap.exists ? proSnap.data() || {} : null;
  if (!pro || !["approved", "pending"].includes(pro.status)) {
    throw new functions.https.HttpsError("failed-precondition", "no_pro_account");
  }

  const card = validateCardInput(data && data.card);
  const token = await tokenizeCardWithTranzila(card);
  await proRef.update({
    tranzilaToken: token,
    cardOnFile: true,
    cardLastFourDigits: card.ccno.slice(-4),
    tokenRegisteredAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  // Ancien retour : return { success: true, cardLastFourDigits: card.ccno.slice(-4) };
  // Depuis le 22.12.2026 : un seul nouvel essai de débit des leads en attente de paiement.
  // Une erreur ici n'annule jamais l'enregistrement de la carte.
  let leadRetry = { retried: 0, paid: 0, failed: 0 };
  try {
    leadRetry = await retryPendingLeadCharges(db, uid, token);
  } catch (err) {
    console.error("Nouvel essai des leads après mise à jour de la carte :", err.message);
  }
  return { success: true, cardLastFourDigits: card.ccno.slice(-4), leadRetry };
});

// ========================================
// FUNCTION : Approuver / refuser un compte pro depuis le tableau de bord admin (19.12.2026)
// - réservé aux admins (même liste que firestore.rules) ;
// - le compte doit être en attente (pending) ;
// - approbation : onProfessionalAccountWrite fait la suite (profil, parrainage, e-mail « activé ») ;
// - refus : motif obligatoire, e-mail au pro dans la langue de son profil.
// L'écriture directe par un admin (console Firebase) reste permise par les règles.
// ========================================
const PRO_REJECTED_MESSAGES = {
  fr: { subject: "Votre dossier professionnel CupiDog", intro: "Votre dossier professionnel n'a pas été validé.", reason: "Motif :", outro: "Vous pouvez envoyer un nouveau dossier depuis l'application (fiche pro)." },
  en: { subject: "Your CupiDog business application", intro: "Your business application was not approved.", reason: "Reason:", outro: "You can submit a new application from the app (business profile)." },
  he: { subject: "הבקשה העסקית שלך ב-CupiDog", intro: "הבקשה העסקית שלכם לא אושרה.", reason: "סיבה:", outro: "אפשר לשלוח בקשה חדשה מתוך האפליקציה (הכרטיס העסקי)." },
  ru: { subject: "Ваша заявка специалиста CupiDog", intro: "Ваша заявка специалиста не одобрена.", reason: "Причина:", outro: "Вы можете отправить новую заявку из приложения (профиль специалиста)." },
};

async function sendProRejectedEmail(email, locale, reason) {
  if (!email || !gmailEmail || !EMAIL_REGEX.test(String(email).trim())) return;
  const lang = String(locale || "").slice(0, 2).toLowerCase();
  const chosen = PRO_REJECTED_MESSAGES[lang] ? [PRO_REJECTED_MESSAGES[lang]] : [PRO_REJECTED_MESSAGES.he, PRO_REJECTED_MESSAGES.en];
  try {
    await transporter.sendMail({
      from: "CupiDog <" + gmailEmail + ">",
      to: String(email).trim(),
      subject: chosen.map((m) => m.subject).join(" / "),
      html: `<div style="font-family:sans-serif;line-height:1.6;">${chosen.map((m) =>
        `<p>${escapeHtml(m.intro)}</p><p><strong>${escapeHtml(m.reason)}</strong> ${escapeHtml(reason)}</p><p>${escapeHtml(m.outro)}</p>`
      ).join("<hr>")}</div>`,
    });
  } catch (err) {
    console.error("E-mail de refus compte pro :", err.message);
  }
}

exports.adminReviewProAccount = functions.https.onCall(async (data, context) => {
  if (!context.auth || !ADMIN_UIDS.includes(context.auth.uid)) {
    throw new functions.https.HttpsError("permission-denied", "admin_only");
  }
  const { uid, decision } = data || {};
  if (typeof uid !== "string" || !uid || uid.includes("/") || !["approve", "reject"].includes(decision)) {
    throw new functions.https.HttpsError("invalid-argument", "uid_and_decision_required");
  }
  const reason = cleanText((data && data.reason) || "", 500);
  if (decision === "reject" && !reason) {
    throw new functions.https.HttpsError("invalid-argument", "reason_required");
  }

  const db = admin.firestore();
  const proRef = db.collection("professional_accounts").doc(uid);
  const proSnap = await proRef.get();
  if (!proSnap.exists) {
    throw new functions.https.HttpsError("not-found", "pro_account_not_found");
  }
  const pro = proSnap.data() || {};
  if (pro.status !== "pending") {
    throw new functions.https.HttpsError("failed-precondition", "not_pending");
  }

  const ts = admin.firestore.FieldValue.serverTimestamp();
  if (decision === "approve") {
    await proRef.update({ status: "approved", approvedAt: ts, reviewedBy: context.auth.uid, reviewedAt: ts });
  } else {
    await proRef.update({ status: "rejected", rejectedAt: ts, rejectionReason: reason, reviewedBy: context.auth.uid, reviewedAt: ts });
    const profileSnap = await db.collection("profiles").doc(uid).get();
    const locale = profileSnap.exists ? profileSnap.data().locale : null;
    await sendProRejectedEmail(pro.email || pro.userEmail, locale, reason);
  }
  console.log(`Compte pro ${uid.slice(0, 4)}… ${decision === "approve" ? "approuvé" : "refusé"} par l'admin ${context.auth.uid.slice(0, 4)}…`);
  return { success: true, status: decision === "approve" ? "approved" : "rejected" };
});
