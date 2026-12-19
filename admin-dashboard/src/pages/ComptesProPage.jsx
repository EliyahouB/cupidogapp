import React, { useState, useEffect } from 'react'
import { collection, query, orderBy, onSnapshot, doc, updateDoc, getDoc } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../App'

// Libellés des catégories de services (mêmes identifiants que l'app et le serveur)
const CATEGORY_LABELS = {
  veterinaire: 'Vétérinaire',
  toiletteur: 'Toiletteur',
  dogwalker: 'Dog-walker',
  educateur: 'Éducateur',
  assurance: 'Assurance',
  pension: 'Pension',
  transport: 'Transport',
  photographe: 'Photographe',
}

// Comptes « en attente » : à valider (pending) ou inscription jamais terminée (awaiting_token)
const isPendingStatus = (status) => status === 'pending' || status === 'awaiting_token'

function ComptesProPage() {
  const [comptes, setComptes] = useState([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('pending') // pending, approved, rejected, all
  // Justificatifs rangés dans professional_documents (comptes de l'ancienne version), 19.12.2026
  const [extraDocs, setExtraDocs] = useState({})
  const [busyId, setBusyId] = useState(null)
  const [rejectTarget, setRejectTarget] = useState(null)
  const [rejectReason, setRejectReason] = useState('')

  useEffect(() => {
    const q = query(collection(db, 'professional_accounts'), orderBy('createdAt', 'desc'))

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const data = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }))
      setComptes(data)
      setLoading(false)
    })

    return () => unsubscribe()
  }, [])

  // Comptes sans justificatif dans professional_accounts : chercher dans professional_documents
  useEffect(() => {
    comptes
      .filter((c) => !c.teoudatOsek && !c.legalDocumentUrl && !(c.id in extraDocs))
      .forEach(async (c) => {
        let url = null
        try {
          const snap = await getDoc(doc(db, 'professional_documents', c.id))
          url = snap.exists() ? snap.data().legalDocumentUrl || null : null
        } catch (error) {
          console.error('Lecture professional_documents :', error)
        }
        setExtraDocs((prev) => ({ ...prev, [c.id]: url }))
      })
  }, [comptes])

  // Liens des documents d'un compte (jamais rendus publics : liens privés déjà enregistrés)
  const getDocuments = (compte) => {
    const docs = []
    if (compte.teoudatOsek) docs.push({ label: 'Teoudat osek', url: compte.teoudatOsek })
    if (compte.legalDocumentUrl) docs.push({ label: 'Justificatif', url: compte.legalDocumentUrl })
    if (extraDocs[compte.id]) docs.push({ label: 'Justificatif', url: extraDocs[compte.id] })
    return docs
  }

  // Approuver / refuser par le serveur (adminReviewProAccount), 19.12.2026
  const reviewAccount = async (compte, decision, reason) => {
    setBusyId(compte.id)
    try {
      const adminReviewProAccount = httpsCallable(functions, 'adminReviewProAccount')
      await adminReviewProAccount({ uid: compte.id, decision, reason: reason || null })
      alert(decision === 'approve'
        ? `✅ ${compte.companyName || 'Compte'} approuvé. E-mail « compte activé » envoyé au pro.`
        : `❌ ${compte.companyName || 'Compte'} refusé. E-mail de refus envoyé au pro.`)
    } catch (error) {
      console.error(error)
      alert(`Erreur : ${error.message || error}`)
    } finally {
      setBusyId(null)
    }
  }

  const handleApproveServer = async (compte) => {
    if (!confirm(`Approuver ${compte.companyName || 'ce compte'} ?`)) return
    await reviewAccount(compte, 'approve')
  }

  const openReject = (compte) => {
    setRejectTarget(compte)
    setRejectReason('')
  }

  const confirmReject = async () => {
    const reason = rejectReason.trim()
    if (!reason) return
    const compte = rejectTarget
    setRejectTarget(null)
    await reviewAccount(compte, 'reject', reason)
  }

  // Ancienne écriture directe dans Firestore (avant le 19.12.2026), conservée mais plus utilisée
  const handleApprove = async (compte) => {
    if (!confirm(`Approuver ${compte.companyName} ?`)) return
    
    try {
      await updateDoc(doc(db, 'professional_accounts', compte.id), {
        status: 'approved',
        approvedAt: new Date()
      })
      alert(`✅ ${compte.companyName} approuvé ! Email et WhatsApp envoyés.`)
    } catch (error) {
      console.error(error)
      alert('Erreur lors de l\'approbation')
    }
  }

  const handleReject = async (compte) => {
    const reason = prompt(`Raison du refus pour ${compte.companyName} :`)
    if (!reason) return
    
    try {
      await updateDoc(doc(db, 'professional_accounts', compte.id), {
        status: 'rejected',
        rejectedAt: new Date(),
        rejectionReason: reason
      })
      alert(`❌ ${compte.companyName} refusé.`)
    } catch (error) {
      console.error(error)
      alert('Erreur lors du refus')
    }
  }

  const getStatusBadge = (status) => {
    const styles = {
      pending: { background: '#FFA500', color: '#fff', label: 'En attente' },
      approved: { background: '#28a745', color: '#fff', label: 'Approuvé' },
      rejected: { background: '#dc3545', color: '#fff', label: 'Refusé' },
      awaiting_token: { background: '#9e9e9e', color: '#fff', label: 'Inscription non terminée' },
    }
    const s = styles[status] || styles.pending
    return (
      <span style={{
        padding: '4px 10px',
        borderRadius: '20px',
        fontSize: '12px',
        fontWeight: '600',
        background: s.background,
        color: s.color,
      }}>
        {s.label}
      </span>
    )
  }

  const formatDate = (timestamp) => {
    if (!timestamp) return '-'
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp)
    return date.toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  // Le filtre « En attente » inclut les inscriptions non terminées (awaiting_token), 19.12.2026
  const filteredComptes = filter === 'all'
    ? comptes
    : filter === 'pending'
      ? comptes.filter(c => isPendingStatus(c.status))
      : comptes.filter(c => c.status === filter)

  const counts = {
    pending: comptes.filter(c => isPendingStatus(c.status)).length,
    approved: comptes.filter(c => c.status === 'approved').length,
    rejected: comptes.filter(c => c.status === 'rejected').length,
  }

  if (loading) {
    return <div style={styles.loading}>Chargement...</div>
  }

  return (
    <div>
      <div style={styles.header}>
        <h1 style={styles.title}>Comptes PRO</h1>
        <p style={styles.subtitle}>Validez les nouveaux comptes professionnels</p>
      </div>

      {/* Filtres */}
      <div style={styles.filters}>
        <button
          onClick={() => setFilter('pending')}
          style={{
            ...styles.filterButton,
            ...(filter === 'pending' ? styles.filterButtonActive : {}),
            ...(filter === 'pending' ? { background: '#FFA500' } : {}),
          }}
        >
          En attente ({counts.pending})
        </button>
        <button
          onClick={() => setFilter('approved')}
          style={{
            ...styles.filterButton,
            ...(filter === 'approved' ? styles.filterButtonActive : {}),
            ...(filter === 'approved' ? { background: '#28a745' } : {}),
          }}
        >
          Approuvés ({counts.approved})
        </button>
        <button
          onClick={() => setFilter('rejected')}
          style={{
            ...styles.filterButton,
            ...(filter === 'rejected' ? styles.filterButtonActive : {}),
            ...(filter === 'rejected' ? { background: '#dc3545' } : {}),
          }}
        >
          Refusés ({counts.rejected})
        </button>
        <button
          onClick={() => setFilter('all')}
          style={{
            ...styles.filterButton,
            ...(filter === 'all' ? styles.filterButtonActive : {}),
          }}
        >
          Tous ({comptes.length})
        </button>
      </div>

      {/* Table */}
      {filteredComptes.length === 0 ? (
        <div style={styles.empty}>Aucun compte à afficher</div>
      ) : (
        <div style={styles.tableContainer}>
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}>Entreprise</th>
                <th style={styles.th}>Type</th>
                <th style={styles.th}>Justificatif</th>
                <th style={styles.th}>Email</th>
                <th style={styles.th}>Ville</th>
                <th style={styles.th}>Date</th>
                <th style={styles.th}>Statut</th>
                <th style={styles.th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredComptes.map((compte) => {
                const documents = getDocuments(compte)
                const isVet = compte.serviceCategory === 'veterinaire'
                return (
                <tr key={compte.id} style={styles.tr}>
                  <td style={styles.td}>
                    <strong>{compte.companyName || '-'}</strong>
                  </td>
                  <td style={styles.td}>
                    {compte.activityType === 'service_provider' ? '🔧 Prestataire' : '🛍️ Vendeur'}
                    {compte.activityType === 'service_provider' && compte.serviceCategory && (
                      <div style={styles.category}>{CATEGORY_LABELS[compte.serviceCategory] || compte.serviceCategory}</div>
                    )}
                    {isVet && <div style={styles.manualBadge}>Validation manuelle</div>}
                  </td>
                  <td style={styles.td}>
                    {documents.length === 0 ? (
                      <span style={styles.noDoc}>Aucun</span>
                    ) : (
                      <div>
                        <span style={styles.docReceived}>Reçu</span>
                        {documents.map((d, i) => (
                          <a key={i} href={d.url} target="_blank" rel="noopener noreferrer" style={styles.docLink}>
                            Ouvrir : {d.label}
                          </a>
                        ))}
                      </div>
                    )}
                  </td>
                  <td style={styles.td}>{compte.email || compte.userEmail || '-'}</td>
                  <td style={styles.td}>{compte.address?.city || '-'}</td>
                  <td style={styles.td}>{formatDate(compte.createdAt)}</td>
                  <td style={styles.td}>{getStatusBadge(compte.status)}</td>
                  <td style={styles.td}>
                    {compte.status === 'pending' && (
                      <div style={styles.actions}>
                        <button
                          onClick={() => handleApproveServer(compte)}
                          style={styles.approveButton}
                          disabled={busyId === compte.id}
                        >
                          ✅ Approuver
                        </button>
                        <button
                          onClick={() => openReject(compte)}
                          style={styles.rejectButton}
                          disabled={busyId === compte.id}
                        >
                          ❌ Refuser
                        </button>
                      </div>
                    )}
                    {compte.status === 'awaiting_token' && (
                      <span style={styles.noDoc}>Pas de carte : rien à valider</span>
                    )}
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Fenêtre du motif de refus (obligatoire) */}
      {rejectTarget && (
        <div style={styles.modalOverlay} onClick={() => setRejectTarget(null)}>
          <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
            <h3 style={styles.modalTitle}>Refuser {rejectTarget.companyName || 'ce compte'}</h3>
            <p style={styles.modalText}>Motif du refus (envoyé au pro par e-mail) :</p>
            <textarea
              style={styles.modalTextarea}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              rows={4}
              autoFocus
            />
            <div style={styles.modalActions}>
              <button style={styles.cancelButton} onClick={() => setRejectTarget(null)}>Annuler</button>
              <button
                style={{ ...styles.rejectButton, ...(rejectReason.trim() ? {} : styles.disabledButton) }}
                onClick={confirmReject}
                disabled={!rejectReason.trim()}
              >
                ❌ Refuser
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const styles = {
  header: {
    marginBottom: '30px',
  },
  title: {
    fontSize: '28px',
    fontWeight: '700',
    color: '#1a1a2e',
    marginBottom: '5px',
  },
  subtitle: {
    fontSize: '14px',
    color: '#666',
  },
  filters: {
    display: 'flex',
    gap: '10px',
    marginBottom: '20px',
  },
  filterButton: {
    padding: '10px 20px',
    fontSize: '14px',
    fontWeight: '500',
    background: '#e0e0e0',
    color: '#333',
    borderRadius: '8px',
    transition: 'all 0.2s',
  },
  filterButtonActive: {
    color: '#fff',
  },
  tableContainer: {
    background: '#fff',
    borderRadius: '12px',
    boxShadow: '0 2px 10px rgba(0,0,0,0.08)',
    // overflow: 'hidden', // (avant le 19.12.2026 : coupait le tableau sans permettre de défiler)
    overflowX: 'auto',
  },
  table: {
    width: '100%',
    minWidth: '1100px',
    borderCollapse: 'collapse',
  },
  th: {
    textAlign: 'left',
    padding: '16px',
    background: '#f8f9fa',
    fontWeight: '600',
    fontSize: '13px',
    color: '#666',
    borderBottom: '1px solid #eee',
  },
  tr: {
    borderBottom: '1px solid #eee',
  },
  td: {
    padding: '16px',
    fontSize: '14px',
  },
  actions: {
    display: 'flex',
    gap: '8px',
    whiteSpace: 'nowrap',
  },
  // Ajoutés le 19.12.2026 : catégorie, justificatif, fenêtre du motif de refus
  category: { fontSize: '13px', color: '#1976D2', fontWeight: '600', marginTop: '4px' },
  manualBadge: {
    display: 'inline-block', marginTop: '4px', padding: '2px 8px', borderRadius: '10px',
    fontSize: '11px', fontWeight: '600', background: '#FFF3E0', color: '#E65100',
  },
  docReceived: { display: 'block', color: '#28a745', fontWeight: '600', marginBottom: '4px' },
  docLink: { display: 'block', color: '#1976D2', fontSize: '13px', textDecoration: 'underline', whiteSpace: 'nowrap' },
  noDoc: { color: '#999', fontSize: '13px' },
  modalOverlay: {
    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '16px',
  },
  modal: { background: '#fff', borderRadius: '12px', padding: '24px', width: '100%', maxWidth: '480px' },
  modalTitle: { fontSize: '18px', fontWeight: '700', color: '#1a1a2e', marginBottom: '10px' },
  modalText: { fontSize: '14px', color: '#555', marginBottom: '8px' },
  modalTextarea: {
    width: '100%', padding: '10px', fontSize: '14px', borderRadius: '8px', border: '1px solid #ddd',
    fontFamily: 'inherit', resize: 'vertical',
  },
  modalActions: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' },
  cancelButton: { padding: '8px 14px', fontSize: '13px', background: '#e0e0e0', color: '#333', borderRadius: '6px' },
  disabledButton: { opacity: 0.5, cursor: 'not-allowed' },
  approveButton: {
    padding: '8px 12px',
    fontSize: '13px',
    fontWeight: '500',
    background: '#28a745',
    color: '#fff',
    borderRadius: '6px',
  },
  rejectButton: {
    padding: '8px 12px',
    fontSize: '13px',
    fontWeight: '500',
    background: '#dc3545',
    color: '#fff',
    borderRadius: '6px',
  },
  loading: {
    textAlign: 'center',
    padding: '50px',
    color: '#666',
  },
  empty: {
    textAlign: 'center',
    padding: '50px',
    background: '#fff',
    borderRadius: '12px',
    color: '#666',
  },
}

export default ComptesProPage