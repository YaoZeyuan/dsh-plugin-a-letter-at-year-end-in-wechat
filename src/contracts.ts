/** Local data supplied by the account owner. Never part of a page response. */
export interface Source {
  account: string
  databasePath: string
  manifestPath?: string
}

export interface ReadSource extends Source {
  manifestBytes?: Uint8Array
}

export interface AccountSummary {
  id: string
  account: string
  label: string
  avatarUrl?: string
}

export type AccountProfile = Pick<AccountSummary, 'label' | 'avatarUrl'>

export interface StoredSource extends Source, AccountSummary {}

/** Milliseconds since the Unix epoch, with an exclusive end. */
export interface AnnualBounds {
  start: number
  end: number
}

export interface RankGroup {
  id: string
  name: string
  kind: 'private' | 'group'
  count: number
}

export interface RankProgress {
  checked: number
  total: number
}

export interface ExportProgress {
  stage: 'planning' | 'writing'
  checked: number
  total?: number
  session?: string
  step?: string
  current?: number
  currentTotal?: number
}

/** Only batches with unread fragments, numbered from 1 in the original reading plan. */
export interface ReadingGaps {
  batches: number[]
  fragments: number
  timeoutFragments?: number
  characters: number
  total: number
}

export interface LetterProgress {
  gaps?: ReadingGaps
  stage: 'reading' | 'researching' | 'merging' | 'writing' | 'reviewing' | 'rendering'
  checked: number
  total: number
  active?: number
  round?: number
}

/** Local checkpoint after annual selection. Older tasks may have source passages. */
export interface MaterialReview {
  id: string
  notes: string[]
  evidence: Record<string, string>
  selection?: string
}

export interface LetterInput {
  directory: string
  notesDirectory?: string
  savedMaterials?: MaterialReview
  onMaterials?: (materials: MaterialReview) => Promise<void>
  recipient?: string
  dateRange?: string
  signal?: AbortSignal
  onProgress?: (snapshot: LetterProgress) => void
}

export interface LetterConversation {
  available?(): boolean
  create(directory: string): Promise<string>
  send(sessionId: string, requestId: string, prompt: string, signal?: AbortSignal): Promise<void>
}

export interface RankJob {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  start: string
  end: string
  progress: RankProgress
  groups: RankGroup[]
  error?: string
}

export interface QuickLetterSummary {
  gaps?: ReadingGaps
  status: 'writing' | 'completed' | 'failed' | 'cancelled'
  reviewId?: string
  stage?: LetterProgress['stage']
  progress?: { checked: number; total?: number; active?: number; round?: number }
  error?: string
  hasLetter: boolean
}

export interface TaskSummary {
  id: string
  title: string
  mode?: 'quick' | 'free'
  archiveId?: string
  groupCount?: number
  status: 'exporting' | 'ready' | 'writing' | 'submitted' | 'completed' | 'failed' | 'cancelled'
  stage?: ExportProgress['stage'] | LetterProgress['stage']
  progress?: { checked: number; total?: number }
  error?: string
  hasMaterials: boolean
  hasLetter: boolean
  sessionId?: string
  quick?: QuickLetterSummary
  createdAt: string
}

export interface Task extends TaskSummary {
  sourceId: string
  /** Binds the reviewed file to this task, including across restarts. */
  reviewDigest?: string
  /** Snapshot for local downloads, including when no account is logged in. */
  recipient?: string
  handoff?: { sessionId: string; requestId: string; accepted: boolean }
}

export interface LetterState {
  running: boolean
  startSupported: boolean
  accountStatus?: 'inactive' | 'missing' | 'unknown' | 'active'
  sources: AccountSummary[]
  selectedId?: string
  verified?: Pick<AccountSummary, 'id' | 'label'>
  validating: boolean
  rank?: RankJob
  tasks: TaskSummary[]
  savedLetters: TaskSummary[]
  quickAvailable?: boolean
  quickUnavailableReason?: string
  handoffAvailable: boolean
  hasFont?: boolean
  prepareFileRequired?: true
  /** Safe explanation shown when automatic key retrieval needs the manual manifest fallback. */
  prepareNotice?: string
}
