import { useEffect, useMemo, useRef, useState } from 'react'
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth'
import { supabase } from './supabaseClient'
import './App.css'
import './StudentReviewWidget.css'
import { auth, googleProvider, hasFirebaseConfig, db } from './firebase'
const privacyPolicyUrl = `${import.meta.env.BASE_URL}reference/draftspace-privacy-policy%20(1).html`
const termsUrl = `${import.meta.env.BASE_URL}reference/draftspace-terms-of-service-updated%20(1).html`

const writingOptions = [
  'Creative Writing',
  'Argumentative Essay',
  'Personal Essay',
  'Research Paper',
  'Literary Analysis',
  'Scholarship Essay',
  'Poetry',
  'Speech',
  'Journalism',
  'Memoir',
]

const gradeOptions = ['9th grade', '10th grade', '11th grade', '12th grade', 'College']

const interestOptions = [
  'Creative Writing',
  'College Essays',
  'Journalism',
  'Scholarship Essays',
  'Research Papers',
  'Literary Analysis',
  'Poetry',
  'Speeches',
  'Other',
]

const reasonOptions = [
  'Better my writing',
  'Preserve my personal voice',
  'Get thoughtful feedback',
  'Learn how to revise',
  'Build confidence',
  'Share work with others',
]

const FEEDBACK_SECTION_META = {
  overall: {
    id: 'overall',
    label: 'Overall impression',
    color: '#FBE2CC',
    accent: '#A85F1B',
    softBorder: '#e7b77f',
  },
  strengths: {
    id: 'strengths',
    label: 'Strengths',
    color: '#FFF0B8',
    accent: '#7A6110',
    softBorder: '#e4ce65',
  },
  areas: {
    id: 'areas',
    label: 'Areas to improve',
    color: '#DCEBFF',
    accent: '#2C5A9D',
    softBorder: '#9dbce9',
  },
  voice: {
    id: 'voice',
    label: 'Your voice',
    color: '#DDF3DF',
    accent: '#2E6C47',
    softBorder: '#8ed19a',
  },
  next: {
    id: 'next',
    label: 'Next steps',
    color: '#F8DDEC',
    accent: '#8D4D76',
    softBorder: '#e5adca',
  },
}

const FEEDBACK_SECTION_ORDER = Object.keys(FEEDBACK_SECTION_META)

const getFeedbackSectionMeta = (sectionId) => FEEDBACK_SECTION_META[sectionId] || FEEDBACK_SECTION_META.overall

const normalizeHighlightSectionId = (value) => {
  if (typeof value !== 'string') return 'overall'
  return FEEDBACK_SECTION_ORDER.includes(value) ? value : 'overall'
}

const normalizeSubmissionHighlights = (raw) => {
  if (!Array.isArray(raw)) return []

  return raw
    .filter((item) => item && typeof item === 'object')
    .map((item, index) => {
      const sectionId = normalizeHighlightSectionId(item.section_id || item.section || 'overall')
      const meta = getFeedbackSectionMeta(sectionId)
      const startOffset = Number.isFinite(Number(item.start_offset)) ? Number(item.start_offset) : 0
      const endOffset = Number.isFinite(Number(item.end_offset)) ? Number(item.end_offset) : startOffset

      return {
        id: String(item.id || `highlight-${index}-${Date.now()}`),
        submission_id: item.submission_id || null,
        section_id: sectionId,
        section: sectionId,
        start_offset: Math.max(0, startOffset),
        end_offset: Math.max(startOffset, endOffset),
        color: item.color || meta.color,
        selected_text: typeof item.selected_text === 'string' ? item.selected_text : '',
        quote: typeof item.quote === 'string' ? item.quote : '',
        created_at: item.created_at || new Date().toISOString(),
        updated_at: item.updated_at || item.created_at || new Date().toISOString(),
      }
    })
    .sort((a, b) => a.start_offset - b.start_offset)
}

const STORAGE_KEY = 'draftspace-submissions'
const ONBOARDING_STORAGE_KEY = 'draftspace-onboarding-complete'
const REVIEWER_SESSION_KEY = 'draftspace-reviewer-session'

const readReviewerSession = () => {
  if (typeof window === 'undefined') return false
  try {
    return window.sessionStorage.getItem(REVIEWER_SESSION_KEY) === 'true'
  } catch {
    return false
  }
}

const writeReviewerSession = (value) => {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(REVIEWER_SESSION_KEY, value ? 'true' : 'false')
  } catch {
    // ignore browser storage issues
  }
}

// Submissions are persisted exclusively to Firestore. Do not initialize from localStorage.

const formatTimestamp = (ts) => {
  try {
    if (!ts) return null
    // Firestore Timestamp has toDate(), plain JS Date is instance of Date
    const date =
      typeof ts.toDate === 'function'
        ? ts.toDate()
        : ts instanceof Date
        ? ts
        : typeof ts === 'string'
        ? new Date(ts)
        : new Date(ts)
    return date.toLocaleString()
  } catch {
    return null
  }
}

const normalizeWritingType = (raw) => {
  if (!raw && raw !== '') return ''
  if (Array.isArray(raw)) return raw[0] || ''
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    // handle legacy stringified array like '["Personal Essay"]'
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) return parsed[0] || ''
      } catch (e) {
        // fallthrough to return raw string
      }
    }
    return raw
  }
  return ''
}

const MAX_SUBMISSION_WORD_COUNT = 3000
const DAILY_SUBMISSION_LIMIT = 5
const SUBMISSION_COOLDOWN_MS = 30 * 60 * 1000
const DAILY_SUBMISSION_WINDOW_MS = 24 * 60 * 60 * 1000

const countWords = (value = '') => {
  const normalized = String(value || '').trim()
  if (!normalized) return 0
  return normalized.split(/\s+/).filter(Boolean).length
}

