import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { useLocation, useSearch } from 'wouter'
import { useHistoryState } from 'wouter/use-browser-location'
import { BranchIcon } from './BranchIcon.js'
import { branchLines, branchState, type LineChip } from './lines.js'
import {
  api,
  ApiError,
  imageOf,
  type AgentSetup,
  type BlockInfo,
  type Citation,
  type Evidence,
  type Failure,
  type FoundPassage,
  type LayerInfo,
  type MaterialSummary,
  type Me,
  type ModelImage,
  type ModelInfo,
  type Offered,
  type Outline as OutlineRecord,
  type Plan,
  type Session,
  type Space,
  type Turn,
  type Understanding,
  type WorkflowInfo,
} from './api.js'
import { ComposerMenu, type PickerItem } from './ComposerMenu.js'
import { keptDemoPerson, keepDemoPerson, type DemoPerson } from './demo.js'
import { forkAndOpen } from './branching.js'
import { HomeOverview } from './HomeOverview.js'
import { mergeOutlines, outlineFromRecord } from './outlineFromRecord.js'
import { useLineSwipe, type LineMove } from './swipe.js'
import { Welcome } from './Welcome.js'
import { PlanShelf } from './PlanShelf.js'
import {
  hrefOf,
  olderPlace,
  opensSide,
  panelOf,
  sectionOf,
  useLegacyVisionPlace,
  usePlace,
  type Panel,
  type Place,
  type Section,
} from './routes.js'
import { Links, messageOf } from './turnLinks.js'
import { keep, kept } from './storage.js'
import { storedZip } from './zip.js'
import type { SourceRequest } from './SourceView.js'
import { materialsChanged, materialsRevision as materialsSeen } from './materialsChange.js'

/**
 * Each page's code loads when the page is first opened, so the first page a person sees does not wait for the
 * others. The shelf, the overview and the welcome stay in the first load.
 */
const PAGES = {
  agentSessions: () => import('./AgentSessions.js'),
  allMaterials: () => import('./AllMaterials.js'),
  commons: () => import('./Commons.js'),
  connect: () => import('./Connect.js'),
  conversations: () => import('./Conversations.js'),
  learning: () => import('./Learning.js'),
  login: () => import('./Login.js'),
  materials: () => import('./Materials.js'),
  model: () => import('./Model.js'),
  outcomes: () => import('./Outcomes.js'),
  pending: () => import('./Pending.js'),
  rail: () => import('./Rail.js'),
  /** The source column renders a Markdown material, so it brings the Markdown renderer too. */
  source: () => import('./SourceView.js'),
  /** A conversation's turns bring the Markdown renderer. */
  turns: () => import('./Turns.js'),
  understanding: () => import('./Understanding.js'),
  unfiled: () => import('./Unfiled.js'),
}

const AgentSessionsPage = lazy(() =>
  PAGES.agentSessions().then((m) => ({ default: m.AgentSessionsPage })),
)
const AllMaterialsPage = lazy(() =>
  PAGES.allMaterials().then((m) => ({ default: m.AllMaterialsPage })),
)
const Commons = lazy(() => PAGES.commons().then((m) => ({ default: m.Commons })))
const ConnectPage = lazy(() => PAGES.connect().then((m) => ({ default: m.ConnectPage })))
const ConversationsPage = lazy(() =>
  PAGES.conversations().then((m) => ({ default: m.ConversationsPage })),
)
const LoginPage = lazy(() => PAGES.login().then((m) => ({ default: m.LoginPage })))
const MaterialsPage = lazy(() => PAGES.materials().then((m) => ({ default: m.MaterialsPage })))
const ModelPage = lazy(() => PAGES.model().then((m) => ({ default: m.ModelPage })))
const Outcomes = lazy(() => PAGES.outcomes().then((m) => ({ default: m.Outcomes })))
const PendingList = lazy(() => PAGES.pending().then((m) => ({ default: m.PendingList })))
const PlanView = lazy(() => PAGES.learning().then((m) => ({ default: m.PlanView })))
const SourceView = lazy(() => PAGES.source().then((m) => ({ default: m.SourceView })))
const Rail = lazy(() => PAGES.rail().then((m) => ({ default: m.Rail })))
const UnderstandingPanel = lazy(() =>
  PAGES.understanding().then((m) => ({ default: m.UnderstandingPanel })),
)
const UnfiledPage = lazy(() => PAGES.unfiled().then((m) => ({ default: m.UnfiledPage })))
const AgentTurn = lazy(() => PAGES.turns().then((m) => ({ default: m.AgentTurn })))
const LearnerTurn = lazy(() => PAGES.turns().then((m) => ({ default: m.LearnerTurn })))
const MarkdownPreview = lazy(() => PAGES.turns().then((m) => ({ default: m.MarkdownPreview })))
const Passages = lazy(() => PAGES.turns().then((m) => ({ default: m.Passages })))

/**
 * Once the first page is up and the browser is idle, the other pages load quietly: a later page then opens at once,
 * still opens when the service is away for a moment (the worker keeps what was fetched), and an open page keeps
 * working after the service is updated to a build with other file names. Formulas are not among them: KaTeX
 * waits for text that needs it.
 */
function loadOtherPages(): void {
  const all = (): void => {
    for (const load of Object.values(PAGES)) void load().catch(() => undefined)
  }
  if ('requestIdleCallback' in window) window.requestIdleCallback(all, { timeout: 5000 })
  else setTimeout(all, 1000)
}

/** While a page's code arrives: the same quiet line as while its data does. */
const OPENING = (
  <p className="working" role="status">
    正在打开…
  </p>
)

type Pane = 'shelf' | 'talk' | 'side' | 'rail'

const LAST_SPACE = 'workbench.space'

const RAIL = 'workbench.rail'

/** Whether a pane was left open. It opens by default: the understanding layer is the point of the page. */
function wasOpen(key: string): boolean {
  return kept(key) !== 'closed'
}

const SHELF_DEFAULT = 260
const RIGHT_DEFAULT = 380
const SHELF = 'workbench.shelf'
const SHELF_WIDTH = 'workbench.shelf-width'
const RIGHT_WIDTH = 'workbench.right-width'

/** A pane width the person dragged to, or the default; kept per browser, like the rail. */
function keptWidth(key: string, fallback: number): number {
  const value = Number(kept(key))
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** Pages that are the understanding layer already, or that belong to no space, have no rail beside them. */
const WITHOUT_RAIL: ReadonlySet<Place['kind']> = new Set([
  'home',
  'review',
  'understanding',
  'connect',
  'model',
  'conversations',
  'all-materials',
  'unfiled',
  'agent-sessions',
  'commons',
])

const NO_UNDERSTANDING: Understanding = { nodes: [], pending: [], challenges: [], dimensions: [] }
const NO_TURNS: readonly Turn[] = []
/** A jump to a turn waits for the conversation it lies in to load, up to this many tries, 100 ms apart. */
const FOCUS_TRIES = 30

/** The passage a citation points at, kept in its history entry so a refresh or going back marks it again. */
interface Cited {
  readonly materialId: string
  readonly citation: Citation
  readonly evidence?: Evidence
}

export function App() {
  const place = usePlace()
  const [, navigate] = useLocation()
  const [me, setMe] = useState<Me>()
  const [demo, setDemo] = useState<DemoPerson | undefined>(() => keptDemoPerson())
  const [signingIn, setSigningIn] = useState(false)
  const [problem, setProblem] = useState<string>()

  const enter = useCallback(() => {
    setProblem(undefined)
    api
      .me()
      .then((found) => {
        setMe(found)
        setSigningIn(false)
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'signed_out') setSigningIn(true)
        else setProblem(messageOf(error))
      })
  }, [])

  useEffect(enter, [enter])
  useEffect(loadOtherPages, [])

  const startSignIn = useCallback(() => {
    if (me?.mode === 'local') navigate('/login')
    else setSigningIn(true)
  }, [me?.mode, navigate])

  const chooseDemo = useCallback(
    (person: DemoPerson) => {
      keepDemoPerson(person)
      setDemo(person)
      navigate('/')
    },
    [navigate],
  )

  const leaveDemo = useCallback(() => {
    keepDemoPerson(undefined)
    setDemo(undefined)
    navigate('/login')
  }, [navigate])

  // An installed window can open while the service is away; coming back to it tries again.
  const away = problem !== undefined
  useEffect(() => {
    if (!away) return undefined
    window.addEventListener('focus', enter)
    window.addEventListener('online', enter)
    return () => {
      window.removeEventListener('focus', enter)
      window.removeEventListener('online', enter)
    }
  }, [away, enter])

  if (signingIn) {
    return (
      <Suspense fallback={OPENING}>
        <LoginPage
          mode="shared"
          onSignedIn={enter}
          {...(me === undefined ? {} : { onCancel: () => setSigningIn(false) })}
        />
      </Suspense>
    )
  }
  if (problem !== undefined) {
    return (
      <p className="banner banner-error" role="alert">
        {problem}{' '}
        <button type="button" className="link" onClick={enter}>
          重试
        </button>
      </p>
    )
  }
  if (me === undefined) return null
  if (place.kind === 'login') {
    return (
      <Suspense fallback={OPENING}>
        <LoginPage
          mode={me.mode}
          current={demo}
          onDemo={chooseDemo}
          onSignedIn={enter}
          onCancel={() => navigate('/')}
          onSignOut={leaveDemo}
        />
      </Suspense>
    )
  }
  // A demonstration name is shown instead of the local actor's; the graph and everything written stay theirs.
  const shown =
    demo !== undefined && me.mode === 'local'
      ? { ...me, names: { ...me.names, [me.actorId]: demo.name } }
      : me
  return (
    // Everything held on the page is one person's, so changing person starts it over.
    <Desk key={shown.actorId} me={shown} onNames={setMe} onSignIn={startSignIn} />
  )
}