const formatDurationForMessage = (ms) => {
  const totalMilliseconds = Math.max(0, Number(ms) || 0)
  const totalSeconds = Math.max(1, Math.ceil(totalMilliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    return `${hours} hour${hours === 1 ? '' : 's'} and ${minutes} minute${minutes === 1 ? '' : 's'}`
  }

  if (minutes > 0) {
    if (seconds > 0 && minutes < 10) {
      return `${minutes} minute${minutes === 1 ? '' : 's'} and ${seconds} second${seconds === 1 ? '' : 's'}`
    }
    return `${minutes} minute${minutes === 1 ? '' : 's'}`
  }

  return `${seconds} second${seconds === 1 ? '' : 's'}`
}

const getSubmissionLimitState = (userSubmissions = [], nowMs = Date.now()) => {
  const validItems = (userSubmissions || [])
    .filter((item) => item && item.submitted_at)
    .map((item) => ({
      submittedAt: new Date(item.submitted_at).getTime(),
    }))
    .filter((item) => Number.isFinite(item.submittedAt))
    .sort((a, b) => a.submittedAt - b.submittedAt)

  const recentWindowStart = nowMs - DAILY_SUBMISSION_WINDOW_MS
  const recentWithinWindow = validItems.filter((item) => item.submittedAt >= recentWindowStart)
  const latestSubmission = validItems.length > 0 ? validItems[validItems.length - 1] : null
  const oldestRecentSubmission = recentWithinWindow.length > 0 ? recentWithinWindow[0] : null

  const cooldownRemainingMs = latestSubmission
    ? Math.max(0, latestSubmission.submittedAt + SUBMISSION_COOLDOWN_MS - nowMs)
    : 0

  const dailyResetRemainingMs = oldestRecentSubmission
    ? Math.max(0, oldestRecentSubmission.submittedAt + DAILY_SUBMISSION_WINDOW_MS - nowMs)
    : 0

  return {
    recentCount: recentWithinWindow.length,
    dailyLimitReached: recentWithinWindow.length >= DAILY_SUBMISSION_LIMIT,
    cooldownRemainingMs,
    dailyResetRemainingMs,
    latestSubmissionAt: latestSubmission ? latestSubmission.submittedAt : null,
    oldestRecentSubmissionAt: oldestRecentSubmission ? oldestRecentSubmission.submittedAt : null,
  }
}

const readCompletedOnboardingEmails = () => {
  if (typeof window === 'undefined') return []

  try {
    const stored = window.localStorage.getItem(ONBOARDING_STORAGE_KEY)
    if (!stored) return []

    const parsed = JSON.parse(stored)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const hasCompletedOnboarding = (email) => {
  if (!email) return false
  return readCompletedOnboardingEmails().includes(email.toLowerCase())
}

const markOnboardingComplete = (email) => {
  if (!email || typeof window === 'undefined') return

  const normalizedEmail = email.toLowerCase()
  const current = readCompletedOnboardingEmails()

  if (current.includes(normalizedEmail)) return

  window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify([...current, normalizedEmail]))
}

const checkStoredAgeConfirmation = async (uid) => {
  if (!uid || !supabase) return null

  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('age_13_or_older, age_attested_at')
      .eq('firebase_uid', String(uid))
      .maybeSingle()

    if (error) {
      console.error('Unable to read age confirmation from Supabase', error)
      return null
    }

    return Boolean(data?.age_13_or_older === true && data?.age_attested_at)
  } catch (err) {
    console.error('Age confirmation lookup failed', err)
    return null
  }
}

const persistAgeConfirmation = async (user) => {
  if (!user || !supabase) return false

  try {
    const idToken = await user.getIdToken()
    const { data, error } = await supabase.functions.invoke('record-age-confirmation', {
      body: { idToken, age_13_or_older: true },
    })

    if (error) {
      console.error('Age confirmation save failed', error)
      return false
    }

    return Boolean(data?.success || data?.age_13_or_older === true)
  } catch (err) {
    console.error('Age confirmation save request failed', err)
    return false
  }
}

const renderDraftSegments = (draft, highlights) => {
  if (!draft) return []

  const safeDraft = String(draft)
  const sortedHighlights = normalizeSubmissionHighlights(highlights || []).filter((item) => {
    if (!item || item.start_offset == null || item.end_offset == null) return false
    if (item.start_offset >= item.end_offset) return false
    return item.end_offset <= safeDraft.length
  })

  const segments = []
  let cursor = 0

  sortedHighlights.forEach((highlight) => {
    const start = Number(highlight.start_offset)
    const end = Number(highlight.end_offset)

    if (start > cursor) {
      segments.push({ type: 'text', text: safeDraft.slice(cursor, start), key: `text-${cursor}-${start}` })
    }

    if (start < end) {
      const text = safeDraft.slice(start, end)
      if (text) {
        segments.push({ type: 'highlight', text, highlight, key: `highlight-${highlight.id}` })
      }
    }

    cursor = Math.max(cursor, end)
  })

  if (cursor < safeDraft.length) {
    segments.push({ type: 'text', text: safeDraft.slice(cursor), key: `text-${cursor}-${safeDraft.length}` })
  }

  return segments
}

function SubmissionDraftViewer({
  submission,
  isReviewer,
  selectionToolbar,
  highlightEditor,
  highlightFlashSectionId,
  onSelectionReady,
  onSelectionClear,
  onHighlightClick,
  onHighlightAction,
  onHighlightRemove,
}) {
  const rootRef = useRef(null)
  const [isExpanded, setIsExpanded] = useState(false)

useEffect(() => {
  setIsExpanded(false)
}, [submission?.id])
  const handleMouseUp = () => {
    if (!isReviewer) return
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return

    const selectedText = selection.toString().trim()
    if (!selectedText) {
      onSelectionClear()
      return
    }

    const root = rootRef.current
    if (!root || (!root.contains(selection.anchorNode) && !root.contains(selection.focusNode))) {
      onSelectionClear()
      return
    }

    const range = selection.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    const rootRect = root.getBoundingClientRect()
    
    console.log('HIGHLIGHT SELECTION DETECTED:', selectedText)
    onSelectionReady({
      top: rect.top - rootRect.top - 16,
      left: rect.left - rootRect.left + rect.width / 2,
      range: range.cloneRange(),
      selectedText,
    })
  }

  return (
  <div
    ref={rootRef}
    className={`draft-viewer ${isReviewer ? 'reviewer-mode' : ''} ${isExpanded ? 'expanded' : ''}`}
    id={`draft-viewer-${submission?.id || 'draft'}`}
    onMouseUp={handleMouseUp}
    onMouseLeave={onSelectionClear}
  >
    <button
      type="button"
      className="draft-viewer-toggle"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setIsExpanded((current) => !current)}
      aria-expanded={isExpanded}
    >
      {isExpanded ? 'Collapse essay ↑' : 'Expand essay ↓'}
    </button>
          <span id={`draft-content-${submission?.id || 'draft'}`}>
      {renderDraftSegments(submission?.draft || '', submission?.highlights || []).map((segment) => {
        if (segment.type === 'highlight') {
          const meta = getFeedbackSectionMeta(segment.highlight.section_id)
          const isFlashing = highlightFlashSectionId === segment.highlight.section_id
          const handleClick = (event) => {
            event.stopPropagation()
            if (!isReviewer) {
              onHighlightClick(segment.highlight)
              return
            }
            const elementRect = event.currentTarget.getBoundingClientRect()
            const parentRect = rootRef.current?.getBoundingClientRect()
            onHighlightAction({
              highlightId: segment.highlight.id,
              top: elementRect.top - (parentRect?.top || 0) - 12,
              left: elementRect.left - (parentRect?.left || 0) + (elementRect.width / 2),
            })
          }

          return (
            <mark
              key={segment.key}
              className={`highlight-mark ${isFlashing ? 'flash' : ''}`}
              style={{ backgroundColor: segment.highlight.color || meta.color, boxShadow: isFlashing ? `0 0 0 2px ${meta.softBorder}` : 'none' }}
              onClick={handleClick}
            >
              {segment.text}
            </mark>
          )
        }

        return <span key={segment.key}>{segment.text}</span>
      })}
      </span>
      {selectionToolbar && (
        <div
          className="highlight-toolbar"
          style={{
            top: selectionToolbar.top,
            left: selectionToolbar.left,
          }}
        >
          {FEEDBACK_SECTION_ORDER.map((sectionId) => {
            const meta = getFeedbackSectionMeta(sectionId)
            return (
              <button
                key={sectionId}
                type="button"
                className="highlight-swatch"
                style={{ background: meta.color, borderColor: meta.softBorder }}
                aria-label={`Highlight as ${meta.label}`}
                title={meta.label}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  onHighlightAction({
                    action: 'create',
                    sectionId,
                    selectionText: selectionToolbar.selectedText,
                    range: selectionToolbar.range,
                  })
                }}
              >
                <span style={{ color: meta.accent }}>{meta.label[0]}</span>
              </button>
            )
          })}
        </div>
      )}

      {highlightEditor && (
        <div
          className="highlight-editor"
          style={{
            top: highlightEditor.top,
            left: highlightEditor.left,
          }}
        >
          {FEEDBACK_SECTION_ORDER.map((sectionId) => {
            const meta = getFeedbackSectionMeta(sectionId)
            return (
              <button
                key={`${highlightEditor.highlightId}-${sectionId}`}
                type="button"
                className="highlight-swatch small"
                style={{ background: meta.color, borderColor: meta.softBorder }}
                title={`Move to ${meta.label}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  onHighlightAction({
                    action: 'recolor',
                    highlightId: highlightEditor.highlightId,
                    sectionId,
                  })
                }}
              >
                <span style={{ color: meta.accent }}>{meta.label[0]}</span>
              </button>
            )
          })}
          <button
            type="button"
            className="highlight-remove"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onHighlightRemove(highlightEditor.highlightId)
            }}
          >
            Remove
          </button>
        </div>
      )}
    </div>
  )
}

// Note: reviewer authorization is handled server-side via Supabase Edge Function.
// The old VITE_APPROVED_REVIEWER_EMAILS client-side whitelist was removed.

function App() {
  const [screen, setScreen] = useState('loading')
  const [accountStage, setAccountStage] = useState('auth')
  const [profile, setProfile] = useState({
    name: 'Ava',
    email: '',
    grade: '11th grade',
    interests: ['Creative Writing', 'College Essays'],
    reasons: ['Better my writing', 'Preserve my personal voice'],
  })
  const [submissions, setSubmissions] = useState([])
  const [authResolved, setAuthResolved] = useState(false)
  const [authUid, setAuthUid] = useState(null)
  const [selectedSubmissionId, setSelectedSubmissionId] = useState(null)
  const [wizardStep, setWizardStep] = useState(1)
  const [draftForm, setDraftForm] = useState({
    title: '',
    draft: '',
    writingType: [],
    stage: 'Drafting',
    context: '',
  })
  // local reviewer password login removed; reviewers authorize via Edge Function
  const [reviewerLoggedIn, setReviewerLoggedIn] = useState(false)
  const [reviewerAuthState, setReviewerAuthState] = useState('idle')
  const [reviewerSelectedSubmissionId, setReviewerSelectedSubmissionId] = useState(null)
  const [reviewerTab, setReviewerTab] = useState('awaiting')
  const [reviewerFeedback, setReviewerFeedback] = useState({
    overall: '',
    strengths: '',
    areas: '',
    voice: '',
    next: '',
  })
  const [selectionToolbar, setSelectionToolbar] = useState(null)
  const [highlightEditor, setHighlightEditor] = useState(null)
  const [highlightFlashSectionId, setHighlightFlashSectionId] = useState(null)
  const [chatMessages, setChatMessages] = useState([])
  const [chatDraft, setChatDraft] = useState('')
  const [chatModalOpen, setChatModalOpen] = useState(false)
  const [chatThreadSubmissionId, setChatThreadSubmissionId] = useState(null)
  const [chatLoading, setChatLoading] = useState(false)
  const [chatError, setChatError] = useState('')
  const [notifications, setNotifications] = useState([])
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const reviewerUnauthorizedRef = useRef(false)
  const reviewerAuthInFlightRef = useRef(false)
  const ageConfirmationInFlightRef = useRef(null)
  const ageConfirmationConfirmedRef = useRef(null)
  const ageConfirmationCheckInFlightRef = useRef(new Set())
  const ageConfirmationStatusRef = useRef(new Set())
  const ageGateActiveForUidRef = useRef(null)
  const lastConfirmedHighlightsRef = useRef({})
  const highlightSaveRequestRef = useRef({})
  const [notificationsLoading, setNotificationsLoading] = useState(false)
  const [notificationsError, setNotificationsError] = useState('')
  const [reviewNotice, setReviewNotice] = useState('')
  const [authMessage, setAuthMessage] = useState('')
  const [ageGateOpen, setAgeGateOpen] = useState(false)
  const [ageGateError, setAgeGateError] = useState('')
  const [ageNotice, setAgeNotice] = useState('')
  const [feedbackSubmittedMessage, setFeedbackSubmittedMessage] = useState('')
  const [authContext, setAuthContext] = useState('student')
  const [submissionClock, setSubmissionClock] = useState(Date.now())
  const [chatRateLimitUntil, setChatRateLimitUntil] = useState(null)
  const [chatToast, setChatToast] = useState('')
  const [studentReviewOpen, setStudentReviewOpen] = useState(false)
  const [studentReviewRating, setStudentReviewRating] = useState(0)
  const [studentReviewSuggestions, setStudentReviewSuggestions] = useState('')
  const [studentReviewTestimonial, setStudentReviewTestimonial] = useState('')
  const [studentReviewConsent, setStudentReviewConsent] = useState(false)
  const [studentReviewSubmitting, setStudentReviewSubmitting] = useState(false)
  const [studentReviewError, setStudentReviewError] = useState('')
  const [studentReviewSuccess, setStudentReviewSuccess] = useState('')
  const [studentReviewAnimating, setStudentReviewAnimating] = useState(false)
  const [studentReviewGlowing, setStudentReviewGlowing] = useState(false)
  const submissionButtonShakeTimeoutRef = useRef(null)
  const chatToastTimeoutRef = useRef(null)

  const selectedSubmission = useMemo(
    () => submissions.find((item) => item.id === selectedSubmissionId) ?? null,
    [selectedSubmissionId, submissions],
  )

  const reviewerSelectedSubmission = useMemo(
    () => submissions.find((item) => item.id === reviewerSelectedSubmissionId) ?? null,
    [reviewerSelectedSubmissionId, submissions],
  )

  const activeChatSubmission = useMemo(
    () => submissions.find((item) => item.id === chatThreadSubmissionId) ?? null,
    [chatThreadSubmissionId, submissions],
  )

  const selectedSubmissionHighlights = useMemo(
    () => normalizeSubmissionHighlights(selectedSubmission?.highlights || []),
    [selectedSubmission],
  )

  const reviewerSelectedSubmissionHighlights = useMemo(
    () => normalizeSubmissionHighlights(reviewerSelectedSubmission?.highlights || []),
    [reviewerSelectedSubmission],
  )

  const notificationRef = useRef(null)

  const unreadNotificationCount = useMemo(
    () => notifications.filter((item) => !item.is_read).length,
    [notifications],
  )

  const orderedChatMessages = useMemo(
    () => [...chatMessages].sort((a, b) => {
      const left = a.createdAt ? new Date(a.createdAt).getTime() : 0
      const right = b.createdAt ? new Date(b.createdAt).getTime() : 0
      return left - right
    }),
    [chatMessages],
  )

  const formatChatTimestamp = (timestamp) => {
    if (!timestamp) return ''

    const date = new Date(timestamp)
    if (Number.isNaN(date.getTime())) return ''

    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(date)
  }

  const formatNotificationTime = (timestamp) => {
    if (!timestamp) return 'Just now'

    const date = new Date(timestamp)
    if (Number.isNaN(date.getTime())) return 'Just now'

    const diffMs = date.getTime() - Date.now()
    const diffMinutes = Math.round(diffMs / 60000)
    const diffHours = Math.round(diffMs / 3600000)
    const diffDays = Math.round(diffMs / 86400000)

    if (Math.abs(diffMinutes) < 60) return `${Math.abs(diffMinutes) || 1} min ago`
    if (Math.abs(diffHours) < 24) return `${Math.abs(diffHours) || 1} hr ago`
    return `${Math.abs(diffDays) || 1} day ago`
  }

  const normalizeNotifications = (incoming) => {
    if (!Array.isArray(incoming)) return []

    const map = new Map()
    incoming.forEach((item) => {
      const key = String(item?.id ?? '')
      if (!key) return
      if (!map.has(key)) map.set(key, item)
    })

    return [...map.values()].sort((a, b) => {
      const left = a?.created_at ? new Date(a.created_at).getTime() : 0
      const right = b?.created_at ? new Date(b.created_at).getTime() : 0
      return right - left
    })
  }

  const triggerSubmissionConstraintNotice = (message) => {
    setReviewNotice(message)

    if (submissionButtonShakeTimeoutRef.current) {
      clearTimeout(submissionButtonShakeTimeoutRef.current)
    }

    setSubmissionButtonShake(true)
    submissionButtonShakeTimeoutRef.current = setTimeout(() => {
      setSubmissionButtonShake(false)
    }, 420)
  }

  const showChatRateLimitToast = (message) => {
    setChatToast(message)

    if (chatToastTimeoutRef.current) {
      clearTimeout(chatToastTimeoutRef.current)
    }

    chatToastTimeoutRef.current = setTimeout(() => {
      setChatToast('')
    }, 5000)
  }

  const submissionLimitState = useMemo(
    () => getSubmissionLimitState(submissions, submissionClock),
    [submissions, submissionClock],
  )

  const submissionLimitNotice = useMemo(() => {
    if (submissionLimitState.dailyLimitReached) {
      return `You have reached your 5 submission daily limit. Please wait ${formatDurationForMessage(submissionLimitState.dailyResetRemainingMs)}. If you need help urgently, please reach out to draftspacesupport@gmail.com and we will try to get back to you.`
    }

    if (submissionLimitState.cooldownRemainingMs > 0) {
      return `Please wait ${formatDurationForMessage(submissionLimitState.cooldownRemainingMs)} before submitting again.`
    }

    return ''
  }, [submissionLimitState])

  const submissionWordCount = useMemo(() => countWords(draftForm.draft), [draftForm.draft])
  const [submissionButtonShake, setSubmissionButtonShake] = useState(false)

  useEffect(() => {
    const tick = setInterval(() => setSubmissionClock(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])

  useEffect(() => {
    if (!chatRateLimitUntil) return

    const tick = setInterval(() => {
      if (Date.now() >= chatRateLimitUntil) {
        setChatRateLimitUntil(null)
      }
    }, 1000)

    return () => clearInterval(tick)
  }, [chatRateLimitUntil])

  useEffect(() => {
    if (typeof window === 'undefined') return

    window.__draftspaceTestChatRateLimit = (mode = 'minute') => {
      const isHourLimit = String(mode).toLowerCase() === 'hour'
      const waitMs = isHourLimit ? 60 * 60 * 1000 : 60 * 1000
      const message = isHourLimit
        ? 'Please wait to send another message. You may only send 30 messages per hour.'
        : 'Please wait to send another message. You may only send 5 messages per minute.'

      setChatRateLimitUntil(Date.now() + waitMs)
      setChatError(message)
      showChatRateLimitToast(message)
    }

    return () => {
      delete window.__draftspaceTestChatRateLimit
    }
  }, [])

  useEffect(() => {
    return () => {
      if (chatToastTimeoutRef.current) {
        clearTimeout(chatToastTimeoutRef.current)
      }
    }
  }, [])

  const loadNotifications = async () => {
    if (!authResolved || !auth?.currentUser?.uid) {
      console.log('loadNotifications: skipped; authResolved=', authResolved, 'uid=', auth?.currentUser?.uid ?? null)
      setNotifications([])
      return
    }

    const getUrl = import.meta.env.VITE_GET_NOTIFICATIONS_URL
    if (!getUrl) {
      console.warn('loadNotifications: missing VITE_GET_NOTIFICATIONS_URL')
      setNotifications([])
      return
    }

    console.log('loadNotifications: firing fetch', {
      url: getUrl.replace(/https?:\/\/[^/]+/i, '[DEPLOYED_HOST]'),
      uid: auth.currentUser.uid,
      authContext,
    })

    setNotificationsLoading(true)
    setNotificationsError('')

    try {
      const idToken = await auth.currentUser.getIdToken()
      const response = await fetch(getUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'list', limit: 30 }),
      })

      const text = await response.text()
      let payload = null
      try {
        payload = JSON.parse(text)
      } catch (e) {
        payload = { message: text }
      }

      console.log('loadNotifications: response', {
        status: response.status,
        ok: response.ok,
        uid: auth.currentUser.uid,
        authContext,
        payload,
        returnedCount: Array.isArray(payload?.notifications) ? payload.notifications.length : 0,
      })

      if (!response.ok) {
        throw new Error(payload?.error || 'Unable to load notifications.')
      }

      const nextNotifications = normalizeNotifications(payload?.notifications)
      console.log('loadNotifications: setNotifications state', {
        uid: auth.currentUser.uid,
        count: nextNotifications.length,
        items: nextNotifications.map((item) => ({ id: item.id, is_read: item.is_read, submission_id: item.submission_id, sender_name: item.sender_name, submission_name: item.submission_name })),
      })
      setNotifications(nextNotifications)
    } catch (err) {
      console.error('Unable to load notifications:', err)
      setNotifications([])
      setNotificationsError(err?.message || 'Unable to load notifications.')
    } finally {
      setNotificationsLoading(false)
    }
  }

  const markNotificationAsRead = async (notificationId, options = {}) => {
    const { silent = false, callback = null } = options
    if (!notificationId || !auth?.currentUser) return

    const getUrl = import.meta.env.VITE_GET_NOTIFICATIONS_URL
    if (!getUrl) return

    try {
      const idToken = await auth.currentUser.getIdToken()
      const response = await fetch(getUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'mark_read', notification_id: notificationId }),
      })

      if (!response.ok) {
        const payloadText = await response.text()
        let payload = null
        try { payload = JSON.parse(payloadText) } catch (e) { payload = { message: payloadText } }
        throw new Error(payload?.error || 'Unable to mark notification as read.')
      }

      setNotifications((current) => current.map((item) => (
        item.id === notificationId ? { ...item, is_read: true } : item
      )))

      if (typeof callback === 'function') {
        callback()
      }
    } catch (err) {
      if (!silent) {
        console.error('Unable to mark notification as read:', err)
      }
    }
  }

  const markAllNotificationsRead = async () => {
    if (!auth?.currentUser) return

    const getUrl = import.meta.env.VITE_GET_NOTIFICATIONS_URL
    if (!getUrl) return

    try {
      const idToken = await auth.currentUser.getIdToken()
      const response = await fetch(getUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'mark_all_read' }),
      })

      if (!response.ok) {
        const payloadText = await response.text()
        let payload = null
        try { payload = JSON.parse(payloadText) } catch (e) { payload = { message: payloadText } }
        throw new Error(payload?.error || 'Unable to mark notifications as read.')
      }

      setNotifications((current) => current.map((item) => ({ ...item, is_read: true })))
    } catch (err) {
      console.error('Unable to mark all notifications as read:', err)
    }
  }

  const resolveNotificationTarget = async (notification) => {
    if (!notification?.submission_id) return

    const targetId = String(notification.submission_id)
    setSelectedSubmissionId(targetId)
    setReviewerSelectedSubmissionId(targetId)
    setChatThreadSubmissionId(targetId)
    setChatModalOpen(true)
    setNotificationsOpen(false)
    setScreen(authContext === 'reviewer' ? 'reviewer-dashboard' : 'dashboard')

    await loadChatMessages(targetId)
    await markNotificationAsRead(notification.id, { silent: true })
  }

  const resolveFirstName = (value, fallback) => {
    const candidate = typeof value === 'string' ? value.trim() : ''
    const firstName = candidate ? candidate.split(/\s+/)[0] : ''
    return firstName || fallback
  }

  const senderLabelFromMessage = (message, isOwnMessage = false) => {
    if (isOwnMessage && authContext === 'reviewer') return 'Reviewer'
    if (isOwnMessage && authContext === 'student') {
      return resolveFirstName(auth?.currentUser?.displayName || profile.name, 'Student')
    }

    if (message?.sender_role === 'reviewer') return 'Reviewer'
    return resolveFirstName(message?.sender_name || message?.senderName, 'Student')
  }

  const toggleSelection = (list, value) =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value]

  const loadChatMessages = async (submissionId) => {
    if (!submissionId) return

    const getUrl = import.meta.env.VITE_GET_MESSAGES_URL
    if (!getUrl) {
      setChatError('Message retrieval endpoint not configured. Add VITE_GET_MESSAGES_URL to your environment.')
      return
    }

    if (!auth?.currentUser) {
      setChatError('Authentication not ready.')
      return
    }

    setChatLoading(true)
    setChatError('')

    try {
      const idToken = await auth.currentUser.getIdToken()
      const response = await fetch(getUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ submission_id: submissionId }),
      })

      const text = await response.text()
      let payload = null
      try {
        payload = JSON.parse(text)
      } catch (e) {
        payload = { message: text }
      }

      if (!response.ok) {
        throw new Error(payload?.error || 'Unable to load messages.')
      }

      const rows = Array.isArray(payload?.messages) ? payload.messages : []
      setChatMessages(rows.map((row) => ({
        id: row.id || `${row.submission_id}-${row.created_at || Date.now()}`,
        from: row.sender_role === 'reviewer' ? 'reviewer' : 'student',
        senderName: senderLabelFromMessage(row),
        text: row.message || '',
        createdAt: row.created_at || null,
      })))
    } catch (err) {
      console.error('Unable to load messages:', err)
      setChatMessages([])
      setChatError(err?.message || 'Unable to load messages.')
    } finally {
      setChatLoading(false)
    }
  }

  const openChatForSubmission = async (submissionId) => {
  setChatThreadSubmissionId(submissionId)
  setChatModalOpen(true)
  setChatDraft('')
  setChatError('')

  window.scrollTo({
    top: 0,
    behavior: 'smooth',
  })

  await loadChatMessages(submissionId)
}

  const sendChatMessage = async (event) => {
    event.preventDefault()
    const trimmedDraft = chatDraft.trim()
    if (!trimmedDraft || !chatThreadSubmissionId) return

    const sendUrl = import.meta.env.VITE_SEND_MESSAGE_URL
    if (!sendUrl) {
      setChatError('Message sending endpoint not configured. Add VITE_SEND_MESSAGE_URL to your environment.')
      return
    }

    if (!auth?.currentUser) {
      setChatError('Authentication not ready.')
      return
    }

    setChatLoading(true)
    setChatError('')

    const isStudentMessage = authContext === 'student'

    try {
      const idToken = await auth.currentUser.getIdToken()
      const response = await fetch(sendUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          submission_id: chatThreadSubmissionId,
          message: trimmedDraft,
          sender_name: authContext === 'reviewer'
            ? 'Reviewer'
            : resolveFirstName(auth?.currentUser?.displayName || profile.name, 'Student'),
        }),
      })

      const text = await response.text()
      let payload = null
      try {
        payload = JSON.parse(text)
      } catch (e) {
        payload = { message: text }
      }

      if (!response.ok) {
        const retryAfterMs = Number(payload?.retry_after_ms || 0)
        const rateLimitCode = payload?.code === 'rate_limited' || payload?.code === 'message_rate_limited'
        const rawMessage = typeof payload?.message === 'string' ? payload.message : ''
        const parsedRetryFromMessage = rawMessage.startsWith('rate_limited:') ? Number(rawMessage.split(':')[1] || 0) : 0
        const resolvedRetryMs = retryAfterMs > 0 ? retryAfterMs : parsedRetryFromMessage
        const isRateLimitPayload = isStudentMessage && (
          rateLimitCode ||
          rawMessage.startsWith('rate_limited:') ||
          rawMessage.includes('messages per minute') ||
          rawMessage.includes('messages per hour') ||
          String(payload?.error || '').includes('rate_limited')
        )

        if (isRateLimitPayload) {
          const waitMs = resolvedRetryMs > 0 ? resolvedRetryMs : (resolvedRetryMs > 60000 ? 60 * 60 * 1000 : 60 * 1000)
          const limitMessage = waitMs > 60000
            ? 'Please wait to send another message. You may only send 30 messages per hour.'
            : 'Please wait to send another message. You may only send 5 messages per minute.'
          const expiration = Date.now() + waitMs
          setChatRateLimitUntil(expiration)
          setChatError(limitMessage)
          showChatRateLimitToast(limitMessage)
          setChatLoading(false)
          return
        }

        throw new Error(payload?.error || 'Unable to send message.')
      }

      const saved = payload?.message || null
      if (saved) {
        setChatMessages((current) => [...current, {
          id: saved.id || `${saved.submission_id}-${saved.created_at || Date.now()}`,
          from: saved.sender_role === 'reviewer' ? 'reviewer' : 'student',
          senderName: senderLabelFromMessage(saved),
          text: saved.message || '',
          createdAt: saved.created_at || new Date().toISOString(),
        }])
      }

      setChatDraft('')
      setChatRateLimitUntil(null)
      console.log('sendChatMessage: message saved; reloading notifications for uid=', auth?.currentUser?.uid ?? null, 'context=', authContext)
      await loadNotifications()
    } catch (err) {
      console.error('Unable to send message:', err)
      setChatError(err?.message || 'Unable to send message.')
    } finally {
      setChatLoading(false)
    }
  }

  useEffect(() => {
    // Submissions are stored only in Firestore; do not write them to localStorage.
  }, [submissions])

  // Listen for persistent submissions when Firebase is configured.
  useEffect(() => {
    const SUPABASE_CONFIGURED = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY)
    if (!SUPABASE_CONFIGURED) {
      setReviewNotice('Supabase not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your environment.')
      return undefined
    }

    let channel = null
    let mounted = true

    // Wait for Firebase auth to resolve before attempting to list student submissions.
    if (!authResolved) {
      console.log('subscribe: delaying subscription until authResolved')
      return undefined
    }

    const mapRow = (row) => ({
      id: row.id,
      title: row.title,
      draft: row.draft,
      writingType: normalizeWritingType(row.writing_type),
      stage: row.stage,
      context: row.context,
      reviewStatus: row.review_status,
      responseTime: row.response_time,
      feedback: row.feedback || null,
      highlights: normalizeSubmissionHighlights(row.highlights || []),
      comments: row.comments || [],
      questionReplies: row.question_replies || [],
      userId: row.user_id,
      userEmail: row.user_email,
      submitted_at: row.submitted_at,
      responded_at: row.responded_at,
      submittedAt: formatTimestamp(row.submitted_at) || 'Unknown',
      respondedAt: formatTimestamp(row.responded_at) || null,
    })

    const handleInsert = (row) => {
      // student-only view: ignore other users' submissions
      if (authUid && authContext !== 'reviewer' && row.user_id !== authUid) return
      setSubmissions((current) => [mapRow(row), ...current])
    }

    const handleUpdate = (row) => {
      setSubmissions((current) => current.map((s) => (s.id === row.id ? mapRow(row) : s)))
    }

    const subscribe = async () => {
      try {
        let res
        if (authUid && authContext !== 'reviewer') {
          // Student flow: call secure Edge Function with Firebase ID token
          const getUrl = import.meta.env.VITE_GET_SUBMISSIONS_URL
          if (!getUrl) {
            console.error('get-submissions URL not configured')
            setReviewNotice('Submission listing endpoint not configured.')
            return
          }

          // Ensure auth.currentUser available
          if (!auth?.currentUser) {
            console.log('subscribe: auth.currentUser not available yet')
            setReviewNotice('Authentication not ready')
            return
          }

          const idToken = await auth.currentUser.getIdToken()
          console.log('get-submissions: calling Edge Function; uid=', auth.currentUser.uid, 'idTokenLength=', idToken?.length || 0)

          const fetchResp = await fetch(getUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({}),
          })

          const fetchText = await fetchResp.text()
          let fetchData = null
          try { fetchData = JSON.parse(fetchText) } catch (e) { fetchData = fetchText }

          if (!fetchResp.ok) {
            console.error('get-submissions Edge Function error', fetchResp.status, fetchData)
            res = { error: fetchData || true, data: [] }
          } else {
            res = { error: null, data: fetchData?.submissions || [] }
          }
        } else if (authContext === 'reviewer') {
          const getReviewUrl = import.meta.env.VITE_GET_REVIEW_SUBMISSIONS_URL
          if (!getReviewUrl) {
            console.error('get-review-submissions URL not configured')
            setReviewNotice('Reviewer submission listing endpoint not configured.')
            return
          }

          if (!auth?.currentUser) {
            console.log('subscribe (reviewer): auth.currentUser not available yet')
            setReviewNotice('Authentication not ready')
            return
          }

          const idToken = await auth.currentUser.getIdToken()
          console.log('get-review-submissions: calling Edge Function; uid=', auth.currentUser.uid, 'idTokenLength=', idToken?.length || 0)

          const fetchResp = await fetch(getReviewUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({}),
          })

          const fetchText = await fetchResp.text()
          let fetchData = null
          try { fetchData = JSON.parse(fetchText) } catch (e) { fetchData = fetchText }

          if (!fetchResp.ok) {
            console.error('get-review-submissions Edge Function error', fetchResp.status, fetchData)
            res = { error: fetchData || true, data: [] }
          } else {
            res = { error: null, data: fetchData?.submissions || [] }
          }
        } else {
          res = await supabase.from('submissions').select('*').order('submitted_at', { ascending: false })
        }

        // Diagnostic logging for subscription fetch
        try {
          console.log('subscriptions: authUid=', authUid, 'authContext=', authContext)
          if (res.error) {
            console.log('subscriptions: fetch error', res.error)
          } else {
            const ids = (res.data || []).map((r) => r.id)
            console.log('subscriptions: fetched rows=', (res.data || []).length, 'ids=', ids)
          }
        } catch (diagErr) {
          console.log('subscriptions: diagnostic error', diagErr)
        }

        if (res.error) {
          console.error('Error fetching submissions', res.error)
          setReviewNotice('Unable to load submissions from the server.')
          return
        }

        const docs = (res.data || []).map(mapRow)
        if (!mounted) return
        setSubmissions(docs)

        // subscribe to inserts and updates
        channel = supabase
          .channel('public:submissions')
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'submissions' }, (payload) => {
            handleInsert(payload.new)
          })
          .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'submissions' }, (payload) => {
            handleUpdate(payload.new)
          })

        await channel.subscribe()
      } catch (err) {
        console.error('Error listening to submissions:', err)
        setReviewNotice('Unable to load submissions from the server.')
      }
    }

    subscribe()

    return () => {
      mounted = false
      if (channel) supabase.removeChannel(channel)
    }
  }, [hasFirebaseConfig, db, authUid, authResolved, authContext])

  useEffect(() => {
    if (!auth) {
      setAuthMessage('Add your Firebase credentials to enable Google sign-in.')
      setAuthResolved(true)
      setScreen('landing')
      setNotifications([])
      return undefined
    }

    let active = true

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!active) return

      const nextUser = user ?? null
      setAuthUid(nextUser?.uid ?? null)
      setAuthResolved(true)

      if (!nextUser) {
        ageConfirmationInFlightRef.current = null
        ageConfirmationConfirmedRef.current = null
        ageConfirmationCheckInFlightRef.current.clear()
        ageConfirmationStatusRef.current.clear()
        ageGateActiveForUidRef.current = null

        if (reviewerUnauthorizedRef.current) {
          setAuthContext('student')
          setReviewerLoggedIn(false)
          setReviewerAuthState('idle')
          setReviewerSelectedSubmissionId(null)
          setReviewNotice('This Google account is not authorized for reviewer access.')
          setScreen('reviewer-login')
          reviewerUnauthorizedRef.current = false
          setNotifications([])
          return
        }

        setAuthContext('student')
        setReviewerLoggedIn(false)
        setReviewerAuthState('idle')
        setReviewerSelectedSubmissionId(null)
        setReviewNotice('')
        setScreen('landing')
        setNotifications([])
        return
      }

      if (reviewerAuthInFlightRef.current) {
        return
      }

      if (ageConfirmationInFlightRef.current === nextUser.uid || ageGateActiveForUidRef.current === nextUser.uid) {
        return
      }

      const normalizedEmail = nextUser.email?.toLowerCase() || ''
      setScreen('loading')

      if (ageConfirmationConfirmedRef.current === nextUser.uid || ageConfirmationStatusRef.current.has(nextUser.uid)) {
        setAuthMessage('')
      } else {
        if (ageConfirmationCheckInFlightRef.current.has(nextUser.uid)) {
          return
        }

        ageConfirmationCheckInFlightRef.current.add(nextUser.uid)
        try {
          const storedAgeConfirmed = await checkStoredAgeConfirmation(nextUser.uid)
          if (storedAgeConfirmed === null) {
            ageGateActiveForUidRef.current = nextUser.uid
            setAuthContext('student')
            setAuthMessage('We could not verify your age confirmation. Please try again.')
            setAgeGateOpen(true)
            setAgeGateError('We could not verify your age confirmation right now. Please try again.')
            setScreen('auth')
            return
          }

          if (!storedAgeConfirmed) {
            ageGateActiveForUidRef.current = nextUser.uid
            setAuthContext('student')
            setAuthMessage('We need to confirm that you are 13 or older before continuing.')
            setAgeGateOpen(true)
            setAgeGateError('DraftSpace accounts are for users who are 13 or older.')
            setScreen('auth')
            return
          }

          ageConfirmationConfirmedRef.current = nextUser.uid
          ageConfirmationStatusRef.current.add(nextUser.uid)
        } finally {
          ageConfirmationCheckInFlightRef.current.delete(nextUser.uid)
        }
      }

      setProfile((current) => ({
        ...current,
        name: nextUser.displayName?.split(' ')[0] || current.name,
        email: normalizedEmail || current.email,
      }))
      setAuthMessage('')

      const reviewerSessionEnabled = readReviewerSession()
      if (reviewerSessionEnabled) {
        setReviewerAuthState('pending')
        setReviewNotice('Checking reviewer access…')
        setScreen('reviewer-login')

        const verifyUrl = import.meta.env.VITE_VERIFY_REVIEWER_URL
        if (verifyUrl) {
          try {
            const idToken = await nextUser.getIdToken()
            const resp = await fetch(verifyUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ idToken }),
            })

            const text = await resp.text()
            let data = null
            try { data = JSON.parse(text) } catch (e) { data = text }

            if (resp.ok && data?.isReviewer) {
              setAuthContext('reviewer')
              setReviewerLoggedIn(true)
              setReviewerAuthState('authorized')
              setReviewerSelectedSubmissionId(submissions[0]?.id ?? null)
              setScreen('reviewer-dashboard')
              setReviewNotice('')
              return
            }
          } catch (err) {
            console.log('Reviewer session restoration failed', err)
          }
        }

        writeReviewerSession(false)
        setAuthContext('student')
        setReviewerLoggedIn(false)
        setReviewerAuthState('unauthorized')
        setReviewNotice('This Google account is not authorized for reviewer access.')
        setScreen('reviewer-login')
        await signOut(auth)
        return
      }

      setAuthContext('student')
      if (normalizedEmail && hasCompletedOnboarding(normalizedEmail)) {
        setScreen('dashboard')
        return
      }

      setAccountStage('onboarding')
      setScreen('onboarding')
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [auth])

  useEffect(() => {
    if (!authResolved || !auth?.currentUser) {
      setNotifications([])
      return
    }

    loadNotifications()
  }, [authResolved, authUid, authContext])

  useEffect(() => {
    const handlePointerDown = (event) => {
      if (notificationRef.current && !notificationRef.current.contains(event.target)) {
        setNotificationsOpen(false)
      }
    }

    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [])

  // Ensure the reviewerFeedback state mirrors the currently selected submission
  // so completed reviews show the stored content and pending reviews start empty.
  useEffect(() => {
    if (!reviewerSelectedSubmission) {
      setReviewerFeedback({ overall: '', strengths: '', areas: '', voice: '', next: '' })
      return
    }

    const fb = reviewerSelectedSubmission.feedback || {}
    setReviewerFeedback({
      overall: fb.overall || '',
      strengths: fb.strengths || '',
      areas: fb.areas || '',
      voice: fb.voice || '',
      next: fb.next || '',
    })
  }, [reviewerSelectedSubmissionId, reviewerSelectedSubmission])

  // Proper reviewer sign-out: fully sign out of Firebase and clear reviewer state
  const handleReviewerSignOut = async () => {
    try {
      if (auth) await signOut(auth)
    } catch (err) {
      console.error('Error signing out:', err)
    }
    writeReviewerSession(false)
    setReviewerLoggedIn(false)
    setReviewerAuthState('idle')
    setReviewerSelectedSubmissionId(null)
    setReviewerFeedback({ overall: '', strengths: '', areas: '', voice: '', next: '' })
    setAuthContext('student')
    setScreen('landing')
    setReviewNotice('')
    try { if (supabase && typeof supabase.removeAllChannels === 'function') supabase.removeAllChannels() } catch (e) { /* ignore */ }
  }

  // If a reviewer signs in and no submission is selected yet, pick the newest one.
  useEffect(() => {
    if (reviewerLoggedIn && submissions.length > 0 && !reviewerSelectedSubmissionId) {
      setReviewerSelectedSubmissionId(submissions[0].id)
    }
  }, [reviewerLoggedIn, submissions, reviewerSelectedSubmissionId])

  const openAuth = () => {
    setAuthContext('student')
    setAccountStage('auth')
    setAgeGateError('')
    setAgeGateOpen(false)
    setScreen('auth')
  }

  const startStudentReviewLoginAnimation = () => {
    setStudentReviewOpen(false)
    setStudentReviewRating(0)
    setStudentReviewSuggestions('')
    setStudentReviewTestimonial('')
    setStudentReviewConsent(false)
    setStudentReviewError('')
    setStudentReviewSuccess('')
    setStudentReviewGlowing(false)
    setStudentReviewAnimating(true)
  }

  const handleGoogleSignIn = async (confirmedAge = false) => {
    if (!auth || !googleProvider) {
      setAuthMessage('Google sign-in is not configured yet. Add your Firebase credentials to enable it.')
      return
    }

    setAuthContext('student')

    try {
      if (!confirmedAge) {
        const result = await signInWithPopup(auth, googleProvider)
        const user = result.user
        const normalizedEmail = user.email?.toLowerCase() || ''

        setScreen('loading')
        ageConfirmationInFlightRef.current = user.uid

        try {
          const storedAgeConfirmed = await checkStoredAgeConfirmation(user.uid)

          if (storedAgeConfirmed === null) {
            ageGateActiveForUidRef.current = user.uid
            setAuthMessage('We could not verify your age confirmation. Please try again.')
            setAgeGateError('We could not verify your age confirmation right now. Please try again.')
            setAgeGateOpen(true)
            setScreen('auth')
            await signOut(auth)
            return
          }

          if (!storedAgeConfirmed) {
            ageGateActiveForUidRef.current = user.uid
            setAuthMessage('We need to confirm that you are 13 or older before continuing.')
            setAgeGateError('DraftSpace accounts are for users who are 13 or older.')
            setAgeGateOpen(true)
            setScreen('auth')
            return
          }

          ageConfirmationConfirmedRef.current = user.uid
          ageConfirmationStatusRef.current.add(user.uid)
        } finally {
          ageConfirmationInFlightRef.current = null
        }

        startStudentReviewLoginAnimation()

        setProfile((current) => ({
          ...current,
          name: user.displayName?.split(' ')[0] || current.name,
          email: normalizedEmail || current.email,
        }))

        if (normalizedEmail && hasCompletedOnboarding(normalizedEmail)) {
          setAccountStage('auth')
          setScreen('dashboard')
          setAuthMessage('')
          return
        }

        setAccountStage('onboarding')
        setScreen('onboarding')
        setAuthMessage('')
        return
      }

      const user = auth.currentUser
      if (!user) {
        setAuthMessage('Google sign-in did not complete. Please try again.')
        return
      }

      ageConfirmationInFlightRef.current = user.uid
      setScreen('loading')

      try {
        const persisted = await persistAgeConfirmation(user)
        if (!persisted) {
          setAgeGateError('We could not save your age confirmation. Please try again.')
          setAgeGateOpen(true)
          setAuthMessage('We could not complete your account setup. Please try again.')
          setScreen('auth')
          await signOut(auth)
          return
        }

        const verifiedAfterSave = await checkStoredAgeConfirmation(user.uid)
        if (verifiedAfterSave !== true) {
          setAgeGateError('We could not confirm that your age information was saved. Please try again.')
          setAgeGateOpen(true)
          setScreen('auth')
          setAuthMessage('We could not complete your account setup. Please try again.')
          await signOut(auth)
          return
        }

        ageConfirmationConfirmedRef.current = user.uid
        ageConfirmationStatusRef.current.add(user.uid)
        ageGateActiveForUidRef.current = null
      } finally {
        ageConfirmationInFlightRef.current = null
      }

      const normalizedEmail = user.email?.toLowerCase() || ''
      setProfile((current) => ({
        ...current,
        name: user.displayName?.split(' ')[0] || current.name,
        email: normalizedEmail || current.email,
      }))

      if (normalizedEmail && hasCompletedOnboarding(normalizedEmail)) {
        setAccountStage('auth')
        setScreen('dashboard')
        setAuthMessage('')
        return
      }

      setAccountStage('onboarding')
      setScreen('onboarding')
      setAuthMessage('')
    } catch (error) {
      const errorCode = error?.code || ''
      if (errorCode === 'auth/popup-closed-by-user' || errorCode === 'auth/cancelled-popup-request') {
        setAuthMessage('')
        setScreen('auth')
        return
      }
      setAuthMessage('Google sign-in did not complete. Please try again.')
    }
  }

  const handleOnboardingSubmit = (event) => {
    event.preventDefault()
    markOnboardingComplete(profile.email)
    setScreen('dashboard')
  }

  const handleSignOut = async () => {
    if (!auth) return
    await signOut(auth)
    setStudentReviewOpen(false)
    setStudentReviewAnimating(false)
    setStudentReviewGlowing(false)
    setStudentReviewError('')
    setStudentReviewSuccess('')
    setReviewerLoggedIn(false)
    setReviewerAuthState('idle')
    setAuthContext('student')
    ageConfirmationInFlightRef.current = null
    ageConfirmationConfirmedRef.current = null
    ageConfirmationCheckInFlightRef.current.clear()
    ageConfirmationStatusRef.current.clear()
    ageGateActiveForUidRef.current = null
    setScreen('landing')
    setAuthMessage('You signed out. Sign in again anytime.')
  }

  const startNewSubmission = () => {
    setDraftForm({ title: '', draft: '', writingType: [], stage: 'Drafting', context: '' })
    setWizardStep(1)
    setScreen('submission-step-1')
  }

  const attemptStartNewSubmission = () => {
    if (!authResolved || !authUid) {
      setReviewNotice('Please sign in before submitting your draft.')
      return
    }

    if (submissionLimitState.dailyLimitReached) {
      triggerSubmissionConstraintNotice(
        `You've reached your daily submission limit. You can submit again in ${formatDurationForMessage(submissionLimitState.dailyResetRemainingMs)}.`,
      )
      return
    }

    if (submissionLimitState.cooldownRemainingMs > 0) {
      triggerSubmissionConstraintNotice(
        `Please wait ${formatDurationForMessage(submissionLimitState.cooldownRemainingMs)} before submitting again.`,
      )
      return
    }

    startNewSubmission()
  }

  const goToSubmissionStep = (step) => {
    setWizardStep(step)
    setScreen(`submission-step-${step}`)
  }

  const goToDashboard = () => {
    setScreen('dashboard')
  }

  const handleWizardNext = () => {
    if (wizardStep === 1) {
      if (!draftForm.title || !draftForm.draft) {
        setReviewNotice('Please add a title and paste your draft before continuing.')
        return
      }

      if (submissionWordCount > MAX_SUBMISSION_WORD_COUNT) {
        setReviewNotice(
          `Your draft is ${submissionWordCount.toLocaleString()} words. Please reduce it to ${MAX_SUBMISSION_WORD_COUNT.toLocaleString()} words or fewer before submitting.`,
        )
        return
      }

      setReviewNotice('')
      goToSubmissionStep(2)
      return
    }

    if (wizardStep === 2) {
      if (!draftForm.writingType.length) {
        setReviewNotice('Choose at least one kind of writing so your reviewer can understand the piece.')
        return
      }
      setReviewNotice('')
      goToSubmissionStep(3)
      return
    }

    if (wizardStep === 3) {
      setReviewNotice('')
      const submit = async () => {
        console.log('submit() invoked: wizardStep=3, authResolved=', authResolved, 'authUid=', authUid, 'hasFirebaseConfig=', hasFirebaseConfig)

        if (!hasFirebaseConfig) {
          setReviewNotice('Submission failed: server not configured. Please try again later.')
          return
        }

        if (!authResolved) {
          setReviewNotice('Authentication is still resolving. Please wait a moment and try again.')
          return
        }

        if (!authUid) {
          setReviewNotice('Please sign in before submitting your draft.')
          return
        }

        const nextWordCount = countWords(draftForm.draft)
        if (nextWordCount > MAX_SUBMISSION_WORD_COUNT) {
          setReviewNotice(
            `Your draft is ${nextWordCount.toLocaleString()} words. Please reduce it to ${MAX_SUBMISSION_WORD_COUNT.toLocaleString()} words or fewer before submitting.`,
          )
          return
        }

        if (submissionLimitState.dailyLimitReached) {
          triggerSubmissionConstraintNotice(
            `You've reached your daily submission limit. You can submit again in ${formatDurationForMessage(submissionLimitState.dailyResetRemainingMs)}.`,
          )
          return
        }

        if (submissionLimitState.cooldownRemainingMs > 0) {
          triggerSubmissionConstraintNotice(
            `Please wait ${formatDurationForMessage(submissionLimitState.cooldownRemainingMs)} before submitting again.`,
          )
          return
        }

        try {
          const submissionPayload = {
            title: draftForm.title,
            review_status: 'Awaiting review',
            response_time: 'Within 72 hours',
            stage: draftForm.stage,
            writing_type: Array.isArray(draftForm.writingType) ? draftForm.writingType[0] || '' : draftForm.writingType || '',
            draft: draftForm.draft,
            context: draftForm.context,
            comments: [],
            question_replies: [],
            user_email: profile.email || null,
          }

          const submitUrl = import.meta.env.VITE_SUBMIT_SUBMISSION_URL
          console.log('submitUrl from env:', submitUrl)
          if (!submitUrl) {
            setReviewNotice('Submission endpoint not configured. Contact the admin.')
            return
          }

          console.log('About to call auth.currentUser.getIdToken(); hasCurrentUser=', !!auth?.currentUser, 'uid=', auth?.currentUser?.uid || null)
          const idToken = await auth.currentUser.getIdToken()

          console.log('Submission diagnostics:', { hasCurrentUser: !!auth?.currentUser, uid: auth?.currentUser?.uid || null, hasIdToken: Boolean(idToken), idTokenLength: idToken?.length || 0 })
          console.log('About to fetch submitUrl; idToken present=', Boolean(idToken))
          const resp = await fetch(submitUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ submission: submissionPayload }),
          })

          const text = await resp.text()
          let data = null
          try { data = JSON.parse(text) } catch (e) { data = text }

          if (!resp.ok) {
            const serverMessage = typeof data === 'object' && data && typeof data.message === 'string'
              ? data.message
              : 'Unable to save your submission. Please try again.'

            const serverCode = typeof data === 'object' && data && typeof data.code === 'string'
              ? data.code
              : ''

            console.error('Submission Edge Function error', resp.status, data)

            if (serverCode === 'daily_limit_reached') {
              triggerSubmissionConstraintNotice(
                `You've reached your daily submission limit. You can submit again in ${formatDurationForMessage(submissionLimitState.dailyResetRemainingMs || 0)}.`,
              )
              return
            }

            if (serverCode === 'cooldown_active') {
              triggerSubmissionConstraintNotice(
                `Please wait ${formatDurationForMessage(submissionLimitState.cooldownRemainingMs || 0)} before submitting again.`,
              )
              return
            }

            if (serverCode === 'word_limit_exceeded') {
              setReviewNotice(serverMessage)
              return
            }

            setReviewNotice(serverMessage)
            return
          }

          const inserted = data?.submission || null
          if (!inserted) {
            console.error('Submission Edge Function returned unexpected payload', data)
            setReviewNotice('Unable to save your submission. Please try again.')
            return
          }

          const mapped = {
            id: inserted.id,
            title: inserted.title,
            draft: inserted.draft,
            writingType: normalizeWritingType(inserted.writing_type),
            stage: inserted.stage,
            context: inserted.context,
            reviewStatus: inserted.review_status,
            responseTime: inserted.response_time,
            feedback: inserted.feedback || null,
            highlights: normalizeSubmissionHighlights(inserted.highlights || []),
            comments: inserted.comments || [],
            questionReplies: inserted.question_replies || [],
            userId: inserted.user_id,
            userEmail: inserted.user_email,
            submitted_at: inserted.submitted_at,
            responded_at: inserted.responded_at,
            submittedAt: formatTimestamp(inserted.submitted_at) || 'Unknown',
            respondedAt: formatTimestamp(inserted.responded_at) || null,
          }

          setSubmissions((current) => [mapped, ...current])
          setSelectedSubmissionId(inserted.id)
          setScreen('submission-success')
          setReviewNotice('')
        } catch (err) {
          console.error('Error saving submission:', err)
          setReviewNotice('Unable to save your submission. Please try again.')
        }
      }

      submit()
    }
  }

  const handleReviewerGoogleSignIn = async () => {
    if (!auth || !googleProvider) {
      setReviewNotice('Google sign-in is not configured yet. Add your Firebase credentials to enable it.')
      return
    }

    reviewerAuthInFlightRef.current = true
    reviewerUnauthorizedRef.current = false
    setAuthContext('reviewer')
    setReviewerLoggedIn(false)
    setReviewerAuthState('pending')
    setReviewNotice('Checking reviewer access…')
    setScreen('reviewer-login')

    try {
      const result = await signInWithPopup(auth, googleProvider)
      // Log sign-in success and Firebase UID (no tokens)
      console.log('Reviewer sign-in: signInWithPopup succeeded; uid=', result.user?.uid)

      // get a fresh Firebase ID token and POST to the Supabase Edge Function
      const idToken = await result.user.getIdToken()

      const verifyUrl = import.meta.env.VITE_VERIFY_REVIEWER_URL
      // Log presence/value (non-secret): show whether present and the host if parseable
      try {
        if (verifyUrl) {
          const host = new URL(verifyUrl).host
          console.log('VITE_VERIFY_REVIEWER_URL: present; host=', host)
        } else {
          console.log('VITE_VERIFY_REVIEWER_URL: missing')
        }
      } catch (e) {
        console.log('VITE_VERIFY_REVIEWER_URL: present; (unparsable)')
      }

      if (!verifyUrl) {
        reviewerUnauthorizedRef.current = true
        writeReviewerSession(false)
        // No verification endpoint configured
        await signOut(auth)
        setReviewerLoggedIn(false)
        setReviewerAuthState('unauthorized')
        setReviewNotice('Reviewer verification endpoint not configured. Contact the admin.')
        setScreen('reviewer-login')
        return
      }

      console.log('About to POST to reviewer verification endpoint')
      const resp = await fetch(verifyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      })

      console.log('verify-reviewer response status=', resp.status, resp.statusText)

      // read response text and attempt to parse JSON for logging
      const respText = await resp.text()
      let data = null
      try {
        data = JSON.parse(respText)
        console.log('verify-reviewer response JSON=', data)
      } catch (parseErr) {
        console.log('verify-reviewer response text=', respText)
      }

      if (!resp.ok || !data?.isReviewer) {
        reviewerUnauthorizedRef.current = true
        writeReviewerSession(false)
        await signOut(auth)
        setReviewerLoggedIn(false)
        setReviewerAuthState('unauthorized')
        setReviewNotice('This Google account is not authorized for reviewer access.')
        setScreen('reviewer-login')
        return
      }

      const reviewerEmail = result.user.email?.toLowerCase() ?? ''
      writeReviewerSession(true)
      setProfile((current) => ({
        ...current,
        name: result.user.displayName?.split(' ')[0] || current.name,
        email: reviewerEmail || current.email,
      }))
      setReviewerLoggedIn(true)
      setReviewerAuthState('authorized')
      setReviewerSelectedSubmissionId(submissions[0]?.id ?? null)
      setScreen('reviewer-dashboard')
      setReviewNotice('')
      return
    } catch (error) {
      // Log the caught error name and message; do not log any tokens
      console.error('Reviewer sign-in error:', error?.name, error?.message)
      setReviewerLoggedIn(false)
      setReviewerAuthState('unauthorized')
      setReviewNotice(error?.message || 'Google sign-in did not complete. Please try again.')
      setScreen('reviewer-login')
      reviewerUnauthorizedRef.current = true
      writeReviewerSession(false)
      try {
        await signOut(auth)
      } catch (err) {
        console.error('Unable to sign out after reviewer sign-in error:', err)
      }
    } finally {
      reviewerAuthInFlightRef.current = false
    }
  }

  const saveSubmissionHighlights = async (submissionId, highlights) => {
    if (!submissionId || !auth?.currentUser) {
      return null
    }

    const saveUrl = import.meta.env.VITE_UPDATE_SUBMISSION_HIGHLIGHTS_URL
    if (!saveUrl) {
      setReviewNotice('Highlight save endpoint not configured.')
      return null
    }

    const normalizedHighlights = normalizeSubmissionHighlights(highlights)
    const requestNumber = (highlightSaveRequestRef.current[submissionId] || 0) + 1
    highlightSaveRequestRef.current[submissionId] = requestNumber

    const lastConfirmed = lastConfirmedHighlightsRef.current[submissionId] || normalizeSubmissionHighlights(
      submissions.find((item) => item.id === submissionId)?.highlights || [],
    )

    setSubmissions((current) => current.map((s) => (s.id === submissionId ? { ...s, highlights: normalizedHighlights } : s)))

    try {
      const idToken = await auth.currentUser.getIdToken()
      const resp = await fetch(saveUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          submission_id: submissionId,
          highlights: normalizedHighlights,
        }),
      })

      const text = await resp.text()
      let data = null
      try { data = JSON.parse(text) } catch (e) { data = text }

      if (highlightSaveRequestRef.current[submissionId] !== requestNumber) {
        return null
      }

      if (!resp.ok) {
        console.error('update-submission-highlights failed', resp.status, data)
        setSubmissions((current) => current.map((s) => (s.id === submissionId ? { ...s, highlights: lastConfirmed } : s)))
        setReviewNotice('Unable to save the highlight. Your latest change was not saved.')
        return null
      }

      const nextHighlights = normalizeSubmissionHighlights(data?.highlights || normalizedHighlights)
      lastConfirmedHighlightsRef.current[submissionId] = nextHighlights
      setSubmissions((current) => current.map((s) => (s.id === submissionId ? { ...s, highlights: nextHighlights } : s)))
      return nextHighlights
    } catch (err) {
      if (highlightSaveRequestRef.current[submissionId] !== requestNumber) {
        return null
      }

      console.error('Error saving highlights', err)
      setSubmissions((current) => current.map((s) => (s.id === submissionId ? { ...s, highlights: lastConfirmed } : s)))
      setReviewNotice('Unable to save the highlight. Your latest change was not saved.')
      return null
    }
  }

  const openFeedbackSection = (sectionId) => {
    const targetSection = sectionId || 'overall'
    const cardId = `feedback-card-${targetSection}`
    const card = document.getElementById(cardId)
    if (!card) return

    card.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightFlashSectionId(targetSection)
    window.setTimeout(() => setHighlightFlashSectionId(null), 1200)
  }

  const handleHighlightAction = async ({ action, highlightId, sectionId, selectionText, range, top, left }) => {
    const activeSubmission = reviewerSelectedSubmission || selectedSubmission
    if (!activeSubmission) return

    const currentHighlights = normalizeSubmissionHighlights(activeSubmission.highlights || [])

    if (action === 'create' && selectionText && range) {
      const container = document.getElementById(`draft-content-${activeSubmission.id}`)
if (!container) return

if (
  !container.contains(range.startContainer) ||
  !container.contains(range.endContainer)
) {
  setSelectionToolbar(null)
  setReviewNotice('Please select text inside the essay.')
  return
}

const startRange = document.createRange()
const endRange = document.createRange()

startRange.selectNodeContents(container)
endRange.selectNodeContents(container)
      startRange.setEnd(range.startContainer, range.startOffset)
      endRange.setEnd(range.endContainer, range.endOffset)

      const startOffset = startRange.toString().length
      const endOffset = endRange.toString().length
      const nextText = activeSubmission.draft.slice(startOffset, endOffset)
      if (!nextText || nextText.trim() !== selectionText.trim()) {
        setSelectionToolbar(null)
        setReviewNotice('Unable to anchor this highlight to the draft text. Please try a different selection.')
        return
      }

      const nextHighlight = {
        id: `highlight-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        section_id: sectionId,
        section: sectionId,
        start_offset: startOffset,
        end_offset: endOffset,
        selected_text: selectionText,
        quote: selectionText,
        color: getFeedbackSectionMeta(sectionId).color,
      }

      const nextHighlights = [...currentHighlights, nextHighlight]
      const savedHighlights = await saveSubmissionHighlights(activeSubmission.id, nextHighlights)
      if (savedHighlights) {
        setSelectionToolbar(null)
        setHighlightEditor(null)
        setReviewNotice('')
      }
      return
    }

    if (highlightId && !action) {
      setSelectionToolbar(null)
      setHighlightEditor({
        highlightId,
        top: top || 0,
        left: left || 0,
      })
      return
    }

    if (action === 'recolor' && highlightId) {
      const targetHighlight = currentHighlights.find((item) => item.id === highlightId)
      if (!targetHighlight) return

      const nextHighlights = currentHighlights.map((item) => (item.id === highlightId ? {
        ...item,
        section_id: sectionId,
        section: sectionId,
        color: getFeedbackSectionMeta(sectionId).color,
      } : item))

      const savedHighlights = await saveSubmissionHighlights(activeSubmission.id, nextHighlights)
      if (savedHighlights) {
        setHighlightEditor(null)
        setReviewNotice('')
      }
      return
    }

    if (action === 'create' && top != null && left != null) {
      setSelectionToolbar({ top, left, selectedText: selectionText || '', range, source: 'manual' })
    }
  }

  const handleHighlightRemove = async (highlightId) => {
    const activeSubmission = reviewerSelectedSubmission || selectedSubmission
    if (!activeSubmission) return

    const currentHighlights = normalizeSubmissionHighlights(activeSubmission.highlights || [])
    const nextHighlights = currentHighlights.filter((item) => item.id !== highlightId)
    const savedHighlights = await saveSubmissionHighlights(activeSubmission.id, nextHighlights)
    if (savedHighlights) {
      setHighlightEditor(null)
      setReviewNotice('')
    }
  }

  const handleHighlightClick = (highlight) => {
    const sectionId = highlight.section_id || highlight.section || 'overall'
    openFeedbackSection(sectionId)
  }

  const sendReviewerFeedback = () => {
    if (!reviewerSelectedSubmission) return

    const persistFeedback = async () => {
      const SUPABASE_CONFIGURED = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY)
      if (!SUPABASE_CONFIGURED) {
        setReviewNotice('Feedback cannot be saved: Supabase not configured.')
        return
      }

      try {
        // send review to server-side submit-review Edge Function
        const submitUrl = import.meta.env.VITE_SUBMIT_REVIEW_URL
        if (!submitUrl) {
          setReviewNotice('Review submission endpoint not configured.')
          return
        }

        if (!auth?.currentUser) {
          setReviewNotice('Authentication not ready.')
          return
        }

        const idToken = await auth.currentUser.getIdToken()

        const payload = {
          submission_id: reviewerSelectedSubmission.id,
          reviewer_email: profile.email || null,
          overall: reviewerFeedback.overall,
          strengths: reviewerFeedback.strengths,
          areas: reviewerFeedback.areas,
          voice: reviewerFeedback.voice,
          next: reviewerFeedback.next,
          review_status: 'Feedback ready',
        }

        const resp = await fetch(submitUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(payload),
        })

        const text = await resp.text()
        let data = null
        try { data = JSON.parse(text) } catch (e) { data = text }

        if (!resp.ok) {
          console.error('submit-review Edge Function error', resp.status, data)
          setReviewNotice('Unable to save feedback. Please try again.')
          return
        }

        const updated = data?.submission || null
        if (!updated) {
          console.error('submit-review returned unexpected payload', data)
          setReviewNotice('Unable to save feedback. Please try again.')
          return
        }

        // Update local submissions state with returned updated row
        const updatedRow = updated
        setSubmissions((current) => current.map((s) => (s.id === updatedRow.id ? {
          id: updatedRow.id,
          title: updatedRow.title,
          draft: updatedRow.draft,
          writingType: normalizeWritingType(updatedRow.writing_type),
          stage: updatedRow.stage,
          context: updatedRow.context,
          reviewStatus: updatedRow.review_status,
          responseTime: updatedRow.response_time,
          feedback: updatedRow.feedback || null,
          highlights: normalizeSubmissionHighlights(updatedRow.highlights || []),
          comments: updatedRow.comments || [],
          questionReplies: updatedRow.question_replies || [],
          userId: updatedRow.user_id,
          userEmail: updatedRow.user_email,
          submitted_at: updatedRow.submitted_at,
          responded_at: updatedRow.responded_at,
          submittedAt: formatTimestamp(updatedRow.submitted_at) || 'Unknown',
          respondedAt: formatTimestamp(updatedRow.responded_at) || null,
        } : s)))


        setFeedbackSubmittedMessage('feedback submitted.')
        setReviewNotice('')
        setScreen('reviewer-dashboard')
      } catch (err) {
        console.error('Error saving feedback:', err)
        setReviewNotice('Unable to save feedback. Please try again.')
      }
    }

    persistFeedback()
  }

  const handleStudentReviewSubmit = async (event) => {
    event.preventDefault()
    if (studentReviewSubmitting) return

    if (!Number.isInteger(studentReviewRating) || studentReviewRating < 1 || studentReviewRating > 5) {
      setStudentReviewError('Please choose a star rating before submitting.')
      return
    }

    const submitUrl = import.meta.env.VITE_DRAFTSPACE_STUDENT_REVIEW_URL
    if (!submitUrl) {
      setStudentReviewError('The DraftSpace feedback form is not configured yet. Please try again later.')
      return
    }

    const currentUser = auth?.currentUser
    if (!currentUser || authContext !== 'student') {
      setStudentReviewError('Please sign in to submit feedback.')
      return
    }

    setStudentReviewSubmitting(true)
    setStudentReviewError('')

    try {
      const idToken = await currentUser.getIdToken()
      const response = await fetch(submitUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          rating: studentReviewRating,
          feature_suggestions: studentReviewSuggestions.trim() || null,
          testimonial: studentReviewTestimonial.trim() || null,
          testimonial_publish_consent: Boolean(studentReviewConsent && studentReviewTestimonial.trim()),
        }),
      })

      const responseText = await response.text()
      let payload = null
      try {
        payload = responseText ? JSON.parse(responseText) : {}
      } catch {
        payload = { error: responseText }
      }

      if (!response.ok) {
        const serverMessage = payload?.error || payload?.message
        if (response.status === 429) {
          throw new Error(serverMessage || 'You can submit another DraftSpace review after 7 days.')
        }
        throw new Error(serverMessage || 'We could not submit your feedback. Please try again.')
      }

      setStudentReviewSuccess('Thank you for helping DraftSpace grow!')
      setStudentReviewError('')
    } catch (error) {
      console.error('Unable to submit DraftSpace student review:', error)
      setStudentReviewError(error?.message || 'We could not submit your feedback. Please try again.')
    } finally {
      setStudentReviewSubmitting(false)
    }
  }

  const shouldShowStudentReviewWidget = Boolean(
    auth?.currentUser &&
    authContext === 'student' &&
    authUid &&
    ageConfirmationStatusRef.current.has(authUid) &&
    !ageGateOpen &&
    screen !== 'auth' &&
    screen !== 'loading'
  )

  return (
    <div className="page-shell">
      {ageNotice && (
        <div className="age-notice-banner" role="status" aria-live="polite">
          <span>{ageNotice}</span>
          <button type="button" className="age-notice-close" aria-label="Close notice" onClick={() => setAgeNotice('')}>×</button>
        </div>
      )}
      {ageGateOpen && (
        <div className="age-gate-backdrop" role="dialog" aria-modal="true" aria-labelledby="age-gate-title">
          <div className="age-gate-card">
            <p className="eyebrow">Age confirmation required</p>
            <h2 id="age-gate-title">Are you 13 years of age or older?</h2>
            <div className="age-gate-options">
              <button
                type="button"
                className="button primary full"
                onClick={async () => {
                  const currentUser = auth?.currentUser
                  setAgeGateError('')
                  setAgeGateOpen(false)
                  ageGateActiveForUidRef.current = null

                  if (!currentUser) {
                    setAuthMessage('Google sign-in did not complete. Please try again.')
                    setScreen('auth')
                    return
                  }

                  setScreen('loading')
                  ageConfirmationInFlightRef.current = currentUser.uid

                  try {
                    const persisted = await persistAgeConfirmation(currentUser)
                    if (!persisted) {
                      setAgeGateError('We could not save your age confirmation. Please try again.')
                      setAgeGateOpen(true)
                      setScreen('auth')
                      setAuthMessage('We could not complete your account setup. Please try again.')
                      return
                    }

                    const verifiedAfterSave = await checkStoredAgeConfirmation(currentUser.uid)
                    if (verifiedAfterSave !== true) {
                      setAgeGateError('We could not confirm that your age information was saved. Please try again.')
                      setAgeGateOpen(true)
                      setScreen('auth')
                      setAuthMessage('We could not complete your account setup. Please try again.')
                      return
                    }

                    ageConfirmationConfirmedRef.current = currentUser.uid
                    ageConfirmationStatusRef.current.add(currentUser.uid)
                    ageGateActiveForUidRef.current = null
                  } finally {
                    ageConfirmationInFlightRef.current = null
                  }

                  startStudentReviewLoginAnimation()

                  const normalizedEmail = currentUser.email?.toLowerCase() || ''
                  setProfile((current) => ({
                    ...current,
                    name: currentUser.displayName?.split(' ')[0] || current.name,
                    email: normalizedEmail || current.email,
                  }))

                  if (normalizedEmail && hasCompletedOnboarding(normalizedEmail)) {
                    setAccountStage('auth')
                    setScreen('dashboard')
                    setAuthMessage('')
                    return
                  }

                  setAccountStage('onboarding')
                  setScreen('onboarding')
                  setAuthMessage('')
                }}
              >
                Yes, I&apos;m 13 or older
              </button>
              <button
                type="button"
                className="button secondary full age-gate-deny"
                onClick={async () => {
                  const message = 'Please get a parent or guardian to help you if needed.'
                  setAgeGateOpen(false)
                  setAgeGateError('')
                  setAgeNotice(message)
                  setScreen('auth')
                  if (auth?.currentUser) {
                    await signOut(auth)
                  }
                }}
              >
                No, I&apos;m under 13
              </button>
            </div>
            {ageGateError && <p className="tiny-note age-gate-message">{ageGateError}</p>}
          </div>
        </div>
      )}
      {chatToast && (
        <div className="chat-toast" role="alert" aria-live="polite">
          {chatToast}
        </div>
      )}
      <header className="topbar">
        <button type="button" className="brand" onClick={() => setScreen('landing')}>
          <span className="brand-mark">✦</span>
          DraftSpace
        </button>
        <nav className="topnav" aria-label="Primary navigation">
          <button type="button" onClick={() => setScreen('landing')}>Home</button>
          <button type="button" onClick={openAuth}>Create account</button>
          <button type="button" onClick={() => setScreen('reviewer-login')}>
            Reviewer access
          </button>
        </nav>

        {auth?.currentUser && (
          <div className="notification-wrapper" ref={notificationRef}>
            <button
              type="button"
              className="notification-bell"
              aria-label="Notifications"
              onClick={async () => {
                const nextState = !notificationsOpen
                console.log('notification bell clicked', {
                  nextState,
                  uid: auth?.currentUser?.uid ?? null,
                  authContext,
                  currentNotificationCount: notifications.length,
                })
                setNotificationsOpen(nextState)
                if (nextState) {
                  await loadNotifications()
                }
              }}
            >
              <span aria-hidden="true">🔔</span>
              {unreadNotificationCount > 0 && (
                <span className="notification-badge">
                  {unreadNotificationCount > 9 ? '9+' : unreadNotificationCount}
                </span>
              )}
            </button>

            {notificationsOpen && (
              <div className="notification-panel" role="dialog" aria-label="Notifications">
                <div className="notification-panel-header">
                  <h3>Notifications</h3>
                  <button type="button" className="link-button" onClick={markAllNotificationsRead}>
                    Mark all as read
                  </button>
                </div>

                {notificationsLoading ? (
                  <div className="notification-empty">Loading notifications…</div>
                ) : notificationsError ? (
                  <div className="notification-empty">{notificationsError}</div>
                ) : notifications.length === 0 ? (
                  <div className="notification-empty">You&apos;re all caught up.</div>
                ) : (
                  <div className="notification-list">
                    {notifications.map((notification) => (
                      <button
                        key={notification.id}
                        type="button"
                        className={`notification-item ${notification.is_read ? 'read' : 'unread'}`}
                        onClick={() => resolveNotificationTarget(notification)}
                      >
                        <div className="notification-item-topline">
                          <strong>New message received</strong>
                          {!notification.is_read && <span className="notification-dot" aria-label="Unread" />}
                        </div>
                        <p>
                          {notification.sender_name ? `${notification.sender_name} sent a new note` : 'A new message is waiting for you.'}
                        </p>
                        <small>
                          {notification.submission_name ? `On "${notification.submission_name}"` : 'View submission'}
                        </small>
                        <span className="notification-time">{formatNotificationTime(notification.created_at)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </header>

      <main id="top">
        <div key={screen} className="page-transition">
        {screen === 'loading' && (
          <section className="flow-card">
            <p className="eyebrow">Loading</p>
            <h2>Checking your session…</h2>
            <p className="flow-copy">Please wait while we restore your DraftSpace account.</p>
          </section>
        )}

        {screen === 'landing' && (
          <>
            <section className="hero section">
              <div className="hero-copy">
                <p className="eyebrow">A calmer place to grow your writing</p>
                <h1>Let your words meet thoughtful readers.</h1>
                <p className="hero-text">
                  DraftSpace is a free space where students submit work and receive warm,
                  human feedback that protects their voice instead of flattening it.
                </p>
                <div className="hero-actions">
                  <button type="button" className="button primary" onClick={openAuth}>
                    Create your account
                  </button>
                  <button type="button" className="button secondary" onClick={() => setScreen('reviewer-login')}>
                    Reviewer access
                  </button>
                </div>
                <ul className="hero-highlights">
                  <li>Free for students</li>
                  <li>Thoughtful feedback</li>
                  <li>Voice first</li>
                </ul>
              </div>

              <div className="hero-visual" aria-hidden="true">
                <svg viewBox="0 0 560 420" role="presentation">
                  <rect x="44" y="60" width="320" height="250" rx="28" className="card-shape" />
                  <rect x="82" y="102" width="110" height="14" rx="7" className="line-shape" />
                  <rect x="82" y="132" width="190" height="10" rx="5" className="line-shape faint" />
                  <rect x="82" y="154" width="170" height="10" rx="5" className="line-shape faint" />
                  <rect x="82" y="188" width="120" height="72" rx="14" className="note-shape" />
                  <rect x="220" y="188" width="96" height="72" rx="14" className="note-shape" />
                  <circle cx="420" cy="156" r="70" className="person-shape" />
                  <rect x="382" y="220" width="82" height="92" rx="24" className="person-shape" />
                  <rect x="388" y="250" width="70" height="58" rx="20" className="person-shape soft" />
                  <path d="M376 118c10-35 56-46 86-22" className="line-shape" />
                  <path d="M188 304c18 24 64 31 92 8" className="line-shape" />
                </svg>
              </div>
            </section>

            <section id="why" className="section split-section">
              <div className="section-copy">
                <p className="eyebrow">Why DraftSpace exists</p>
                <h2>Students need readers, not just corrections.</h2>
                <p>
                  Teachers are stretched thin, and while AI tools can clean up grammar, they
                  can remove personality in the process. DraftSpace is built to provide feedback
                  that helps a writer feel more certain about their work and voice, with genuine feedback
                  from a human to another human.
                </p>
              </div>
              <div className="card card-soft">
                <h3>What makes it different</h3>
                <ul className="bullet-list">
                  <li>Feedback from real students who care about language and ideas.</li>
                  <li>Comments that point to strengths before discussing growth.</li>
                  <li>Room for conversation, not just one-way notes.</li>
                </ul>
              </div>
            </section>

            <section id="difference" className="section">
              <div className="section-intro">
                <p className="eyebrow">A different kind of tool</p>
                <h2>Not a rewrite engine. A conversation partner.</h2>
              </div>
              <div className="feature-grid">
                <article className="feature-card">
                  <h3>Human warmth</h3>
                  <p>Every interaction feels like an attentive reader leaning in.</p>
                </article>
                <article className="feature-card">
                  <h3>Voice first</h3>
                  <p>Reviewers call out where the writer sounds most like themselves.</p>
                </article>
                <article className="feature-card">
                  <h3>Mentorship over correction</h3>
                  <p>Questions invite deeper thinking rather than instant fixes.</p>
                </article>
              </div>
            </section>
          </>
        )}

        {screen === 'auth' && (
          <section className="flow-card">
            <p className="eyebrow">Create your account</p>
            <h2>Sign in with Google to begin.</h2>
            <p className="flow-copy">
              A simple account creates a calm home for your drafts and the feedback that follows.
            </p>
            <button type="button" className="button primary large" onClick={async () => {
              setAgeGateError('')
              setAgeGateOpen(false)
              await handleGoogleSignIn()
            }}>
              Continue with Google
            </button>
            <p className="tiny-note legal-notice">
  By creating an account with Google, you agree to our{" "}
  <a href={termsUrl} target="_blank" rel="noopener noreferrer">
    Terms of Service
  </a>{" "}
  and{" "}
  <a href={privacyPolicyUrl} target="_blank" rel="noopener noreferrer">
    Privacy Policy
  </a>.
</p>
            {authMessage && <p className="tiny-note">{authMessage}</p>}
            {!hasFirebaseConfig && (
              <p className="tiny-note">
                This app is ready for Google auth. Add your Firebase credentials to the environment file to activate it.
              </p>
            )}
          </section>
        )}

        {screen === 'onboarding' && (
          <section className="flow-card">
            <p className="eyebrow">A brief welcome</p>
            <h2>Tell us a little about your writing life.</h2>
            <form onSubmit={handleOnboardingSubmit} className="stacked-form">
              <label className="field">
                <span>What grade level are you in?</span>
                <select
                  value={profile.grade}
                  onChange={(event) => setProfile((current) => ({ ...current, grade: event.target.value }))}
                >
                  {gradeOptions.map((grade) => (
                    <option key={grade} value={grade}>
                      {grade}
                    </option>
                  ))}
                </select>
              </label>

              <fieldset className="field">
                <legend>What kinds of writing do you usually work on?</legend>
                <div className="chip-grid">
                  {interestOptions.map((option) => (
                    <label key={option} className={`chip ${profile.interests.includes(option) ? 'active' : ''}`}>
                      <input
                        type="checkbox"
                        checked={profile.interests.includes(option)}
                        onChange={() =>
                          setProfile((current) => ({
                            ...current,
                            interests: toggleSelection(current.interests, option),
                          }))
                        }
                      />
                      <span>{option}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <fieldset className="field">
                <legend>Why did you join DraftSpace?</legend>
                <div className="chip-grid">
                  {reasonOptions.map((option) => (
                    <label key={option} className={`chip ${profile.reasons.includes(option) ? 'active' : ''}`}>
                      <input
                        type="checkbox"
                        checked={profile.reasons.includes(option)}
                        onChange={() =>
                          setProfile((current) => ({
                            ...current,
                            reasons: toggleSelection(current.reasons, option),
                          }))
                        }
                      />
                      <span>{option}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <button type="submit" className="button primary">
                Continue to your dashboard
              </button>
            </form>
          </section>
        )}

        {screen === 'dashboard' && (
          <section className="dashboard-shell">
            <div className="dashboard-header">
              <div>
                <p className="eyebrow">Welcome back</p>
                <h2>Hello, {profile.name}.</h2>
                <p className="flow-copy">
                  Your drafts are safe here, and your reviewers will help you keep your voice intact.
                </p>
              </div>
              <div className="dashboard-actions">
                <button
                  type="button"
                  className={`button primary ${submissionButtonShake ? 'shake' : ''}`}
                  onClick={attemptStartNewSubmission}
                >
                  Start a new submission
                </button>
                <button type="button" className="button secondary" onClick={handleSignOut}>
                  Sign out
                </button>
              </div>
            </div>

            {submissionLimitNotice && (
              <div className="chat-limit-banner" style={{ marginBottom: '18px' }}>
                {submissionLimitNotice}
              </div>
            )}

            {submissions.length === 0 ? (
              <div className="empty-state">
                <h3>Your writing home is ready.</h3>
                <p>Share a draft whenever you are ready and we will connect you with a thoughtful reader.</p>
                <button
                  type="button"
                  className={`button primary ${submissionButtonShake ? 'shake' : ''}`}
                  onClick={attemptStartNewSubmission}
                >
                  Submit your first draft
                </button>
              </div>
            ) : (
              <div className="submission-grid">
                {submissions.map((item) => (
                  <article key={item.id} className="submission-card">
                    <div className="submission-card-top">
                      <div>
                        <p className="tiny-note">{item.submittedAt}</p>
                        <h3>{item.title}</h3>
                      </div>
                      <span className={`status-pill ${item.reviewStatus === 'Feedback ready' ? 'ready' : ''}`}>
                        {item.reviewStatus}
                      </span>
                    </div>
                    <p className="flow-copy">{item.writingType || ''}</p>
                    <p className="flow-copy">Expected response: {item.responseTime}</p>
                    <div className="card-actions">
                      <button
                        type="button"
                        className="button secondary"
                        onClick={() => {
                          setSelectedSubmissionId(item.id)
                          setScreen('feedback')
                        }}
                      >
                        {item.feedback ? 'Open feedback' : 'View draft'}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {screen === 'submission-step-1' && (
          <section className="flow-card">
            <p className="eyebrow">Step 1 of 3</p>
            <h2>Share your draft.</h2>
            <p className="flow-copy">
              Paste your work here and give it a title. A thoughtful reviewer will see the piece as you intended.
            </p>
            {submissionLimitNotice && (
              <div className="chat-limit-banner" style={{ marginBottom: '14px' }}>
                {submissionLimitNotice}
              </div>
            )}
            <form className="stacked-form" onSubmit={(event) => event.preventDefault()}>
              <label className="field">
                <span>What is this piece called?</span>
                <input
                  value={draftForm.title}
                  onChange={(event) => setDraftForm((current) => ({ ...current, title: event.target.value }))}
                  placeholder="My essay on home"
                />
              </label>

              <label className="field">
                <span>Paste your writing here</span>
                <textarea
                  rows="10"
                  value={draftForm.draft}
                  onChange={(event) => setDraftForm((current) => ({ ...current, draft: event.target.value }))}
                  placeholder="Start pasting your draft..."
                />
              </label>
              <div className="word-counter-row">
                <span className={submissionWordCount > MAX_SUBMISSION_WORD_COUNT ? 'word-counter word-counter-error' : 'word-counter'}>
                  {submissionWordCount.toLocaleString()} / {MAX_SUBMISSION_WORD_COUNT.toLocaleString()} words
                </span>
              </div>
              <div className="form-actions">
                <button type="button" className="button secondary" onClick={goToDashboard}>
                  Cancel
                </button>
                <button type="button" className="button primary" onClick={handleWizardNext}>
                  Continue
                </button>
              </div>
            </form>
          </section>
        )}

        {screen === 'submission-step-2' && (
          <section className="flow-card">
            <p className="eyebrow">Step 2 of 3</p>
            <h2>What kind of writing is this?</h2>
            <p className="flow-copy">
              Select one or more categories so the reviewer can read with the right context.
            </p>
            {submissionLimitNotice && (
              <div className="chat-limit-banner" style={{ marginBottom: '14px' }}>
                {submissionLimitNotice}
              </div>
            )}
            <div className="chip-grid">
              {writingOptions.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`chip ${draftForm.writingType.includes(option) ? 'active' : ''}`}
                  onClick={() =>
                    setDraftForm((current) => ({
                      ...current,
                      writingType: toggleSelection(current.writingType, option),
                    }))
                  }
                >
                  {option}
                </button>
              ))}
            </div>
            <div className="form-actions">
              <button type="button" className="button secondary" onClick={() => goToSubmissionStep(1)}>
                Back
              </button>
              <button type="button" className="button primary" onClick={handleWizardNext}>
                Continue
              </button>
            </div>
          </section>
        )}

        {screen === 'submission-step-3' && (
          <section className="flow-card">
            <p className="eyebrow">Step 3 of 3</p>
            <h2>Share any extra context.</h2>
            <p className="flow-copy">
              This part is optional. Add anything that might help your reviewer understand your intention.
            </p>
            {submissionLimitNotice && (
              <div className="chat-limit-banner" style={{ marginBottom: '14px' }}>
                {submissionLimitNotice}
              </div>
            )}
            <form className="stacked-form" onSubmit={(event) => event.preventDefault()}>
              <label className="field">
                <span>What are you most worried about with this piece?</span>
                <textarea
                  rows="4"
                  value={draftForm.context}
                  onChange={(event) => setDraftForm((current) => ({ ...current, context: event.target.value }))}
                  placeholder="I am unsure whether the ending feels earned..."
                />
              </label>
              <div className="form-actions">
                <button type="button" className="button secondary" onClick={() => goToSubmissionStep(2)}>
                  Back
                </button>
                <button
                  type="button"
                  className="button primary"
                  onClick={handleWizardNext}
                  disabled={!authResolved || !authUid || !hasFirebaseConfig || !import.meta.env.VITE_SUBMIT_SUBMISSION_URL}
                >
                  Send submission
                </button>
                {(!authResolved || !authUid || !hasFirebaseConfig || !import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_ANON_KEY) && (
                  <p className="tiny-note">Sign in required and server must be configured to submit.</p>
                )}
              </div>
            </form>
          </section>
        )}

        {screen === 'submission-success' && (
          <section className="flow-card success-card">
            <div className="checkmark">✓</div>
            <p className="eyebrow">Submission received</p>
            <h2>Your draft is on its way.</h2>
            <p className="flow-copy">
              A reviewer will respond within 72 hours, and a confirmation email has been queued for you.
            </p>
            <div className="card-actions">
              <button type="button" className="button primary" onClick={goToDashboard}>
                Return to your dashboard
              </button>
            </div>
          </section>
        )}

        {screen === 'feedback' && selectedSubmission && (
          <section className="feedback-shell">
            <div className="feedback-essay">
              <div className="feedback-header">
                 <div className="feedback-page-heading">
                  <p className="eyebrow">Feedback for {selectedSubmission.title}</p>
                  <h2>Your reviewer’s notes</h2>
                  <p className="tiny-note">
                    {selectedSubmission.respondedAt ? `Responded ${selectedSubmission.respondedAt}` : 'Awaiting feedback'}
                  </p>
                </div>
                <button type="button" className="button secondary" onClick={goToDashboard}>
                  Back to dashboard
                </button>
              </div>

              <div className="essay-panel">
                <h3>Your draft</h3>
                <SubmissionDraftViewer
                  submission={selectedSubmission}
                  isReviewer={false}
                  selectionToolbar={null}
                  highlightEditor={null}
                  highlightFlashSectionId={highlightFlashSectionId}
                  onSelectionReady={() => {}}
                  onSelectionClear={() => setSelectionToolbar(null)}
                  onHighlightClick={handleHighlightClick}
                  onHighlightAction={handleHighlightAction}
                  onHighlightRemove={handleHighlightRemove}
                />
              </div>

              <div className="comment-stack">
                {selectedSubmission.comments?.map((comment) => (
                  <article key={comment.id} className="comment-card">
                    <p className="comment-passage">“{comment.passage}”</p>
                    <p>{comment.note}</p>
                  </article>
                ))}
              </div>
            </div>

            <div className="feedback-sidebar">
              {FEEDBACK_SECTION_ORDER.map((sectionId) => {
                const meta = getFeedbackSectionMeta(sectionId)
                const content = selectedSubmission.feedback?.[sectionId] || {
                  overall: 'Your reviewer will leave thoughtful notes here once the feedback is ready.',
                  strengths: 'A warm note about what is already working.',
                  areas: 'A few thoughtful suggestions for where to go next.',
                  voice: 'A reminder of what makes your writing feel like you.',
                  next: 'A few gentle questions to keep the conversation going.',
                }[sectionId]

                return (
                  <div
                    key={sectionId}
                    id={`feedback-card-${sectionId}`}
                    className={`card card-soft feedback-card ${highlightFlashSectionId === sectionId ? 'flash' : ''}`}
                    style={{ background: meta.color, borderColor: meta.softBorder }}
                  >
                    <h3 style={{ color: meta.accent }}>{meta.label}</h3>
                    <p style={{ whiteSpace: 'pre-wrap' }}>{content}</p>
                  </div>
                )
              })}
              <div className="card card-soft">
                <h3>Message your reviewer</h3>
                <p>Ask a quick follow-up without leaving this page.</p>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => openChatForSubmission(selectedSubmission.id)}
                >
                  Message Your Reviewer
                </button>
              </div>
            </div>
          </section>
        )}

        {screen === 'reviewer-login' && (
          <section className="flow-card">
            <p className="eyebrow">Reviewer access</p>
            <h2>
              {reviewerAuthState === 'pending'
                ? 'Checking reviewer access…'
                : 'Sign in to review student submissions.'}
            </h2>
            {reviewerAuthState === 'pending' ? (
              <p className="flow-copy">Please wait while DraftSpace verifies your Google account.</p>
            ) : (
              <>
                <button type="button" className="button primary large" onClick={handleReviewerGoogleSignIn}>
                  Continue with Google as reviewer
                </button>
                <p className="tiny-note">Use your approved reviewer Google account to enter the workspace.</p>
              </>
            )}
            {reviewNotice && <p className="tiny-note">{reviewNotice}</p>}
          </section>
        )}

        {screen === 'reviewer-dashboard' && reviewerLoggedIn && reviewerAuthState === 'authorized' && (
          <section className="reviewer-shell">
            <div className="dashboard-header">
              <div>
                <p className="eyebrow">Reviewer workspace</p>
                <h2>New submissions ready for you.</h2>
                <p className="flow-copy">
                  Help the writer think more deeply rather than rewrite their work for them.
                </p>
              </div>
              <div className="reviewer-actions">
                <button type="button" className="button secondary" onClick={handleReviewerSignOut}>
                  Sign out
                </button>
                <button type="button" className="button primary" onClick={() => setScreen('reviewer-dashboard')}>
                  Open messages
                </button>
              </div>
            </div>

            <div className="reviewer-grid">
              <aside className="reviewer-list card reviewer-sidebar">
                <div className="review-tabs">
                  <button type="button" className={`tab ${reviewerTab === 'awaiting' ? 'active' : ''}`} onClick={() => setReviewerTab('awaiting')}>
                    Awaiting Reviews
                  </button>
                  <button type="button" className={`tab ${reviewerTab === 'completed' ? 'active' : ''}`} onClick={() => setReviewerTab('completed')}>
                    Completed Reviews
                  </button>
                </div>

                <div className={`submission-list awaiting ${reviewerTab === 'awaiting' ? 'visible' : 'hidden'}`}>
                  {submissions.filter((s) => s.reviewStatus === 'Awaiting review').length === 0 ? (
                    <p className="flow-copy">No student drafts awaiting review.</p>
                  ) : (
                    submissions
                      .filter((s) => s.reviewStatus === 'Awaiting review')
                      .map((item) => (
                        <article
                          key={item.id}
                          role="button"
                          tabIndex={0}
                          className={`review-sub-card ${reviewerSelectedSubmissionId === item.id ? 'selected' : ''}`}
                          onClick={() => setReviewerSelectedSubmissionId(item.id)}
                        >
                          <div className="sub-card-left">
                            <strong className="sub-title">{item.title}</strong>
                            <p className="tiny-note sub-meta">{item.submittedAt} · {item.writingType || ''}</p>
                          </div>
                          <div className="sub-card-right">
                            <span className="status-pill">{item.reviewStatus}</span>
                          </div>
                        </article>
                      ))
                  )}
                </div>

                <div className={`submission-list completed ${reviewerTab === 'completed' ? 'visible' : 'hidden'}`}>
                  {submissions.filter((s) => s.reviewStatus === 'Feedback ready').length === 0 ? (
                    <p className="flow-copy">No completed reviews yet.</p>
                  ) : (
                    submissions
                      .filter((s) => s.reviewStatus === 'Feedback ready')
                      .map((item) => (
                        <article
                          key={item.id}
                          role="button"
                          tabIndex={0}
                          className={`review-sub-card completed ${reviewerSelectedSubmissionId === item.id ? 'selected' : ''}`}
                          onClick={() => setReviewerSelectedSubmissionId(item.id)}
                        >
                          <div className="sub-card-left">
                            <strong className="sub-title">{item.title}</strong>
                            <p className="tiny-note sub-meta">{item.submittedAt} · {item.writingType || ''}</p>
                          </div>
                          <div className="sub-card-right">
                            <span className="status-pill ready">{item.reviewStatus}</span>
                          </div>
                        </article>
                      ))
                  )}
                </div>
              </aside>

              <div className="reviewer-workspace card">
                {reviewerSelectedSubmission ? (
                  <>
                    <div className="feedback-header">
                      <div>
                        <p className="eyebrow">Currently reviewing</p>
                        <h3>{reviewerSelectedSubmission.title}</h3>
                        <p className="tiny-note">Submitted {reviewerSelectedSubmission.submittedAt}</p>
                      </div>
                      <button
                        type="button"
                        className="button secondary"
                        onClick={() => openChatForSubmission(reviewerSelectedSubmission.id)}
                      >
                        Message student
                      </button>
                    </div>

                    <div className="reviewer-body">
                      <div className="essay-panel">
                        <h4>Student draft</h4>
                        <SubmissionDraftViewer
                          submission={reviewerSelectedSubmission}
                          isReviewer
                          selectionToolbar={selectionToolbar}
                          highlightEditor={highlightEditor}
                          highlightFlashSectionId={highlightFlashSectionId}
                          onSelectionReady={(tool) => setSelectionToolbar(tool)}
                          onSelectionClear={() => setSelectionToolbar(null)}
                          onHighlightClick={handleHighlightClick}
                          onHighlightAction={handleHighlightAction}
                          onHighlightRemove={handleHighlightRemove}
                        />
                      </div>
                      <div className="card card-soft">
                        <h4>Additional Concerns</h4>
                        <p>{(reviewerSelectedSubmission.context && String(reviewerSelectedSubmission.context).trim()) ? reviewerSelectedSubmission.context : 'None provided'}</p>
                      </div>
                          {reviewerSelectedSubmission.reviewStatus === 'Feedback ready' ? (
                            <div className="feedback-readonly">
                              <h4>Reviewer feedback (submitted)</h4>
                              {FEEDBACK_SECTION_ORDER.map((sectionId) => {
                                const meta = getFeedbackSectionMeta(sectionId)
                                const content = reviewerSelectedSubmission.feedback?.[sectionId] || reviewerFeedback[sectionId] || '—'
                                return (
                                  <div key={sectionId} id={`feedback-card-${sectionId}`} className={`read-block ${highlightFlashSectionId === sectionId ? 'flash' : ''}`} style={{ background: meta.color, borderColor: meta.softBorder }}>
                                    <h5 style={{ color: meta.accent }}>{meta.label}</h5>
                                    <p style={{ whiteSpace: 'pre-wrap' }}>{content}</p>
                                  </div>
                                )
                              })}
                            </div>
                          ) : (
                            <div className="feedback-form">
                              {FEEDBACK_SECTION_ORDER.map((sectionId) => {
                                const meta = getFeedbackSectionMeta(sectionId)
                                return (
                                  <label key={sectionId} id={`feedback-card-${sectionId}`} className={`field feedback-section-card ${highlightFlashSectionId === sectionId ? 'flash' : ''}`} style={{ background: meta.color, borderColor: meta.softBorder }}>
                                    <span style={{ color: meta.accent }}>{meta.label}</span>
                                    <textarea
                                      rows="3"
                                      value={reviewerFeedback[sectionId] || ''}
                                      onChange={(event) => setReviewerFeedback((current) => ({ ...current, [sectionId]: event.target.value }))}
                                      placeholder={meta.label === 'Overall impression' ? 'What stood out?' : `Add a note for ${meta.label.toLowerCase()}.`}
                                    />
                                  </label>
                                )
                              })}
                              <button type="button" className="button primary" onClick={sendReviewerFeedback}>
                                Send feedback
                              </button>
                              {feedbackSubmittedMessage && <p className="tiny-note">{feedbackSubmittedMessage}</p>}
                            </div>
                          )}
                    </div>
                  </>
                ) : (
                  <p className="flow-copy">Choose a submission to begin reviewing.</p>
                )}
              </div>
            </div>
          </section>
        )}

        {screen === 'reviewer-chat' && reviewerLoggedIn && reviewerAuthState === 'authorized' && (
          <section className="flow-card chat-card">
            <div className="feedback-header">
              <div>
                <p className="eyebrow">Live conversation</p>
                <h2>Message with a student in real time.</h2>
              </div>
              <button type="button" className="button secondary" onClick={() => setScreen('reviewer-dashboard')}>
                Back to workspace
              </button>
            </div>
            <div className="chat-window">
              {orderedChatMessages.map((message) => {
                const isOwnMessage = message.from === authContext
                const senderName = senderLabelFromMessage(message, isOwnMessage)
                return (
                  <div key={message.id} className={`chat-row ${isOwnMessage ? 'own' : 'other'}`}>
                    <div className={`chat-bubble ${isOwnMessage ? 'mine' : 'theirs'}`}>
                      <span className="chat-sender">{senderName}</span>
                      <span className="chat-text">{message.text}</span>
                      <span className="chat-time">{formatChatTimestamp(message.createdAt)}</span>
                    </div>
                  </div>
                )
              })}
            </div>
            <form className="chat-form" onSubmit={sendChatMessage}>
              {chatRateLimitUntil && (
                <div className="chat-limit-banner">
                  You've reached the messaging limit. Please wait {formatDurationForMessage(Math.max(0, chatRateLimitUntil - Date.now()))} before sending another message.
                </div>
              )}
              <input
                value={chatDraft}
                onChange={(event) => setChatDraft(event.target.value)}
                placeholder="Write a message to the student..."
                disabled={!!chatRateLimitUntil}
              />
              <button type="submit" className="button primary" disabled={chatLoading || !chatDraft.trim() || !!chatRateLimitUntil}>
                Send
              </button>
            </form>
          </section>
        )}

        
        </div>
      </main>

      {chatModalOpen && chatThreadSubmissionId && (
          <div className="chat-modal-backdrop" onClick={() => setChatModalOpen(false)}>
            <div className="chat-modal" onClick={(event) => event.stopPropagation()}>
              <div className="feedback-header chat-modal-header">
                <div>
                  <p className="eyebrow">Submission conversation</p>
                  <h2>{activeChatSubmission?.title || 'Message thread'}</h2>
                </div>
                <button type="button" className="button secondary" onClick={() => setChatModalOpen(false)}>
                  Close
                </button>
              </div>

              {chatError && <p className="tiny-note error-note">{chatError}</p>}

              <div className="chat-window">
                {chatLoading && chatMessages.length === 0 ? (
                  <p className="tiny-note">Loading messages...</p>
                ) : orderedChatMessages.length === 0 ? (
                  <p className="tiny-note">No messages yet. Start the conversation.</p>
                ) : (
                  orderedChatMessages.map((message) => {
                    const isOwnMessage = message.from === authContext
                    const senderName = senderLabelFromMessage(message, isOwnMessage)
                    return (
                      <div key={message.id} className={`chat-row ${isOwnMessage ? 'own' : 'other'}`}>
                        <div className={`chat-bubble ${isOwnMessage ? 'mine' : 'theirs'}`}>
                          <span className="chat-sender">{senderName}</span>
                          <span className="chat-text">{message.text}</span>
                          <span className="chat-time">{formatChatTimestamp(message.createdAt)}</span>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              <form className="chat-form" onSubmit={sendChatMessage}>
                {chatRateLimitUntil && (
                  <div className="chat-limit-banner">
                    You've reached the messaging limit. Please wait {formatDurationForMessage(Math.max(0, chatRateLimitUntil - Date.now()))} before sending another message.
                  </div>
                )}
                <input
                  value={chatDraft}
                  onChange={(event) => setChatDraft(event.target.value)}
                  placeholder={authContext === 'reviewer' ? 'Write a message to the student...' : 'Write a message to your reviewer...'}
                  disabled={!!chatRateLimitUntil}
                />
                <button type="submit" className="button primary" disabled={chatLoading || !chatDraft.trim() || !!chatRateLimitUntil}>
                  {chatLoading ? 'Sending...' : 'Send'}
                </button>
              </form>
            </div>
          </div>
        )}

      
      {shouldShowStudentReviewWidget && (
        <div className="student-review-widget">
          {studentReviewOpen && (
            <section className="student-review-panel" role="dialog" aria-modal="false" aria-labelledby="student-review-title">
              <div className="student-review-panel-header">
                <div>
                  <p className="student-review-eyebrow">A little feedback?</p>
                  <h2 id="student-review-title">Help us improve DraftSpace</h2>
                </div>
                <button
                  type="button"
                  className="student-review-close"
                  aria-label="Close feedback form"
                  onClick={() => setStudentReviewOpen(false)}
                >
                  ×
                </button>
              </div>

              {studentReviewSuccess ? (
                <div className="student-review-success" role="status" aria-live="polite">
                  <p>{studentReviewSuccess}</p>
                  <button type="button" className="student-review-submit" onClick={() => setStudentReviewOpen(false)}>
                    Close
                  </button>
                </div>
              ) : (
                <form className="student-review-form" onSubmit={handleStudentReviewSubmit}>
                  <p className="student-review-intro">
                    You&apos;ve received feedback from us! We&apos;d love to hear what you think about DraftSpace.
                  </p>

                  <fieldset className="student-review-rating-field">
                    <legend>How would you rate your experience?</legend>
                    <div className="student-review-stars" role="radiogroup" aria-label="DraftSpace rating">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          role="radio"
                          aria-checked={studentReviewRating === star}
                          aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
                          className={`student-review-star ${star <= studentReviewRating ? 'selected' : ''}`}
                          onClick={() => {
                            setStudentReviewRating(star)
                            setStudentReviewError('')
                          }}
                        >
                          ★
                        </button>
                      ))}
                    </div>
                  </fieldset>

                  <label className="student-review-field">
                    <span>Future Feature Suggestions <em>(optional)</em></span>
                    <textarea
                      value={studentReviewSuggestions}
                      onChange={(event) => setStudentReviewSuggestions(event.target.value)}
                      maxLength={3000}
                      rows={3}
                      placeholder="What would make DraftSpace more useful to you?"
                    />
                  </label>

                  <label className="student-review-field">
                    <span>Testimonial <em>(optional)</em></span>
                    <textarea
                      value={studentReviewTestimonial}
                      onChange={(event) => {
                        setStudentReviewTestimonial(event.target.value)
                        if (!event.target.value.trim()) setStudentReviewConsent(false)
                      }}
                      maxLength={5000}
                      rows={3}
                      placeholder="Share a few words about your experience..."
                    />
                  </label>

                  <label className="student-review-consent">
                    <input
                      type="checkbox"
                      checked={studentReviewConsent}
                      disabled={!studentReviewTestimonial.trim()}
                      onChange={(event) => setStudentReviewConsent(event.target.checked)}
                    />
                    <span>I give DraftSpace permission to publish my testimonial.</span>
                  </label>
                  <p className="student-review-privacy-note">
                    Sharing a testimonial is optional. It will only be considered for publication if you give permission, and publication is subject to review.
                  </p>

                  {studentReviewError && (
                    <p className="student-review-error" role="alert" aria-live="polite">{studentReviewError}</p>
                  )}

                  <button type="submit" className="student-review-submit" disabled={studentReviewSubmitting}>
                    {studentReviewSubmitting ? 'Submitting…' : 'Submit Feedback'}
                  </button>
                </form>
              )}
            </section>
          )}

          <button
            type="button"
            className={`student-review-launcher ${studentReviewAnimating ? 'is-animating' : ''} ${studentReviewGlowing ? 'is-glowing' : ''}`}
            aria-label="Share feedback about DraftSpace"
            aria-expanded={studentReviewOpen}
            onAnimationEnd={(event) => {
              if (event.target !== event.currentTarget || !studentReviewAnimating) return
              setStudentReviewAnimating(false)
              setStudentReviewGlowing(true)
            }}
            onClick={() => {
              setStudentReviewAnimating(false)
              setStudentReviewGlowing(false)
              setStudentReviewOpen((current) => !current)
              setStudentReviewError('')
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6.5A7.5 7.5 0 1 1 20 11.5Z" />
              <path d="M8 10h8M8 14h5" />
            </svg>
          </button>
        </div>
      )}

      <footer className="footer">
  <div>
    <strong>DraftSpace</strong>
    <p>Free feedback for students who want to be heard.</p>
  </div>
  <div>
    <strong>Contact</strong>
    <a href="mailto:draftspacesupport@gmail.com">draftspacesupport@gmail.com</a>
  </div>
  <div>
    <strong>Explore</strong>
    <a href="#why">Why it exists</a>
    <a href={privacyPolicyUrl} target="_blank" rel="noopener noreferrer">
      Privacy Policy
    </a>
    <a href={termsUrl} target="_blank" rel="noopener noreferrer">
      Terms of Service
    </a>
  </div>
  <p className="footer-note">Great writing grows through conversation.</p>
</footer>
    </div>
  )
}

export default App