function Desk({
  me,
  onNames,
  onSignIn,
}: {
  me: Me
  onNames: (me: Me) => void
  onSignIn: () => void
}) {
  const place = usePlace()
  const [, navigate] = useLocation()
  // Read for the re-render when only the query changes; the router's copy has already decoded the values.
  useSearch()
  const panel = panelOf(window.location.search)
  const cited = useHistoryState<Cited | null>()
  /** The latest address, for work that finishes after the person may have moved on. */
  const here = useRef({ place, panel, cited })
  here.current = { place, panel, cited }

  const go = useCallback(
    (
      to: Place,
      next: Panel = {},
      options: { readonly replace?: boolean; readonly cited?: Cited } = {},
    ): void => {
      const href = hrefOf(to, next)
      const from = here.current
      navigate(href, {
        // The same address twice would make the back button seem to do nothing.
        replace: options.replace === true || href === hrefOf(from.place, from.panel),
        state:
          options.cited ?? (next.material === from.panel.material ? (from.cited ?? null) : null),
      })
    },
    [navigate],
  )

  /** Changes what the side column shows and leaves the place open as it is. */
  const showPanel = useCallback(
    (next: Panel, options: { readonly cited?: Cited } = {}): void => {
      go(here.current.place, next, options)
    },
    [go],
  )

  // Older query links and removed Vision addresses land on their classic workbench pages instead.
  const legacyVision = useLegacyVisionPlace()
  const redirected = legacyVision ?? olderPlace(place, window.location.search)
  const redirectedHref = redirected === undefined ? undefined : hrefOf(redirected, panel)
  useEffect(() => {
    if (redirectedHref !== undefined) navigate(redirectedHref, { replace: true })
  }, [redirectedHref, navigate])

  /** The space on show. Public results have no space of their own, so the last one stays beside them. */
  const [heldSpace, setHeldSpace] = useState<string | undefined>(kept(LAST_SPACE) ?? undefined)
  const namedSpace = 'space' in place ? place.space : undefined
  const spaceId = typeof namedSpace === 'string' ? namedSpace : heldSpace
  const threadId = place.kind === 'thread' ? place.thread : undefined
  const planId = place.kind === 'plan' ? place.plan : undefined
  const commons = place.kind === 'commons'
  const publication = place.kind === 'commons' ? place.publication : undefined
  const section = sectionOf(place)
  const selectedNode = place.kind === 'understanding' ? place.node : undefined
  const focusedTurn = panel.turn

  const [model, setModel] = useState<ModelInfo>()
  const [spaces, setSpaces] = useState<readonly Space[]>([])
  const [listed, setListed] = useState(false)
  /** How many candidates wait without a space, so the way to them shows before anyone looks. */
  const [unfiled, setUnfiled] = useState(0)
  /** The space whose materials, conversations and plans are in hand. */
  const [loadedFor, setLoadedFor] = useState<string>()
  const [materials, setMaterials] = useState<readonly MaterialSummary[]>([])
  const [sessions, setSessions] = useState<readonly Session[]>([])
  const [turns, setTurns] = useState<readonly Turn[]>([])
  const [rewound, setRewound] = useState<string>()
  const [editRequest, setEditRequest] = useState<{ id: string; text: string }>()
  /** The conversation `turns` were read for: until it is the one on show, its turns are still on their way. */
  const [turnsOf, setTurnsOf] = useState<string>()
  /** A conversation whose turns are already in hand because asking just started it. */
  const threadInHand = useRef<string | undefined>(undefined)
  /** The rolling summary waits for a pause in the conversation; one pass reads the whole thread. */
  const summaryTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(summaryTimer.current), [])
  const [understanding, setUnderstanding] = useState<Understanding>(NO_UNDERSTANDING)
  const [outline, setOutline] = useState<OutlineRecord>({ topics: [] })
  const [exportingNotes, setExportingNotes] = useState(false)
  const [ankiShakyOnly, setAnkiShakyOnly] = useState(false)
  const [pane, setPane] = useState<Pane>(() =>
    opensSide(panel) ? 'side' : place.kind === 'home' ? 'shelf' : 'talk',
  )
  const [notice, setNotice] = useState<string>()
  const [asking, setAsking] = useState(false)
  const [streamId, setStreamId] = useState<string>()
  const [pendingAnswer, setPendingAnswer] = useState<
    | {
        readonly space: string
        readonly thread: string | undefined
        readonly text: string
        readonly tool?: string
      }
    | undefined
  >()
  const [askSeed, setAskSeed] = useState<{ readonly text: string; readonly nonce: number }>()
  const [failed, setFailed] = useState<Failed>()
  const [library, setLibrary] = useState<{
    workflows: readonly WorkflowInfo[]
    blocks: readonly BlockInfo[]
    layers: readonly LayerInfo[]
  }>({ workflows: [], blocks: [], layers: [] })
  const [agent, setAgent] = useState<AgentSetup>({ servers: [], skills: [], tools: [] })
  const [plans, setPlans] = useState<readonly Plan[]>([])
  const [planNotice, setPlanNotice] = useState<string>()
  const [learned, setLearned] = useState(0)
  const [railOpen, setRailOpen] = useState(() => wasOpen(RAIL))
  const [railFull, setRailFull] = useState(false)
  const [lineMove, setLineMove] = useState<LineMove | undefined>(undefined)
  const lineMoveTimer = useRef<number | undefined>(undefined)
  const [shelfOpen, setShelfOpen] = useState(() => wasOpen(SHELF))
  const [shelfWidth, setShelfWidth] = useState(() => keptWidth(SHELF_WIDTH, SHELF_DEFAULT))
  const [rightWidth, setRightWidth] = useState(() => keptWidth(RIGHT_WIDTH, RIGHT_DEFAULT))
  const toggleShelf = useCallback((): void => {
    setShelfOpen((open) => {
      keep(SHELF, open ? 'closed' : 'open')
      return !open
    })
  }, [])

  const space = spaces.find((candidate) => candidate.id === spaceId)
  const spaceKnown = space !== undefined
  const planInView = plans.find((plan) => plan.id === planId)
  const threadInView = planId === undefined ? threadId : planInView?.thread
  const shownOutline = useMemo(() => {
    const local = outlineFromRecord(
      turnsOf === threadInView ? turns : [],
      sessions,
      understanding,
      threadInView,
    )
    return mergeOutlines(local, outline)
  }, [turnsOf, turns, sessions, understanding, threadInView, outline])
  const planLoaded = loadedFor === spaceId
  /** An address can name a space that is gone, or one this person cannot see. */
  const lostSpace = listed && typeof namedSpace === 'string' && !spaceKnown
  /** Nothing here yet: the first visit, on the home address. */
  const welcoming = listed && spaces.length === 0 && place.kind === 'home'

  const source = useMemo<SourceRequest | undefined>(() => {
    const { material } = panel
    if (material === undefined) return undefined
    const passage = cited?.materialId === material ? cited : undefined
    return {
      materialId: material,
      title:
        passage?.citation.title ??
        materials.find((candidate) => candidate.id === material)?.title ??
        '',
      ...(passage === undefined ? {} : { citation: passage.citation }),
      ...(passage?.evidence === undefined ? {} : { evidence: passage.evidence }),
    }
  }, [panel.material, cited, materials])

  // Going back or forward lands a phone on the column that changed.
  useEffect(() => {
    const opened = window.location.search
    const moved = (): void => {
      const now = window.location.search
      setPane(now !== opened && opensSide(panelOf(now)) ? 'side' : 'talk')
    }
    window.addEventListener('popstate', moved)
    return () => window.removeEventListener('popstate', moved)
  }, [panel.material, panel.turn])

  useEffect(() => {
    if (focusedTurn === undefined) return undefined
    let tries = 0
    const looking = setInterval(() => {
      tries += 1
      const found = document.getElementById(`turn-${focusedTurn}`)
      if (found !== null) found.scrollIntoView?.({ block: 'center' })
      if (found !== null || tries >= FOCUS_TRIES) clearInterval(looking)
    }, 100)
    return () => clearInterval(looking)
  }, [focusedTurn])

  const guard = useCallback(
    (work: () => Promise<unknown>): void => {
      setNotice(undefined)
      work().catch((error: unknown) => {
        // On a shared service a session ends with the run: the person signs in again.
        if (me.mode === 'shared' && error instanceof ApiError && error.code === 'signed_out') {
          onSignIn()
          return
        }
        setNotice(messageOf(error))
      })
    },
    [me.mode, onSignIn],
  )

  function exportNotes(space: string): void {
    setExportingNotes(true)
    guard(async () => {
      try {
        const authors = new Map<string, string>()
        for (const { adoptedFrom } of understanding.nodes) {
          if (adoptedFrom === undefined) continue
          const name = me.names[adoptedFrom.author]
          if (name !== undefined) authors.set(adoptedFrom.author, name)
        }
        const { fileName, files } = await api.exportNotes(space, authors)
        const url = URL.createObjectURL(storedZip(files))
        const link = document.createElement('a')
        link.href = url
        link.download = fileName
        link.click()
        // Give the browser time to start reading the object after the click.
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      } finally {
        setExportingNotes(false)
      }
    })
  }

  function exportAnki(space: string): void {
    setExportingNotes(true)
    guard(async () => {
      try {
        const { fileName, text } = await api.exportAnki(space, ankiShakyOnly)
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
        const link = document.createElement('a')
        link.href = url
        link.download = fileName
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      } finally {
        setExportingNotes(false)
      }
    })
  }

  useEffect(() => {
    guard(async () => {
      setModel(await api.model())
      setLibrary(await api.workflows())
      setAgent(await api.agent())
      setSpaces((await api.spaces()).spaces)
      setUnfiled((await api.unfiled()).pending.length)
      setListed(true)
    })
  }, [guard])

  // An address without a space falls back on the last one still open, or the first.
  const addressedSpace = namedSpace
  const needsSpace =
    place.kind === 'home' ||
    place.kind === 'commons' ||
    place.kind === 'connect' ||
    place.kind === 'model' ||
    place.kind === 'conversations' ||
    place.kind === 'all-materials' ||
    place.kind === 'unfiled' ||
    place.kind === 'agent-sessions'
  useEffect(() => {
    if (addressedSpace !== undefined) {
      setHeldSpace(addressedSpace)
      return
    }
    if (!listed || !needsSpace) return
    const open = spaces.filter((candidate) => !candidate.archived)
    const last = kept(LAST_SPACE)
    const fallback = (open.find((candidate) => candidate.id === last) ?? open[0])?.id
    setHeldSpace(fallback)
    if (place.kind === 'home' && spaces.length > 0 && !opensSide(here.current.panel)) {
      setPane('talk')
    }
  }, [addressedSpace, listed, needsSpace, place.kind, spaces])

  // Public results may be switched off on this service, whatever an old link says.
  useEffect(() => {
    if (place.kind === 'commons' && !me.sharing) go({ kind: 'home' }, {}, { replace: true })
  }, [place.kind, me.sharing, go])

  const readable = spaceId !== undefined && spaceKnown
  useEffect(() => {
    setLoadedFor(undefined)
    if (!readable) {
      setMaterials([])
      setSessions([])
      setUnderstanding(NO_UNDERSTANDING)
      setPlans([])
      return undefined
    }
    keep(LAST_SPACE, spaceId)
    let current = true
    guard(async () => {
      const [found, threads, held, planned] = await Promise.all([
        api.materials(spaceId),
        api.sessions(spaceId),
        api.understanding(spaceId),
        api.plans(spaceId),
      ])
      if (!current) return
      setMaterials(found.materials)
      setSessions(threads.sessions)
      setUnderstanding(held)
      setPlans(planned.plans)
      setPlanNotice(undefined)
      setLoadedFor(spaceId)
    })
    return () => {
      current = false
    }
  }, [spaceId, readable, guard])

  /** Where the person left off in this space, in a plan or a conversation. */
  const resume = useMemo<{ readonly label: string; readonly to: Place } | undefined>(() => {
    if (spaceId === undefined) return undefined
    const ownThreads = new Set(plans.map((plan) => plan.thread))
    const latest = [...sessions]
      .filter((session) => !ownThreads.has(session.id))
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    const unfinished = [...plans]
      .filter((plan) => plan.status !== 'done')
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (unfinished !== undefined && unfinished.updatedAt >= (latest?.createdAt ?? 0)) {
      return {
        label: unfinished.topic,
        to: { kind: 'plan', space: spaceId, plan: unfinished.id },
      }
    }
    return latest === undefined
      ? undefined
      : { label: latest.title, to: { kind: 'thread', space: spaceId, thread: latest.id } }
  }, [spaceId, plans, sessions])

  // A space with nothing in it has nothing to look back on, so it opens ready for the first question.
  const emptySpace =
    place.kind === 'space' &&
    loadedFor === place.space &&
    sessions.length === 0 &&
    plans.length === 0 &&
    understanding.pending.length === 0 &&
    understanding.nodes.length === 0
  const emptyId = emptySpace ? place.space : undefined
  useEffect(() => {
    if (emptyId !== undefined) {
      go({ kind: 'new', space: emptyId }, here.current.panel, { replace: true })
    }
  }, [emptyId, go])

  useEffect(() => {
    if (threadId !== undefined && threadInHand.current === threadId) {
      threadInHand.current = undefined
      return undefined
    }
    setFailed(undefined)
    if (threadId === undefined) {
      setTurns([])
      setTurnsOf(undefined)
      return undefined
    }
    let current = true
    guard(async () => {
      const found = await api.session(threadId)
      if (current) {
        setTurns(found.turns)
        setRewound(found.rewound)
        setTurnsOf(threadId)
      }
    })
    return () => {
      current = false
    }
  }, [threadId, guard])

  // The outline is a summary of the whole conversation, refreshed when its turns change.
  useEffect(() => {
    if (spaceId === undefined || threadId === undefined || turnsOf !== threadId) {
      setOutline({ topics: [] })
      return undefined
    }
    let current = true
    void api
      .organize(spaceId, threadId)
      .catch(() => undefined)
      .then(async () => {
        // The outline endpoint reads the stored summary; the organizer may have just failed on a background call.
        const shown = await api.outline(spaceId, threadId)
        const listed = await api.sessions(spaceId)
        if (current) {
          setOutline(shown)
          setSessions(listed.sessions)
        }
      })
      .catch(() => {
        if (current) setOutline({ topics: [] })
      })
    return () => {
      current = false
    }
  }, [spaceId, threadId, turnsOf, turns.length])

  // A host agent writes while this page sits in the background, so coming back to it reads again.
  useEffect(() => {
    const reread = (): void => {
      void (async () => {
        setSpaces((await api.spaces()).spaces)
        if (spaceId === undefined) return
        const [planned, held] = await Promise.all([api.plans(spaceId), api.understanding(spaceId)])
        setPlans(planned.plans)
        setUnderstanding(held)
        setLearned((count) => count + 1)
      })().catch(() => undefined)
    }
    window.addEventListener('focus', reread)
    return () => window.removeEventListener('focus', reread)
  }, [spaceId])

  // Changes to materials made on this page, so the 原文 column reads its link list again. The count itself is kept for
  // the whole page load (materialsChange.ts), so this component mounting again does not start it over.
  const [materialsRevision, setMaterialsRevision] = useState(materialsSeen)
  const refreshMaterials = async (): Promise<void> => {
    setMaterialsRevision(materialsChanged())
    if (spaceId !== undefined) setMaterials((await api.materials(spaceId)).materials)
  }

  const refreshUnderstanding = async (): Promise<void> => {
    if (spaceId !== undefined) setUnderstanding(await api.understanding(spaceId))
  }

  // How many reads of relations are still out. The candidates are shown first; the links join them when ready.
  const relateLater = (made: {
    readonly suggestions: readonly { readonly id: string }[]
  }): void => {
    if (spaceId === undefined || made.suggestions.length === 0) return
    const ids = made.suggestions.map(({ id }) => id)
    void api
      .relations(spaceId, ids)
      .then(async ({ related }) => {
        if (related > 0) await refreshUnderstanding()
      })
      // Only the links are lost: the candidates are already waiting.
      .catch(() => undefined)
  }

  const madeFromThread = async (made: Offered): Promise<void> => {
    await refreshUnderstanding()
    relateLater(made)
  }

  const askAbout = useCallback((label: string): void => {
    setAskSeed({ text: `关于「${label}」：`, nonce: Date.now() })
    setPane('talk')
  }, [])

  const clearSeed = useCallback((): void => setAskSeed(undefined), [])

  const ask = (
    question: string,
    retry: boolean,
    images?: readonly ModelImage[],
    editTurn?: string,
  ): void => {
    if (spaceId === undefined) return
    setAsking(true)
    setStreamId(undefined)
    setPendingAnswer({ space: spaceId, thread: threadId, text: '' })
    setFailed(undefined)
    if (panel.turn !== undefined) {
      const { turn: _dropped, ...rest } = panel
      go(place, rest, { replace: true })
    }
    if (!retry) {
      setTurns((held) => [...held, { id: 'asking', speaker: 'learner', text: question }])
    }
    guard(async () => {
      try {
        const asked = await api
          .ask(
            spaceId,
            question,
            threadId,
            retry,
            (text) =>
              setPendingAnswer((held) => ({
                space: spaceId,
                thread: threadId,
                text,
                ...(held?.tool === undefined ? {} : { tool: held.tool }),
              })),
            (tool) =>
              setPendingAnswer((held) => ({
                space: spaceId,
                thread: threadId,
                text: held?.text ?? '',
                tool,
              })),
            images,
            setStreamId,
            editTurn,
          )
          .catch((error: unknown) => {
            // A dropped stream reads like any failed answer: the question stays, and it can be asked again.
            if (!(error instanceof ApiError) || error.code !== 'dropped') throw error
            setFailed({
              question,
              failure: { code: error.code, message: error.message, retryable: true },
            })
            return undefined
          })
        if (asked === undefined) return
        const shown = await api.session(asked.thread)
        setTurns(shown.turns)
        setRewound(shown.rewound)
        setTurnsOf(asked.thread)
        setPendingAnswer(undefined)
        setSessions((await api.sessions(spaceId)).sessions)
        if (asked.thread !== threadId) {
          threadInHand.current = asked.thread
          // A new conversation takes the empty one's place, so going back skips it.
          go({ kind: 'thread', space: spaceId, thread: asked.thread }, here.current.panel, {
            replace: true,
          })
        }
        // A dropped stream whose answer the server finished and kept anyway: nothing failed.
        const answered =
          asked.failure?.code === 'dropped' && shown.turns.at(-1)?.speaker === 'agent'
        if (asked.failure !== undefined && !answered) {
          setFailed({
            question,
            failure: asked.failure,
            ...(asked.passages === undefined ? {} : { passages: asked.passages }),
          })
        }
        // A branch can settle into a conclusion useful to the line it left.
        const parent = sessions.find((session) => session.id === asked.thread)?.parent?.thread
        if (asked.failure === undefined && parent !== undefined) {
          void api
            .organize(spaceId, parent)
            .then(async () => setSessions((await api.sessions(spaceId)).sessions))
            .catch(() => undefined)
        }
        // A rolling summary, not one note per turn: the pause lets the whole thread be read at once.
        if (asked.failure === undefined) {
          clearTimeout(summaryTimer.current)
          summaryTimer.current = setTimeout(() => {
            // The candidates wait on the review page: only the learner confirms an understanding.
            void api
              .candidatesFromThread(spaceId, asked.thread)
              .then(madeFromThread)
              .catch(() => undefined)
          }, 4000)
        }
      } finally {
        setAsking(false)
        setStreamId(undefined)
        setPendingAnswer(undefined)
      }
    })
  }

  // Stops the answer being written. The server cancels the model call and the stream ends with a "stopped" failure.
  const stop = (): void => {
    if (streamId === undefined) return
    guard(() => api.stop(streamId))
  }

  const steer = (text: string): void => {
    if (streamId === undefined || spaceId === undefined) return
    setTurns((held) => [...held, { id: 'steering', speaker: 'learner', text }])
    guard(async () => {
      await api.steer(streamId, text)
    })
  }

  const followUp = (text: string): void => {
    if (streamId === undefined || spaceId === undefined) return
    setTurns((held) => [...held, { id: 'following-up', speaker: 'learner', text }])
    guard(async () => {
      await api.followUp(streamId, text)
    })
  }

  const cite = (citation: Citation, evidence?: Evidence): void => {
    showPanel(
      { ...panel, material: citation.materialId },
      {
        cited: {
          materialId: citation.materialId,
          citation,
          ...(evidence === undefined ? {} : { evidence }),
        },
      },
    )
    setPane('side')
  }

  const makeCandidates = async (
    thread: string | undefined,
    reply: string,
  ): Promise<string | undefined> => {
    if (spaceId === undefined || thread === undefined) return undefined
    // What it made waits on the review page; the person stays in the conversation.
    const made = await api.candidates(spaceId, thread, reply)
    await refreshUnderstanding()
    relateLater(made)
    return made.message
  }

  /** The rail's "整理": one pass over the whole conversation, still ending in the person's decision. */
  const tidyThread = async (): Promise<void> => {
    if (spaceId === undefined || threadId === undefined) return
    await madeFromThread(await api.candidatesFromThread(spaceId, threadId))
  }

  const offerTurn = async (thread: string, turn: string): Promise<string | undefined> => {
    if (spaceId === undefined) return undefined
    const made = await api.candidatesFromTurn(spaceId, thread, turn)
    await refreshUnderstanding()
    relateLater(made)
    return made.message
  }

  /** A new line of the conversation on show, opened at once. The original stays where it was. */
  const forkAt = async (turn: string): Promise<void> => {
    if (spaceId === undefined || threadId === undefined) return
    const shown = turnsOf === threadId ? turns : []
    const at = shown.findIndex((candidate) => candidate.id === turn)
    const source = shown[at]
    const answer = source?.speaker === 'learner' ? shown[at + 1] : undefined
    // A branch from a question keeps the answer that belongs to it; the answer continues on the new line.
    const point = answer?.speaker === 'agent' ? answer.id : turn
    await forkAndOpen(
      spaceId,
      threadId,
      point,
      (id) => moveTo({ kind: 'thread', space: spaceId, thread: id }),
      setSessions,
    )
  }

  /** In-place rewind: the chosen turn stays, everything after it stops being shown or read. */
  const rewindAt = async (turn: string): Promise<void> => {
    if (spaceId === undefined || threadId === undefined || asking) return
    await api.rewind(spaceId, threadId, turn)
    const shown = await api.session(threadId)
    setTurns(shown.turns)
    setRewound(shown.rewound)
    setSessions((await api.sessions(spaceId)).sessions)
  }

  const restoreTurns = async (): Promise<void> => {
    if (spaceId === undefined || threadId === undefined) return
    await api.clearRewind(spaceId, threadId)
    const shown = await api.session(threadId)
    setTurns(shown.turns)
    setRewound(undefined)
  }
  const canFork =
    spaceId !== undefined &&
    threadId !== undefined &&
    planId === undefined &&
    space?.archived === false &&
    !asking

  const openNode = (node: string): void => {
    if (spaceId !== undefined) moveTo({ kind: 'understanding', space: spaceId, node })
  }

  const openElsewhere = (space: string, node: string): void => {
    moveTo({ kind: 'understanding', space, node })
  }

  const openPublication = (id: string): void => {
    go({ kind: 'commons', publication: id }, panel)
    setPane('talk')
  }

  /** Moves to another place in a space, leaving the side column as it is. */
  const moveTo = (to: Place): void => {
    const { turn: _dropped, ...rest } = panel
    go(to, rest)
    setPane('talk')
  }

  /** Opens another conversation line; a branch gesture carries its direction into the page motion. */
  const openThread = (thread: string, move?: LineMove): void => {
    if (spaceId === undefined) return
    if (move !== undefined) {
      if (lineMoveTimer.current !== undefined) window.clearTimeout(lineMoveTimer.current)
      setLineMove(move)
      lineMoveTimer.current = window.setTimeout(() => setLineMove(undefined), 360)
    }
    moveTo({ kind: 'thread', space: spaceId, thread })
  }

  const refreshNames = useCallback(async () => {
    onNames(await api.me())
  }, [onNames])

  const nameOf = (actor: string): string =>
    actor === me.actorId ? '你' : (me.names[actor] ?? '另一位用户')

  /** From an understanding back to the words it came from, in a conversation or a plan. */
  const jumpTo = (thread: string, turn: string | undefined): void => {
    if (spaceId === undefined) return
    const plan = plans.find((candidate) => candidate.thread === thread)
    const { turn: _dropped, ...rest } = panel
    const next =
      plan !== undefined && plan.origin !== 'host'
        ? { kind: 'plan' as const, space: spaceId, plan: plan.id }
        : { kind: 'thread' as const, space: spaceId, thread }
    go(next, turn === undefined ? rest : { ...rest, turn })
    setPane('talk')
  }

  const decided = async (): Promise<void> => {
    await refreshUnderstanding()
    setLearned((held) => held + 1)
  }

  /** Enters a space on its overview. A source from another space would not belong beside it. */
  const enterSpace = (id: string): void => {
    go({ kind: 'space', space: id }, {})
  }

  const showSection = (to: Section): void => {
    if (spaceId === undefined) return
    if (to === 'overview') moveTo({ kind: 'space', space: spaceId })
    if (to === 'materials') moveTo({ kind: 'materials', space: spaceId })
    if (to === 'review') moveTo({ kind: 'review', space: spaceId })
    if (to === 'understanding') moveTo({ kind: 'understanding', space: spaceId })
    if (to === 'learning') moveTo(resume?.to ?? { kind: 'new', space: spaceId })
  }

  const heldNodes = understanding.nodes.filter(
    (node) => node.revisedTo === undefined && !node.withdrawn,
  )
  const heldCount = heldNodes.length

  const railAllowed = spaceKnown && !welcoming && !WITHOUT_RAIL.has(place.kind)
  const right = opensSide(panel) ? 'source' : railAllowed && railOpen ? 'rail' : 'none'
  const toggleRail = (): void => {
    const next = !(right === 'rail')
    setRailOpen(next)
    keep(RAIL, next ? 'open' : 'closed')
    if (next && opensSide(panel)) {
      const { material: _closed, ...rest } = panel
      showPanel(rest)
    }
    setPane(next ? 'rail' : 'talk')
  }
  // The keys of a desktop client: Ctrl+B for the sidebar, Ctrl+I for the understanding layer beside the page,
  // Escape to leave the layer's full-screen view.
  const keys = useRef({ toggleShelf, toggleRail, railAllowed, railFull })
  keys.current = { toggleShelf, toggleRail, railAllowed, railFull }
  useEffect(() => {
    const pressed = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && keys.current.railFull) {
        event.preventDefault()
        setRailFull(false)
        return
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()
      if (key === 'b') {
        event.preventDefault()
        keys.current.toggleShelf()
      } else if (key === 'i' && keys.current.railAllowed) {
        event.preventDefault()
        keys.current.toggleRail()
      }
    }
    window.addEventListener('keydown', pressed)
    return () => window.removeEventListener('keydown', pressed)
  }, [])

  useEffect(() => {
    if (!railAllowed) setRailFull(false)
  }, [railAllowed])

  useEffect(
    () => () => {
      if (lineMoveTimer.current !== undefined) window.clearTimeout(lineMoveTimer.current)
    },
    [],
  )
  const crumbs = crumbsOf(place, {
    space: space?.name,
    thread: sessions.find((session) => session.id === threadId)?.title,
    plan: planInView?.topic,
  })

  const links = {
    nodes: understanding.nodes,
    focused: focusedTurn,
    openNode,
    openElsewhere,
    nameOf,
    refreshNames,
    openPublication,
    sharing: me.sharing,
    offer: offerTurn,
    fork: canFork ? forkAt : undefined,
    edit: canFork ? (turn: string, text: string) => setEditRequest({ id: turn, text }) : undefined,
  }
  if (legacyVision !== undefined) return null

  return (
    <Links.Provider value={links}>
      <div
        className="desk"
        data-pane={pane}
        data-right={right}
        data-rail={railAllowed ? 'allowed' : undefined}
        data-rail-full={railFull ? 'true' : undefined}
        data-line-motion={lineMove}
        data-shelf={shelfOpen ? undefined : 'closed'}
        style={
          {
            '--shelf-w': `${shelfWidth}px`,
            '--right-w': `${rightWidth}px`,
          } as CSSProperties
        }
      >
        {shelfOpen && (
          <Resizer
            edge="shelf"
            label="调整侧栏宽度"
            width={shelfWidth}
            min={200}
            max={420}
            fallback={SHELF_DEFAULT}
            onWidth={(width) => {
              setShelfWidth(width)
              keep(SHELF_WIDTH, String(width))
            }}
          />
        )}
        {right !== 'none' && (
          <Resizer
            edge="right"
            label={right === 'rail' ? '调整理解层宽度' : '调整原文宽度'}
            width={rightWidth}
            min={300}
            max={720}
            fallback={RIGHT_DEFAULT}
            onWidth={(width) => {
              setRightWidth(width)
              keep(RIGHT_WIDTH, String(width))
            }}
          />
        )}
        <Shelf
          onHide={toggleShelf}
          spaces={spaces}
          current={spaceId}
          nav={
            <SpaceNav
              section={section}
              materials={materials.length}
              pending={understanding.pending.length}
              held={heldCount}
              onShow={showSection}
            />
          }
          sessions={sessions.filter((session) => !plans.some((plan) => plan.thread === session.id))}
          thread={planId === undefined ? threadId : undefined}
          plans={
            <PlanShelf
              plans={plans}
              current={planId}
              workflows={library.workflows}
              hasMaterial={materials.length > 0}
              archived={space?.archived === true}
              guard={guard}
              onCreate={(topic, minutes, workflow) =>
                api.createPlan(spaceId ?? '', topic, minutes, workflow)
              }
              onCreated={(plan, created) => {
                setPlans((held) => [plan, ...held])
                setPlanNotice(created)
                if (spaceId !== undefined) moveTo({ kind: 'plan', space: spaceId, plan: plan.id })
              }}
              onSelect={(id) => {
                setPlanNotice(undefined)
                if (spaceId !== undefined) moveTo({ kind: 'plan', space: spaceId, plan: id })
              }}
            />
          }
          guard={guard}
          identity={
            <Identity
              me={me}
              commons={commons}
              onCommons={() => moveTo({ kind: 'commons' })}
              onSignIn={onSignIn}
            />
          }
          connect={
            <>
              <button
                type="button"
                className="row"
                aria-current={place.kind === 'model' ? 'page' : undefined}
                onClick={() => {
                  moveTo({ kind: 'model' })
                  setPane('talk')
                }}
              >
                模型
                <span className="row-note">
                  {model !== undefined && model.source !== 'none' ? model.name : '未设置'}
                </span>
              </button>
              <button
                type="button"
                className="row"
                aria-current={place.kind === 'connect' ? 'page' : undefined}
                onClick={() => {
                  moveTo({ kind: 'connect' })
                  setPane('talk')
                }}
              >
                接入 Agent
              </button>
              <button
                type="button"
                className="row"
                aria-current={place.kind === 'conversations' ? 'page' : undefined}
                onClick={() => {
                  moveTo({ kind: 'conversations' })
                  setPane('talk')
                }}
              >
                所有对话
              </button>
              <button
                type="button"
                className="row"
                aria-current={place.kind === 'all-materials' ? 'page' : undefined}
                onClick={() => {
                  moveTo({ kind: 'all-materials' })
                  setPane('talk')
                }}
              >
                所有材料
              </button>
              <button
                type="button"
                className="row"
                aria-current={place.kind === 'unfiled' ? 'page' : undefined}
                onClick={() => {
                  moveTo({ kind: 'unfiled' })
                  setPane('talk')
                }}
              >
                未分类待确认
                {unfiled > 0 && <span className="row-note">{unfiled} 条</span>}
              </button>
              <button
                type="button"
                className="row"
                aria-current={place.kind === 'agent-sessions' ? 'page' : undefined}
                onClick={() => {
                  moveTo({ kind: 'agent-sessions' })
                  setPane('talk')
                }}
              >
                Agent 会话记录
              </button>
            </>
          }
          onSpaces={(next, selected) => {
            setSpaces(next)
            if (selected !== undefined) enterSpace(selected)
          }}
          onSelectSpace={(id) => {
            enterSpace(id)
            setPane('talk')
          }}
          onSelectThread={(id) => {
            if (spaceId !== undefined) openThread(id)
          }}
          onNewThread={() => {
            if (spaceId !== undefined) moveTo({ kind: 'new', space: spaceId })
          }}
          home={place.kind === 'home' && !welcoming}
          onHome={() => {
            moveTo({ kind: 'home' })
            setPane('talk')
          }}
        />
        <main className="talk">
          <header className="topbar">
            {!shelfOpen && (
              <button
                type="button"
                className="tool icon-tool shelf-show ui-icon-button"
                aria-label="展开侧栏"
                title="展开侧栏（Ctrl+B）"
                onClick={toggleShelf}
              >
                <PanelGlyph />
              </button>
            )}
            <p className="crumbs">
              {crumbs.map((crumb, index) => (
                // The same words can stand twice, a space and a conversation named alike.
                // biome-ignore lint/suspicious/noArrayIndexKey: the crumbs are a fixed path, never reordered
                <span key={index}>{crumb}</span>
              ))}
            </p>
            {railAllowed && (
              <button
                type="button"
                className="tool"
                aria-pressed={right === 'rail'}
                aria-label={
                  understanding.pending.length > 0
                    ? `理解层，${understanding.pending.length} 条等你确认`
                    : '理解层'
                }
                data-waiting={understanding.pending.length > 0}
                title="理解层（Ctrl+I）"
                onClick={toggleRail}
              >
                <LayerGlyph />
                理解层
                {understanding.pending.length > 0 && (
                  <span className="count" aria-hidden="true">
                    {understanding.pending.length}
                  </span>
                )}
              </button>
            )}
          </header>
          {lostSpace && (
            <p className="banner banner-error" role="alert">
              找不到这个地址里的空间，它可能已被删除，或者你没有权限查看。可以从左边选一个空间。
            </p>
          )}
          {model?.source === 'none' && place.kind !== 'model' && !welcoming && (
            <p className="banner">
              还没有设置模型：导入、阅读材料和填空题现在就能用；回答、讲解、选择题、简答题和学习计划要先{' '}
              <button
                type="button"
                className="link"
                onClick={() => {
                  moveTo({ kind: 'model' })
                  setPane('talk')
                }}
              >
                设置一个模型
              </button>
              ，或{' '}
              <button
                type="button"
                className="link"
                onClick={() => {
                  moveTo({ kind: 'connect' })
                  setPane('talk')
                }}
              >
                接入 Agent
              </button>{' '}
              让它来讲解。
            </p>
          )}
          {model?.simulated === true && place.kind !== 'model' && !welcoming && (
            <p className="banner">
              现在用的是模拟模型：它只摘录材料原句，不会真正回答。可以{' '}
              <button
                type="button"
                className="link"
                onClick={() => {
                  moveTo({ kind: 'model' })
                  setPane('talk')
                }}
              >
                设置一个模型
              </button>
              。
            </p>
          )}
          {notice !== undefined && (
            <p className="banner banner-error" role="alert">
              {notice}
            </p>
          )}
          <Suspense fallback={OPENING}>
            {place.kind === 'connect' ? (
              <ConnectPage
                me={me}
                agent={agent}
                onSaveMcp={async (servers) => {
                  const saved = await api.saveMcp(servers)
                  setAgent((held) => ({ ...held, ...saved }))
                }}
                onSaveSkills={async (ids) => {
                  const saved = await api.saveSkills(ids)
                  setAgent((held) => ({ ...held, skills: saved.skills }))
                }}
                spaces={spaces}
                currentSpace={space}
                model={model}
                unfiledCount={unfiled}
                onOpen={(target) => {
                  moveTo(target)
                  setPane('talk')
                }}
              />
            ) : place.kind === 'model' ? (
              <ModelPage me={me} model={model} onChanged={setModel} />
            ) : place.kind === 'conversations' ? (
              <ConversationsPage
                onOpen={(space, thread) => {
                  moveTo({ kind: 'thread', space, thread })
                  setPane('talk')
                }}
              />
            ) : place.kind === 'all-materials' ? (
              <AllMaterialsPage
                spaces={spaces}
                onOpenSpaceMaterials={(targetSpace, materialId) => {
                  go(
                    { kind: 'materials', space: targetSpace },
                    materialId === undefined ? {} : { material: materialId },
                  )
                  setPane(materialId === undefined ? 'talk' : 'side')
                }}
              />
            ) : place.kind === 'unfiled' ? (
              <UnfiledPage
                nameOf={nameOf}
                spaces={spaces}
                guard={guard}
                onChanged={setUnfiled}
                onDecided={decided}
              />
            ) : place.kind === 'agent-sessions' ? (
              <AgentSessionsPage
                agent={place.agent}
                session={place.session}
                spaces={spaces}
                currentSpace={spaceId}
                onImported={async (targetSpace, offered) => {
                  if (targetSpace === spaceId) {
                    await madeFromThread(offered)
                  } else if (offered.suggestions.length > 0) {
                    void api
                      .relations(
                        targetSpace,
                        offered.suggestions.map(({ id }) => id),
                      )
                      .catch(() => undefined)
                  }
                }}
                onOpenReview={(targetSpace) => moveTo({ kind: 'review', space: targetSpace })}
                onOpen={(agent, session) =>
                  moveTo({
                    kind: 'agent-sessions',
                    ...(agent === undefined ? {} : { agent }),
                    ...(session === undefined ? {} : { session }),
                  })
                }
              />
            ) : welcoming ? (
              <Welcome
                model={model}
                guard={guard}
                onModel={() => {
                  moveTo({ kind: 'model' })
                  setPane('talk')
                }}
                onConnect={() => {
                  moveTo({ kind: 'connect' })
                  setPane('talk')
                }}
                onCreated={(created) => {
                  setSpaces((held) => [...held, created])
                  enterSpace(created.id)
                }}
              />
            ) : place.kind === 'home' ? (
              listed ? (
                <HomeOverview
                  spaces={spaces}
                  currentSpaceId={spaceId}
                  model={model}
                  version={learned}
                  onOpen={(target) => {
                    moveTo(target)
                    setPane('talk')
                  }}
                />
              ) : (
                <p className="working" role="status">
                  正在打开…
                </p>
              )
            ) : commons ? (
              <Commons
                me={me.actorId}
                spaces={spaces}
                current={spaceId}
                dimensions={understanding.dimensions}
                opened={publication}
                onOpen={(id) =>
                  go(
                    id === undefined ? { kind: 'commons' } : { kind: 'commons', publication: id },
                    panel,
                  )
                }
                onChanged={decided}
                onOpenNode={(space, node) => {
                  go({ kind: 'understanding', space, node }, {})
                  setPane('talk')
                }}
              />
            ) : lostSpace ? null : place.kind === 'materials' ||
              place.kind === 'review' ||
              place.kind === 'understanding' ? (
              !planLoaded || space === undefined ? (
                <p className="working" role="status">
                  正在打开…
                </p>
              ) : place.kind === 'materials' ? (
                <MaterialsPage
                  space={space}
                  materials={materials}
                  open={panel.material}
                  me={me}
                  guard={guard}
                  onChanged={refreshMaterials}
                  onImported={madeFromThread}
                  onOpenReview={() => moveTo({ kind: 'review', space: space.id })}
                  onOpenAgentSessions={() => moveTo({ kind: 'agent-sessions' })}
                  onOpen={(material) => {
                    showPanel({ ...panel, material: material.id })
                    setPane('side')
                  }}
                  onAsk={(material) => {
                    // Only a first question in the box: the person sends it, or changes it first.
                    setAskSeed({ text: `《${material.title}》讲了哪些要点？`, nonce: Date.now() })
                    moveTo({ kind: 'new', space: space.id })
                  }}
                />
              ) : place.kind === 'review' ? (
                <div className="page review">
                  <h2 className="space-title">待确认</h2>
                  <p className="hint page-hint">
                    这些是从对话里提出来的理解。只有你确认的才会成为你的理解，Agent 不能替你确认。
                  </p>
                  <PendingList
                    pending={understanding.pending}
                    space={place.space}
                    spaceName={space.name}
                    heldNodes={understanding.nodes}
                    guard={guard}
                    onDecided={decided}
                  />
                </div>
              ) : (
                <div className="page understanding">
                  <h2 className="space-title">我的理解</h2>
                  {understanding.nodes.length > 0 && (
                    <>
                      <button
                        type="button"
                        disabled={exportingNotes}
                        onClick={() => exportNotes(place.space)}
                      >
                        {exportingNotes ? '正在导出…' : '导出为 Markdown 笔记'}
                      </button>
                      <button
                        type="button"
                        disabled={exportingNotes}
                        onClick={() => exportAnki(place.space)}
                      >
                        导出为 Anki 卡片
                      </button>
                      <label className="hint">
                        <input
                          type="checkbox"
                          checked={ankiShakyOnly}
                          onChange={(event) => setAnkiShakyOnly(event.target.checked)}
                        />
                        只导出不稳的
                      </label>
                    </>
                  )}
                  <UnderstandingPanel
                    space={place.space}
                    understanding={understanding}
                    selected={selectedNode}
                    simulated={model?.source === 'none' || model?.simulated === true}
                    guard={guard}
                    onSelect={(node) =>
                      moveTo(
                        node === undefined
                          ? { kind: 'understanding', space: place.space }
                          : { kind: 'understanding', space: place.space, node },
                      )
                    }
                    onChanged={decided}
                    onJump={jumpTo}
                    onCite={cite}
                  />
                </div>
              )
            ) : place.kind === 'space' ? (
              planLoaded ? (
                <Outcomes
                  space={place.space}
                  name={space?.name ?? ''}
                  focus={undefined}
                  version={learned}
                  blocks={library.blocks}
                  pending={understanding.pending}
                  held={understanding.nodes}
                  resume={
                    resume === undefined
                      ? undefined
                      : { label: resume.label, open: () => moveTo(resume.to) }
                  }
                  onNewThread={() => moveTo({ kind: 'new', space: place.space })}
                  onReview={() => moveTo({ kind: 'review', space: place.space })}
                  onOpenThread={(thread) => jumpTo(thread, undefined)}
                />
              ) : (
                <p className="working" role="status">
                  正在打开…
                </p>
              )
            ) : planId === undefined ? (
              <Conversation
                space={space}
                hasMaterial={materials.length > 0}
                understanding={understanding}
                agent={agent}
                thread={threadId}
                branchOf={branchOf(sessions, threadId)}
                branches={sessions.filter((session) => session.parent?.thread === threadId)}
                chips={branchLines(sessions, threadId)}
                onOpenThread={openThread}
                onForkPoint={(parent) => jumpTo(parent.thread, parent.turn)}
                onRewind={(turn) => {
                  void rewindAt(turn)
                }}
                onForkAt={(turn) => {
                  void forkAt(turn)
                }}
                references={[
                  ...materials.map((material) => ({
                    id: `material:${material.id}`,
                    label: material.title,
                    note: '材料',
                  })),
                  ...understanding.nodes.map((node) => ({
                    id: `node:${node.nodeId}`,
                    label: node.label,
                    note: '理解',
                  })),
                ]}
                rewound={rewound}
                editRequest={editRequest}
                onEditConsumed={() => setEditRequest(undefined)}
                onRestore={() => {
                  void restoreTurns()
                }}
                turns={turnsOf === threadId ? turns : undefined}
                asking={asking}
                pendingText={
                  pendingAnswer !== undefined &&
                  pendingAnswer.space === spaceId &&
                  pendingAnswer.thread === threadId
                    ? pendingAnswer.text
                    : undefined
                }
                failed={failed}
                pendingTool={
                  pendingAnswer !== undefined &&
                  pendingAnswer.space === spaceId &&
                  pendingAnswer.thread === threadId
                    ? pendingAnswer.tool
                    : undefined
                }
                onAsk={ask}
                onSteer={steer}
                {...(streamId === undefined ? {} : { onStop: stop })}
                onFollowUp={followUp}
                onCite={cite}
                onCandidates={(reply) => makeCandidates(threadId, reply)}
                onMaterials={() => {
                  if (spaceId !== undefined) moveTo({ kind: 'materials', space: spaceId })
                }}
                onAllMaterials={() => moveTo({ kind: 'all-materials' })}
                onModel={() => moveTo({ kind: 'model' })}
                extract={
                  <ExtractFromThread space={spaceId} thread={threadId} onMade={madeFromThread} />
                }
                {...((place.kind === 'thread' || place.kind === 'new') && askSeed !== undefined
                  ? { seed: askSeed, onSeedUsed: clearSeed }
                  : {})}
              />
            ) : planInView?.origin === 'host' && spaceId !== undefined ? (
              <Outcomes
                space={spaceId}
                name={space?.name ?? ''}
                focus={planId}
                version={learned}
                blocks={library.blocks}
                pending={understanding.pending}
                held={understanding.nodes}
                resume={undefined}
                onNewThread={() => moveTo({ kind: 'new', space: spaceId })}
                onReview={() => moveTo({ kind: 'review', space: spaceId })}
                onOpenThread={(thread) => jumpTo(thread, undefined)}
              />
            ) : !planLoaded ? (
              // Which view a plan gets depends on who made it, and that is not known until the plans arrive.
              <p className="working" role="status">
                正在打开…
              </p>
            ) : planInView === undefined ? (
              <p className="banner banner-error" role="alert">
                这个空间里没有这份学习计划。可以从左边选一份。
              </p>
            ) : (
              <PlanView
                plan={planId}
                space={spaceId}
                heldNodes={understanding.nodes}
                materials={materials}
                blocks={library.blocks}
                workflows={library.workflows}
                notice={planNotice}
                guard={guard}
                onChanged={() => {
                  setLearned((held) => held + 1)
                  if (spaceId !== undefined) {
                    guard(async () => setPlans((await api.plans(spaceId)).plans))
                  }
                }}
                onCite={cite}
                onCandidates={makeCandidates}
                onOpenMaterial={(material) => {
                  showPanel({ ...panel, material: material.id })
                  setPane('side')
                }}
                onSavedUnderstanding={decided}
                onShowOverview={() => {
                  if (spaceId !== undefined) moveTo({ kind: 'space', space: spaceId })
                }}
                extract={
                  <ExtractFromThread
                    space={spaceId}
                    thread={threadInView}
                    onMade={madeFromThread}
                  />
                }
              />
            )}
          </Suspense>
        </main>
        <Side
          source={source}
          space={spaceId}
          materialsRevision={materialsRevision}
          onOpen={(material) => showPanel({ ...panel, material })}
          onKept={() => void refreshUnderstanding()}
          onClose={() => {
            const { material: _dropped, ...rest } = panel
            showPanel(rest)
            setPane('talk')
          }}
        />
        <Suspense fallback={null}>
          {railAllowed && spaceId !== undefined && (
            <Rail
              understanding={understanding}
              thread={threadInView}
              turns={turnsOf === threadInView ? turns : NO_TURNS}
              sessions={sessions.filter(
                (session) => !plans.some((plan) => plan.thread === session.id),
              )}
              guard={guard}
              onOpenNode={(node) => moveTo({ kind: 'understanding', space: spaceId, node })}
              onOpenPending={() => moveTo({ kind: 'review', space: spaceId })}
              full={railFull}
              onToggleFull={() => {
                setRailFull((open) => !open)
                setRailOpen(true)
                keep(RAIL, 'open')
                setPane('rail')
              }}
              onClose={() => {
                setRailFull(false)
                setRailOpen(false)
                keep(RAIL, 'closed')
                setPane('talk')
              }}
              onAskAbout={askAbout}
              onJump={jumpTo}
              onOpenThread={openThread}
              onTidy={tidyThread}
              outline={shownOutline}
              layers={library.layers}
              blocks={library.blocks}
              workflows={library.workflows}
              onSaveFlow={async (title, blocks) => {
                const saved = await api.saveFlow(title, blocks)
                setLibrary((held) => ({ ...held, workflows: saved.workflows }))
              }}
            />
          )}
        </Suspense>
        <nav className="switcher" aria-label="切换页面">
          <button
            type="button"
            className="ui-button"
            aria-current={pane === 'shelf'}
            onClick={() => setPane('shelf')}
          >
            空间
          </button>
          <button
            type="button"
            className="ui-button"
            aria-current={pane === 'talk'}
            onClick={() => setPane('talk')}
          >
            当前页
          </button>
          <button
            type="button"
            className="ui-button"
            aria-current={pane === 'side'}
            onClick={() => setPane('side')}
          >
            原文
          </button>
          {railAllowed && (
            <button
              type="button"
              className="ui-button"
              aria-current={pane === 'rail'}
              onClick={() => setPane('rail')}
            >
              理解层
            </button>
          )}
        </nav>
      </div>
    </Links.Provider>
  )
}

/** Who is here, and the way to what people have published, when this service has either. */
function Identity(props: {
  me: Me
  commons: boolean
  onCommons: () => void
  onSignIn: () => void
}) {
  const { me } = props
  const named = me.names[me.actorId]
  if (!me.sharing && me.mode !== 'shared' && named === undefined) {
    return (
      <section className="identity">
        <p className="hint">
          <button type="button" className="link" onClick={props.onSignIn}>
            登录 / 切换演示身份
          </button>
        </p>
      </section>
    )
  }
  return (
    <section className="identity">
      {(me.mode === 'shared' || named !== undefined) && (
        <p className="hint">
          现在是 {named ?? '你'}。{' '}
          <button type="button" className="link" onClick={props.onSignIn}>
            {me.mode === 'shared' ? '换一个身份' : '切换演示身份'}
          </button>
        </p>
      )}
      {me.sharing && (
        <button
          type="button"
          className="row"
          aria-current={props.commons}
          onClick={props.onCommons}
        >
          公开成果
        </button>
      )}
    </section>
  )
}

/** The pages of the open space. The counts say what waits and what is held, before anyone opens them. */
function SpaceNav(props: {
  section: Section | undefined
  materials: number
  pending: number
  held: number
  onShow: (section: Section) => void
}) {
  const entries: readonly (readonly [Section, string, number | undefined])[] = [
    ['overview', '概览', undefined],
    ['learning', '学习', undefined],
    ['materials', '材料', props.materials],
    ['review', '待确认', props.pending],
    ['understanding', '我的理解', props.held],
  ]
  return (
    <nav className="space-nav space-pills" aria-label="这个空间">
      <ul className="list">
        {entries.map(([id, label, count]) => (
          <li key={id}>
            <button
              type="button"
              className="row"
              aria-current={props.section === id ? 'page' : undefined}
              data-waiting={id === 'review' && props.pending > 0}
              aria-label={count === undefined ? undefined : `${label} ${count}`}
              onClick={() => props.onShow(id)}
            >
              {label}
              {/* Read aloud as “待确认 3”; seen as a small count at the end of the row. */}
              {count !== undefined && (
                <span className="count" aria-hidden="true">
                  {count}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** Asks a model what in this conversation is worth keeping. What comes back still waits for the person. */
function ExtractFromThread(props: {
  space: string | undefined
  thread: string | undefined
  onMade: (made: Offered) => Promise<void>
}) {
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState<string>()
  const { space, thread } = props
  if (space === undefined || thread === undefined) return null
  return (
    <p className="extract">
      <button
        type="button"
        className="link"
        disabled={working}
        onClick={() => {
          setWorking(true)
          setNote(undefined)
          api
            .candidatesFromThread(space, thread)
            .then(async (made) => {
              if (made.failure !== undefined) setNote(`${made.failure.message}可以再试一次。`)
              else setNote(made.message)
              await props.onMade(made)
            })
            .catch((error: unknown) => setNote(messageOf(error)))
            .finally(() => setWorking(false))
        }}
      >
        {working ? '正在读这段对话…' : '从当前对话提炼'}
      </button>
      {note !== undefined && <span className="hint"> {note}</span>}
    </p>
  )
}

function Shelf(props: {
  spaces: readonly Space[]
  current: string | undefined
  nav: ReactNode
  sessions: readonly Session[]
  thread: string | undefined
  plans: ReactNode
  guard: (work: () => Promise<unknown>) => void
  identity: ReactNode
  connect: ReactNode
  home: boolean
  onHome: () => void
  onSpaces: (spaces: readonly Space[], selected?: string) => void
  onSelectSpace: (id: string) => void
  onSelectThread: (id: string) => void
  onNewThread: () => void
  onHide: () => void
}) {
  const { spaces, current, sessions, guard } = props
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<string>()
  const open = spaces.filter((space) => !space.archived)
  const archived = spaces.filter((space) => space.archived)
  const currentSpace = spaces.find((space) => space.id === current)

  // The open space unfolds under its name: its conversations first, the way a desktop client lists threads under
  // a project, then its plans and its pages.
  const spaceBody = (
    <div className="space-body">
      <section className="threads" aria-label="对话">
        <ThreadTree sessions={sessions} current={props.thread} onSelect={props.onSelectThread} />
        {sessions.length === 0 && <p className="hint shelf-empty">还没有对话。</p>}
      </section>
      {props.plans}
      <section className="space-pages">{props.nav}</section>
    </div>
  )

  const reload = async (selected?: string): Promise<void> => {
    props.onSpaces((await api.spaces()).spaces, selected)
  }

  const create = (event: FormEvent): void => {
    event.preventDefault()
    const wanted = name.trim()
    if (wanted === '') return
    guard(async () => {
      const { space } = await api.createSpace(wanted)
      setName('')
      await reload(space.id)
      props.onSelectSpace(space.id)
    })
  }

  return (
    <aside className="shelf" aria-label="空间">
      <div className="shelf-head">
        <h1 className="wordmark">
          <img src="./icon.svg" alt="" />
          MindLink
        </h1>
        <button
          type="button"
          className="tool icon-tool ui-icon-button"
          aria-label="收起侧栏"
          title="收起侧栏（Ctrl+B）"
          onClick={props.onHide}
        >
          <PanelGlyph />
        </button>
      </div>
      {currentSpace !== undefined && !currentSpace.archived && (
        <button type="button" className="ui-button new-thread" onClick={props.onNewThread}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M8 3v10M3 8h10"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
          开始新对话
        </button>
      )}
      {props.identity}
      {spaces.length > 0 && (
        <button
          type="button"
          className="row home-nav-row"
          aria-current={props.home ? 'page' : undefined}
          onClick={props.onHome}
        >
          首页
        </button>
      )}
      <section className="spaces">
        <h2>空间</h2>
        <ul className="list">
          {open.map((space) => (
            <li key={space.id} className="space-group" data-open={space.id === current}>
              {renaming === space.id ? (
                <form
                  className="inline-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const value = new FormData(event.currentTarget).get('name')
                    guard(async () => {
                      await api.updateSpace(space.id, {
                        name: typeof value === 'string' ? value : '',
                      })
                      setRenaming(undefined)
                      await reload()
                    })
                  }}
                >
                  <input name="name" aria-label="新名字" defaultValue={space.name} />
                  <button type="submit">保存</button>
                </form>
              ) : (
                <button
                  type="button"
                  className="row space-row"
                  aria-current={space.id === current}
                  onClick={() => props.onSelectSpace(space.id)}
                >
                  <FolderGlyph open={space.id === current} />
                  {space.name}
                </button>
              )}
              {space.id === current && spaceBody}
            </li>
          ))}
          {currentSpace?.archived === true && (
            // An archived space opened from a link still shows what is in it, under its name.
            <li className="space-group" data-open="true">
              <p className="row space-row" aria-current="true">
                <FolderGlyph open />
                {currentSpace.name}
              </p>
              {spaceBody}
            </li>
          )}
        </ul>
        {open.length === 0 && <p className="hint">给要学的东西建一个空间，比如“线性代数”。</p>}
        <form className="inline-form new-space" data-typing={name.trim() !== ''} onSubmit={create}>
          <input
            aria-label="新空间的名字"
            placeholder="＋ 新建空间"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" className="ui-button">
            新建
          </button>
        </form>
        {currentSpace !== undefined && !currentSpace.archived && (
          <p className="quiet-actions">
            <button type="button" className="link" onClick={() => setRenaming(currentSpace.id)}>
              改名
            </button>
            <button
              type="button"
              className="link"
              onClick={() =>
                guard(async () => {
                  await api.updateSpace(currentSpace.id, { archived: true })
                  const others = open.filter((space) => space.id !== currentSpace.id)
                  await reload(others[0]?.id)
                })
              }
            >
              归档这个空间
            </button>
          </p>
        )}
        {archived.length > 0 && (
          <details className="archived">
            <summary>已归档（{archived.length}）</summary>
            <ul className="list">
              {archived.map((space) => (
                <li key={space.id} className="row-with-action">
                  <span>{space.name}</span>
                  <button
                    type="button"
                    className="link"
                    aria-label={`恢复 ${space.name}`}
                    onClick={() =>
                      guard(async () => {
                        await api.updateSpace(space.id, { archived: false })
                        await reload(space.id)
                      })
                    }
                  >
                    恢复
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      <footer className="shelf-foot">{props.connect}</footer>
    </aside>
  )
}

interface ThreadRow {
  readonly session: Session
  readonly lane: number
  readonly parent?: string
}

/**
 * A space's conversations drawn as git lines. Every branch leaves the row it forked from, with a real rail and a
 * fork marker; folding hides descendants while keeping the row itself. The line carrying the open conversation is
 * marked, and its ancestors stay visible so the path back is always obvious.
 */
function ThreadTree(props: {
  sessions: readonly Session[]
  current: string | undefined
  onSelect: (id: string) => void
}) {
  const { sessions, current } = props
  const box = useRef<HTMLDivElement>(null)
  const rails = useRef<SVGSVGElement>(null)
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const below = new Map<string, Session[]>()
  const roots: Session[] = []
  for (const session of sessions) {
    const parent = session.parent?.thread
    if (parent === undefined || parent === session.id || !byId.has(parent)) roots.push(session)
    else below.set(parent, [...(below.get(parent) ?? []), session])
  }
  for (const branches of below.values()) branches.sort((a, b) => a.createdAt - b.createdAt)
  roots.sort((a, b) => a.createdAt - b.createdAt)
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set(below.keys()))
  const [showAll, setShowAll] = useState(false)
  const currentRoot = (() => {
    let line = current
    while (line !== undefined) {
      const parent = byId.get(line)?.parent?.thread
      if (parent === undefined || !byId.has(parent)) return line
      line = parent
    }
    return undefined
  })()
  const recentRoots = showAll ? roots : roots.slice(-6)
  const shownRoots = showAll
    ? roots
    : roots.filter((root) => recentRoots.includes(root) || root.id === currentRoot)
  const hiddenRoots = roots.length - shownRoots.length

  // Sessions arrive after the shelf mounts; fold their branches once they do, then unfold the open path.
  const branchKey = [...below.keys()].join(' ')
  useEffect(() => {
    setFolded((held) => new Set([...held, ...below.keys()]))
  }, [branchKey])

  const above: string[] = []
  for (
    let line = byId.get(current ?? '')?.parent?.thread;
    line !== undefined && byId.has(line) && !above.includes(line);
    line = byId.get(line)?.parent?.thread
  ) {
    above.push(line)
  }
  useEffect(() => {
    if (above.length === 0) return
    setFolded((held) => {
      const next = new Set(held)
      let changed = false
      for (const line of above) {
        if (next.delete(line)) changed = true
      }
      return changed ? next : held
    })
  }, [above.join(' ')])

  const branchCount = (id: string): number =>
    (below.get(id) ?? []).reduce((sum, branch) => sum + 1 + branchCount(branch.id), 0)

  const rows: ThreadRow[] = []
  const walk = (session: Session, lane: number, parent: string | undefined): void => {
    rows.push({ session, lane, ...(parent === undefined ? {} : { parent }) })
    if (folded.has(session.id)) return
    for (const child of below.get(session.id) ?? []) {
      walk(child, Math.min(lane + 1, 3), session.id)
    }
  }
  for (const root of shownRoots) walk(root, 0, undefined)

  useEffect(() => {
    const panel = box.current
    const svg = rails.current
    if (panel === null || svg === null) return
    const draw = (): void => {
      const svgBox = svg.getBoundingClientRect()
      const center = (id: string | undefined): { x: number; y: number } | undefined => {
        const element = panel.querySelector<HTMLElement>(`[data-key="${id ?? ''}"] .thread-dot`)
        if (element === null) return undefined
        const dot = element.getBoundingClientRect()
        return {
          x: dot.left + dot.width / 2 - svgBox.left,
          y: dot.top + dot.height / 2 - svgBox.top,
        }
      }
      const paths: string[] = []
      const main = rows.filter((row) => row.lane === 0)
      const first = center(main[0]?.session.id)
      const last = center(main[main.length - 1]?.session.id)
      if (first !== undefined && last !== undefined && first !== last) {
        paths.push(`M${first.x} ${first.y} L${last.x} ${last.y}`)
      }
      for (const row of rows) {
        if (row.parent === undefined) continue
        const from = center(row.parent)
        const to = center(row.session.id)
        if (from === undefined || to === undefined) continue
        paths.push(
          `M${from.x} ${from.y} C${from.x} ${from.y + 18} ${to.x} ${to.y - 16} ${to.x} ${to.y}`,
        )
      }
      svg.replaceChildren(
        ...paths.map((d) => {
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
          path.setAttribute('d', d)
          path.setAttribute('class', 'thread-rail')
          // One unit of length lets the stylesheet draw the rail without measuring every path first.
          path.setAttribute('pathLength', '1')
          return path
        }),
      )
      svg.setAttribute('height', String(panel.offsetHeight))
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [rows.length, folded.size])

  return (
    <div className="thread-graph" ref={box}>
      <svg className="thread-rails" ref={rails} aria-hidden="true" />
      <ul className="list thread-tree graph">
        {rows.map((row) => {
          const branches = below.get(row.session.id) ?? []
          const isOpen = branches.length > 0 && !folded.has(row.session.id)
          return (
            <li
              key={row.session.id}
              data-key={row.session.id}
              data-lane={row.lane}
              data-current={row.session.id === current ? 'true' : undefined}
              style={{ '--lane': row.lane } as CSSProperties}
            >
              <div className="tree-item">
                {branches.length > 0 ? (
                  <button
                    type="button"
                    className="tree-toggle"
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? '收起' : '展开'}《${row.session.title}》的分支`}
                    onClick={() =>
                      setFolded((held) => {
                        const next = new Set(held)
                        if (next.has(row.session.id)) next.delete(row.session.id)
                        else next.add(row.session.id)
                        return next
                      })
                    }
                  >
                    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                      <path
                        d="M3 1.5 6.5 5 3 8.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                ) : (
                  <span className="tree-spacer" aria-hidden="true" />
                )}
                <span className="thread-dot" aria-hidden="true" />
                <button
                  type="button"
                  className={row.parent === undefined ? 'row root-row' : 'row'}
                  aria-current={row.session.id === current}
                  data-above={above.includes(row.session.id) ? 'true' : undefined}
                  title={row.session.title}
                  onClick={() => props.onSelect(row.session.id)}
                >
                  <BranchIcon state={branchState(row.session)} size={12} />
                  <span className="tree-title">{row.session.title}</span>
                  {branches.length > 0 && !isOpen && (
                    <span className="row-note">{branchCount(row.session.id)} 个分支</span>
                  )}
                </button>
              </div>
            </li>
          )
        })}
      </ul>
      {hiddenRoots > 0 && (
        <button type="button" className="link thread-more" onClick={() => setShowAll(true)}>
          更早的 {hiddenRoots} 个对话
        </button>
      )}
    </div>
  )
}

/** Where a branch left the conversation it came from, and what that conversation is called. */
interface BranchOf {
  readonly parent: { readonly thread: string; readonly turn: string }
  readonly title: string
}

function branchOf(sessions: readonly Session[], thread: string | undefined): BranchOf | undefined {
  const parent = sessions.find((session) => session.id === thread)?.parent
  if (parent === undefined) return undefined
  const title = sessions.find((session) => session.id === parent.thread)?.title ?? '原对话'
  return { parent, title }
}

/** A question that went unanswered, kept for a retry, with the passages found when no model was set. */
type Failed = { question: string; failure: Failure; passages?: readonly FoundPassage[] }

function Conversation(props: {
  space: Space | undefined
  hasMaterial: boolean
  understanding: Understanding
  agent: AgentSetup
  thread: string | undefined
  branchOf: BranchOf | undefined
  branches: readonly Session[]
  chips: readonly LineChip[]
  onForkPoint: (parent: BranchOf['parent']) => void
  onOpenThread: (thread: string, move?: LineMove) => void
  onRewind: (turn: string) => void
  onForkAt: (turn: string) => void
  rewound?: string | undefined
  editRequest?: { id: string; text: string } | undefined
  onEditConsumed: () => void
  onRestore: () => void
  references: readonly PickerItem[]
  /** Undefined while the conversation's turns are being read, so another conversation's never show under its name. */
  turns: readonly Turn[] | undefined
  asking: boolean
  pendingText: string | undefined
  pendingTool?: string | undefined
  failed: Failed | undefined
  onAsk: (
    question: string,
    retry: boolean,
    images?: readonly ModelImage[],
    editTurn?: string,
  ) => void
  onSteer: (text: string) => void
  /** Present while an answer is being written and can be stopped. */
  onStop?: () => void
  onFollowUp: (text: string) => void
  onCite: (citation: Citation, evidence?: Evidence) => void
  onCandidates: (reply: string) => Promise<string | undefined>
  onMaterials: () => void
  onAllMaterials: () => void
  onModel: () => void
  extract: ReactNode
  /** Words the live panel sends into the composer, with a new nonce each time so the same words count again. */
  seed?: { readonly text: string; readonly nonce: number }
  /** Called once the seed is in the composer, so returning to the page does not write over what was typed since. */
  onSeedUsed?: () => void
}) {
  const { space, asking, pendingText, failed } = props
  const loading = props.turns === undefined
  const turns = props.turns ?? []
  const [draft, setDraft] = useState('')
  const [caret, setCaret] = useState(0)
  const [images, setImages] = useState<readonly ModelImage[]>([])
  const [menuActive, setMenuActive] = useState<string>()
  const [editTurn, setEditTurn] = useState<string>()
  const composer = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const swipe = useLineSwipe(props.chips, (thread, move) => props.onOpenThread(thread, move))
  // The turns' renderer starts loading with the page, so a first answer does not wait for it.
  const [rendererReady, setRendererReady] = useState(false)
  useEffect(() => {
    void PAGES.turns().then(() => setRendererReady(true))
  }, [])

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' })
  }, [turns.length, asking, failed, rendererReady])

  useEffect(() => {
    if (props.seed === undefined) return
    setDraft(props.seed.text)
    composer.current?.focus()
    props.onSeedUsed?.()
  }, [props.seed, props.onSeedUsed])

  useEffect(() => {
    if (props.editRequest === undefined) return
    setDraft(props.editRequest.text)
    setEditTurn(props.editRequest.id)
    setCaret(props.editRequest.text.length)
    composer.current?.focus()
    props.onEditConsumed()
  }, [props.editRequest, props.onEditConsumed])

  if (space === undefined) {
    return (
      <div className="empty">
        <p>先在左边新建一个空间，把要学的东西放进来。</p>
      </div>
    )
  }

  const expected = failed?.failure.code === 'no_model' || failed?.failure.code === 'stopped'

  const submit = (event?: FormEvent): void => {
    event?.preventDefault()
    const question = draft.trim()
    if (question === '' || space.archived) return
    setDraft('')
    if (asking) {
      props.onSteer(question)
      return
    }
    props.onAsk(question, false, images, editTurn)
    setImages([])
    setEditTurn(undefined)
  }

  const queue = (): void => {
    const question = draft.trim()
    if (question === '' || space.archived) return
    setDraft('')
    props.onFollowUp(question)
  }

  const addImages = (files: FileList | null): void => {
    if (files === null) return
    const room = 4 - images.length
    if (room <= 0) return
    void Promise.all(
      [...files]
        .filter((file) => file.type.startsWith('image/') && file.size <= 4 * 1024 * 1024)
        .slice(0, room)
        .map((file) => imageOf(file)),
    ).then((added) => setImages((held) => [...held, ...added]))
  }

  const own = turns.filter((turn) => turn.inherited !== true)
  const lastLearner = own.findLast((turn) => turn.speaker === 'learner')
  const skillItems: readonly PickerItem[] = props.agent.skills.map((skill) => ({
    id: skill.id,
    label: skill.title,
    ...(skill.enabled ? { note: '已启用' } : {}),
  }))
  const commandItems: readonly PickerItem[] = [
    ...(lastLearner === undefined || asking || props.rewound !== undefined
      ? []
      : [
          {
            id: 'rewind',
            label: '回到上一轮',
            note: 'rewind',
            run: () => props.onRewind(lastLearner.id),
          },
          {
            id: 'fork',
            label: '从上一轮分叉',
            note: 'fork',
            run: () => props.onForkAt(lastLearner.id),
          },
        ]),
    { id: 'materials', label: '上传材料', note: 'material', run: props.onMaterials },
  ]
  const canRewind = !asking && props.rewound === undefined
  const shown = (turn: Turn) => {
    const here = props.branches.filter((branch) => branch.parent?.turn === turn.id)
    const onRewind = canRewind ? () => props.onRewind(turn.id) : undefined
    return (
      <>
        {turn.speaker === 'learner' ? (
          <LearnerTurn
            key={turn.id}
            turn={turn}
            thread={props.thread}
            {...(onRewind === undefined ? {} : { onRewind })}
          />
        ) : (
          <AgentTurn
            key={turn.id}
            turn={turn}
            onCite={props.onCite}
            onCandidates={props.onCandidates}
            {...(onRewind === undefined ? {} : { onRewind })}
          />
        )}
        {here.map((branch) => (
          <button
            key={branch.id}
            type="button"
            className="conversation-branch-hint"
            aria-label={`进入分支《${branch.title}》`}
            onClick={() => props.onOpenThread(branch.id)}
          >
            <BranchIcon state={branchState(branch)} size={14} />
            {branch.title}
          </button>
        ))}
      </>
    )
  }

  return (
    <>
      <div className="page conversation-page" {...swipe}>
        <h2 className="space-title">{space.name}</h2>
        {props.branchOf !== undefined && (
          <button
            type="button"
            className="branch-back"
            aria-label={`回到《${props.branchOf.title}》的分叉处`}
            onClick={() => props.onForkPoint(props.branchOf?.parent ?? { thread: '', turn: '' })}
          >
            <BranchIcon state="parent" size={14} />
            {props.branchOf.title}
          </button>
        )}
        {props.rewound !== undefined && (
          <button type="button" className="ui-button turn-restore" onClick={props.onRestore}>
            恢复后续对话
          </button>
        )}
        {loading && (
          <p className="working" role="status">
            正在打开…
          </p>
        )}
        {!loading && turns.length === 0 && (
          <p className="hint page-hint">
            {props.hasMaterial ? (
              '就材料提一个问题。回答里的每句话都会标明它从哪来。'
            ) : (
              <>
                先上传一份材料，再就它提问。{' '}
                <button type="button" className="link" onClick={props.onMaterials}>
                  去上传材料
                </button>
              </>
            )}
          </p>
        )}
        {turns.length > 0 && props.extract}
        <Suspense fallback={OPENING}>{own.map(shown)}</Suspense>
        {pendingText === '' && (
          <p className="working" role="status">
            {props.pendingTool === undefined ? '正在回答…' : `正在调用 ${props.pendingTool}`}
          </p>
        )}
        {pendingText !== undefined && pendingText !== '' && (
          <div
            className="pending-answer"
            role="status"
            aria-live="polite"
            aria-atomic="false"
            aria-busy="true"
          >
            <Suspense fallback={<p>{pendingText}</p>}>
              <MarkdownPreview text={pendingText} />
            </Suspense>
          </div>
        )}
        {failed !== undefined && (
          // No model set, or an answer the person stopped, is expected: it reads as a note, not in red.
          <div className="failed" data-expected={expected} role={expected ? 'status' : 'alert'}>
            <p>{failed.failure.message}你的问题已保留。</p>
            {failed.failure.code === 'material_elsewhere' && (
              <button type="button" onClick={props.onAllMaterials}>
                去所有材料
              </button>
            )}
            {failed.failure.code === 'no_model' && (
              <button type="button" onClick={props.onModel}>
                设置模型
              </button>
            )}
            {failed.failure.retryable && (
              <button type="button" onClick={() => props.onAsk(failed.question, true)}>
                重试
              </button>
            )}
          </div>
        )}
        {failed?.passages !== undefined && (
          <Suspense fallback={null}>
            <Passages passages={failed.passages} onCite={props.onCite} />
          </Suspense>
        )}
        <div ref={end} />
      </div>
      <div className="composer-wrap">
        {editTurn !== undefined && (
          <p className="edit-notice">
            编辑并重发：这句话会从上一轮分叉，原文保留在旧线上。
            <button type="button" className="link" onClick={() => setEditTurn(undefined)}>
              取消
            </button>
          </p>
        )}
        {images.length > 0 && (
          <ul className="composer-images" aria-label="附带的图片">
            {images.map((image, index) => (
              <li key={`${image.mimeType}-${index}`}>
                <img src={`data:${image.mimeType};base64,${image.data}`} alt="" />
                <button
                  type="button"
                  className="ui-icon-button"
                  aria-label={`移除第 ${index + 1} 张图片`}
                  onClick={() => setImages((held) => held.filter((_, at) => at !== index))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <ComposerMenu
          value={draft}
          caret={caret}
          skills={skillItems}
          references={props.references}
          commands={commandItems}
          onActive={setMenuActive}
          onPick={(text, item) => {
            if (item.run !== undefined) {
              setDraft('')
              setCaret(0)
              item.run()
              return
            }
            setDraft(text)
            setCaret(text.length)
            composer.current?.focus()
          }}
        />
        <form className="composer" onSubmit={submit}>
          <input
            ref={picker}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              addImages(event.target.files)
              event.target.value = ''
            }}
          />
          <button
            type="button"
            className="ui-icon-button composer-attach"
            aria-label="添加图片"
            title="添加图片"
            disabled={space.archived || asking || images.length >= 4}
            onClick={() => picker.current?.click()}
          >
            ▧
          </button>
          <textarea
            ref={composer}
            className="ui-textarea"
            aria-label="你的问题"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={menuActive !== undefined}
            aria-controls={menuActive === undefined ? undefined : 'composer-menu'}
            aria-activedescendant={menuActive}
            placeholder={space.archived ? '这个空间已归档' : '问一个问题。# 技能，@ 引用，/ 命令'}
            rows={1}
            value={draft}
            disabled={space.archived}
            onChange={(event) => {
              setDraft(event.target.value)
              setCaret(event.target.selectionStart)
            }}
            onClick={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyUp={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setDraft((held) => held.replace(/[#@/][^\s#@/]*$/u, ''))
                return
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                submit()
              }
            }}
          />
          {asking && (
            <button
              type="button"
              className="ui-button"
              disabled={props.onStop === undefined}
              onClick={props.onStop}
            >
              停止
            </button>
          )}
          {asking && (
            <button
              type="button"
              className="ui-button"
              disabled={draft.trim() === '' || space.archived}
              onClick={queue}
            >
              答完再问
            </button>
          )}
          <button
            type="submit"
            className="ui-button"
            data-variant="primary"
            disabled={draft.trim() === '' || space.archived}
          >
            {asking ? '插话' : '提问'}
          </button>
        </form>
      </div>
    </>
  )
}

const PAGE_NAMES: Partial<Record<Place['kind'], string>> = {
  home: '首页',
  space: '概览',
  materials: '材料',
  review: '待确认',
  understanding: '我的理解',
  new: '新对话',
  connect: '接入 Agent',
  model: '模型',
  conversations: '所有对话',
  'all-materials': '所有材料',
  unfiled: '未分类待确认',
  'agent-sessions': 'Agent 会话记录',
  commons: '公开成果',
}

/** Where the page is, as the title bar says it: the space, then the page or the conversation open in it. */
function crumbsOf(
  place: Place,
  names: {
    readonly space: string | undefined
    readonly thread: string | undefined
    readonly plan: string | undefined
  },
): readonly string[] {
  const page =
    place.kind === 'thread'
      ? (names.thread ?? '对话')
      : place.kind === 'plan'
        ? (names.plan ?? '学习计划')
        : PAGE_NAMES[place.kind]
  const inSpace = 'space' in place && names.space !== undefined
  return [inSpace ? names.space : undefined, page].filter(
    (crumb): crumb is string => crumb !== undefined,
  )
}

/**
 * The hairline between two panes, dragged to resize the one beside it: the sidebar from its right edge, the right
 * pane from its left edge. The arrow keys move it too, and a double click puts it back.
 */
function Resizer(props: {
  edge: 'shelf' | 'right'
  label: string
  width: number
  min: number
  max: number
  fallback: number
  onWidth: (width: number) => void
}) {
  const { edge, width, min, max, onWidth } = props
  const clamp = (value: number): number => Math.round(Math.min(max, Math.max(min, value)))
  const drag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const handle = event.currentTarget
    const from = event.clientX
    handle.setPointerCapture(event.pointerId)
    document.body.dataset['resizing'] = 'true'
    const move = (moved: PointerEvent): void => {
      const delta = moved.clientX - from
      onWidth(clamp(edge === 'shelf' ? width + delta : width - delta))
    }
    const stop = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', stop)
      handle.removeEventListener('pointercancel', stop)
      delete document.body.dataset['resizing']
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', stop)
    handle.addEventListener('pointercancel', stop)
  }
  const nudge = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 48 : 16
    const grow = edge === 'shelf' ? 'ArrowRight' : 'ArrowLeft'
    const shrink = edge === 'shelf' ? 'ArrowLeft' : 'ArrowRight'
    if (event.key === grow) onWidth(clamp(width + step))
    else if (event.key === shrink) onWidth(clamp(width - step))
    else return
    event.preventDefault()
  }
  return (
    <div
      className={`resizer resizer-${edge}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={drag}
      onKeyDown={nudge}
      onDoubleClick={() => onWidth(props.fallback)}
    />
  )
}

/** A window with one side column marked: the sidebar toggle of a desktop client. */
function PanelGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6 2.5v11" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

/** A folder, open for the space on show. */
function FolderGlyph({ open }: { open: boolean }) {
  return (
    <svg
      className="folder"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="none"
    >
      <path
        d={
          open
            ? 'M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5H13c.7 0 1.2.5 1.2 1.2v.8H4.3L2.4 12.8H1.8z M4.3 6.5h10.5l-1.9 6.3H2.4z'
            : 'M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5H13c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z'
        }
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Two sheets, one solid and one dashed: what is held, and what waits above it. */
function LayerGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none">
      <rect
        x="2.5"
        y="7.5"
        width="11"
        height="6"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <rect
        x="2.5"
        y="2.5"
        width="11"
        height="6"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeDasharray="2 1.6"
      />
    </svg>
  )
}

/** The side column holds one thing: the source text a citation or a material name opened. */
function Side(props: {
  source: SourceRequest | undefined
  space: string | undefined
  materialsRevision: number
  onOpen: (material: string) => void
  onKept: () => void
  onClose: () => void
}) {
  return (
    <aside className="side" aria-label="原文">
      <div className="side-head">
        <span>原文</span>
        {props.source !== undefined && (
          <button type="button" className="tool" onClick={props.onClose}>
            关上原文
          </button>
        )}
      </div>
      <div className="side-body">
        {props.source === undefined ? (
          <p className="hint">点回答里的角标，或左边的材料名，原文会在这里打开。</p>
        ) : (
          <Suspense
            fallback={
              <p className="working" role="status">
                正在打开原文…
              </p>
            }
          >
            <SourceView
              request={props.source}
              {...(props.space === undefined ? {} : { space: props.space })}
              materialsRevision={props.materialsRevision}
              onOpen={props.onOpen}
              onKept={props.onKept}
            />
          </Suspense>
        )}
      </div>
    </aside>
  )
}
