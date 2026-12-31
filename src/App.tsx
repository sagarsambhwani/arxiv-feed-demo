import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FeedQueue } from './components/FeedQueue';
import { UndoIcon } from './components/Icons';
import { LiveAnnouncer } from './components/LiveAnnouncer';
import { PaperAssistant } from './components/PaperAssistant';
import { PaperReader } from './components/PaperReader';
import { PreferencesDialog } from './components/PreferencesDialog';
import { Sidebar } from './components/Sidebar';
import { SystemsDialog } from './components/SystemsDialog';
import { INITIAL_CHATS, INITIAL_PAPERS } from './data/papers';
import { useOfflineStatus } from './hooks/useOfflineStatus';
import { useQuota } from './hooks/useQuota';
import {
  ApiError,
  askPaperAssistant,
  deleteSavedQaItem,
  fetchRemotePapers,
  fetchSavedQa,
  generatePaperFlashcard,
  hasRemoteBackend,
  saveQaItem,
  saveUserPreferences,
  sendPaperFeedback,
  submitTrustFeedback,
} from './services/paperAssistant';
import type {
  ChatMessage,
  ContentTab,
  FeedFilter,
  FeedbackOrInteractionAction,
  GroundingReport,
  Paper,
  PaperFlashcard,
  SavedQaItem,
  ThemeMode,
  UserPreferences,
  UserProfile,
} from './types/paper';
import { USER_PROFILES } from './types/paper';
import { loadChatsFromStorage, saveChatsToStorage } from './utils/chatStorage';

const MOBILE_BREAKPOINT = '(max-width: 1080px)';

const GLOBAL_KEYS = {
  profile: 'arxiv-feed:active-profile:v1',
  theme: 'arxiv-feed:theme:v1',
  flashcards: 'arxiv-feed:flashcards:v1',
} as const;

function profileKey(profileId: string, name: 'starred' | 'skipped' | 'chats' | 'prefs'): string {
  return `arxiv-feed:${profileId}:${name}:v1`;
}

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function getInitialIsMobile(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_BREAKPOINT).matches;
}

function loadInitialProfileId(): string {
  try {
    const saved = window.localStorage.getItem(GLOBAL_KEYS.profile);
    if (saved && USER_PROFILES.some((p) => p.id === saved)) return saved;
  } catch {
    // Ignore storage errors
  }
  return USER_PROFILES[0].id;
}

function getTodayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function viewedSessionKey(profileId: string, dateUtc: string): string {
  return `arxiv-feed:viewed:${profileId}:${dateUtc}`;
}

function loadViewedSetForToday(profileId: string): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(viewedSessionKey(profileId, getTodayUtc()));
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return new Set(parsed);
    }
  } catch {
    // Ignore storage errors
  }
  return new Set();
}

function saveViewedSetForToday(profileId: string, ids: Set<string>): void {
  try {
    window.sessionStorage.setItem(
      viewedSessionKey(profileId, getTodayUtc()),
      JSON.stringify([...ids]),
    );
  } catch {
    // Ignore storage errors
  }
}

function loadStoredThemeOverride(): ThemeMode | null {
  try {
    const saved = window.localStorage.getItem(GLOBAL_KEYS.theme);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage errors
  }
  return null;
}

function getSystemTheme(): ThemeMode {
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    return 'dark';
  }
  return 'light';
}

function loadInitialTheme(): ThemeMode {
  return loadStoredThemeOverride() ?? getSystemTheme();
}

function loadIdSet(key: string, fallback: string[] = []): Set<string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set(fallback);
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return new Set(parsed);
    }
  } catch {
    // Ignore storage errors
  }
  return new Set(fallback);
}

function loadChatsForProfile(profileId: string): Record<string, ChatMessage[]> {
  return loadChatsFromStorage(profileId, hasRemoteBackend ? {} : INITIAL_CHATS);
}

function loadPrefsForProfile(profileId: string): UserPreferences {
  try {
    const raw = window.localStorage.getItem(profileKey(profileId, 'prefs'));
    if (!raw) return { categories: [], keywords: [] };
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return {
      categories: Array.isArray(parsed.categories)
        ? parsed.categories.filter((c): c is string => typeof c === 'string')
        : [],
      keywords: Array.isArray(parsed.keywords)
        ? parsed.keywords.filter((k): k is string => typeof k === 'string')
        : [],
    };
  } catch {
    return { categories: [], keywords: [] };
  }
}

function loadFlashcards(): Record<string, PaperFlashcard> {
  try {
    const raw = window.localStorage.getItem(GLOBAL_KEYS.flashcards);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, PaperFlashcard>;
    }
  } catch {
    // Ignore storage errors
  }
  return {};
}

function rankDemoPapers(papers: Paper[], prefs: UserPreferences): Paper[] {
  const catSet = new Set(prefs.categories);
  const kws = prefs.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  if (catSet.size === 0 && kws.length === 0) return papers;

  return papers
    .map((paper, index) => {
      let boost = 0;
      const paperCats = paper.categories && paper.categories.length > 0 ? paper.categories : [paper.category];
      if (paperCats.some((c) => catSet.has(c))) boost += 25;
      const titleLower = paper.title.toLowerCase();
      const absLower = paper.abstract.join(' ').toLowerCase();
      for (const kw of kws) {
        if (titleLower.includes(kw)) boost += 15;
        else if (absLower.includes(kw)) boost += 8;
      }
      return { paper, boost, index };
    })
    .sort((a, b) => (b.boost !== a.boost ? b.boost - a.boost : a.index - b.index))
    .map(({ paper }) => paper);
}

interface UndoToastState {
  paperId: string;
  title: string;
  prevActiveId: string | null;
}

export function App() {
  const isNetworkOffline = useOfflineStatus();
  const prevOfflineRef = useRef<boolean>(isNetworkOffline);
  const {
    quota,
    effectiveRemaining,
    isDepleted: isQuotaDepleted,
    isWarning: isQuotaWarning,
    resetsIn,
    updateQuota,
    resetQuota,
  } = useQuota();

  const [isMobile, setIsMobile] = useState<boolean>(getInitialIsMobile);
  const [hasThemeOverride, setHasThemeOverride] = useState<boolean>(
    () => loadStoredThemeOverride() !== null,
  );
  const [theme, setTheme] = useState<ThemeMode>(loadInitialTheme);
  const [activeProfileId, setActiveProfileId] = useState<string>(loadInitialProfileId);
  const [announcement, setAnnouncement] = useState<{ text: string; id: number }>({
    text: '',
    id: 0,
  });

  const announce = useCallback((text: string) => {
    setAnnouncement((prev) => ({ text, id: prev.id + 1 }));
  }, []);

  const profile: UserProfile = useMemo(
    () => USER_PROFILES.find((p) => p.id === activeProfileId) ?? USER_PROFILES[0],
    [activeProfileId],
  );

  const [papers, setPapers] = useState<Paper[]>(() => (hasRemoteBackend ? [] : INITIAL_PAPERS));
  const [favoritePapers, setFavoritePapers] = useState<Paper[] | null>(null);
  const [isLoadingPapers, setIsLoadingPapers] = useState<boolean>(hasRemoteBackend);
  const [isReranking, setIsReranking] = useState<boolean>(false);
  const [isOfflineSample, setIsOfflineSample] = useState<boolean>(false);

  const [filter, setFilter] = useState<FeedFilter>('feed');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [contentTab, setContentTab] = useState<ContentTab>('abstract');
  const [activePaperId, setActivePaperId] = useState<string | null>(() =>
    hasRemoteBackend ? null : (INITIAL_PAPERS[0]?.id ?? null),
  );

  const [starredIds, setStarredIds] = useState<Set<string>>(() =>
    loadIdSet(profileKey(activeProfileId, 'starred')),
  );
  const [skippedIds, setSkippedIds] = useState<Set<string>>(() =>
    loadIdSet(profileKey(activeProfileId, 'skipped')),
  );
  const [preferences, setPreferences] = useState<UserPreferences>(() =>
    loadPrefsForProfile(activeProfileId),
  );
  const [reviewedToday, setReviewedToday] = useState<number>(0);
  const [pendingRerank, setPendingRerank] = useState<boolean>(false);
  const [isSavingPrefs, setIsSavingPrefs] = useState<boolean>(false);
  const [prefsSaveError, setPrefsSaveError] = useState<string | null>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(getInitialIsMobile);
  const [assistantOpen, setAssistantOpen] = useState<boolean>(() => !getInitialIsMobile());
  const [assistantExpanded, setAssistantExpanded] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [prefsOpen, setPrefsOpen] = useState<boolean>(false);
  const [systemsOpen, setSystemsOpen] = useState<boolean>(false);
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);

  const [chatsByPaper, setChatsByPaper] = useState<Record<string, ChatMessage[]>>(() =>
    loadChatsForProfile(activeProfileId),
  );
  const [flashcardsByPaper, setFlashcardsByPaper] =
    useState<Record<string, PaperFlashcard>>(loadFlashcards);
  const [flashcardGroundingByPaper, setFlashcardGroundingByPaper] = useState<
    Record<string, GroundingReport>
  >({});
  const [savedQa, setSavedQa] = useState<SavedQaItem[]>([]);
  const [loadingPaperIds, setLoadingPaperIds] = useState<Set<string>>(() => new Set());
  const [flashcardLoadingIds, setFlashcardLoadingIds] = useState<Set<string>>(() => new Set());
  const [flashcardErrors, setFlashcardErrors] = useState<Record<string, string>>({});

  const viewedSentRef = useRef<Set<string>>(loadViewedSetForToday(activeProfileId));
  const viewedDateRef = useRef<string>(getTodayUtc());
  const chatControllersRef = useRef<Map<string, AbortController>>(new Map());
  const inFlightQuestionRef = useRef<Map<string, string>>(new Map());
  const flashcardControllersRef = useRef<Map<string, AbortController>>(new Map());
  const threadGenRef = useRef<Map<string, number>>(new Map());
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const collapseSidebarRef = useRef<HTMLButtonElement>(null);
  const expandSidebarRef = useRef<HTMLButtonElement>(null);
  const closeAssistantRef = useRef<HTMLButtonElement>(null);
  const openAssistantRef = useRef<HTMLButtonElement>(null);
  const openAssistantMobileRef = useRef<HTMLButtonElement>(null);
  const lastAssistantOpenerRef = useRef<'desktop' | 'mobileTop' | 'mobileBottom'>('desktop');
  const assistantInputRef = useRef<HTMLTextAreaElement>(null);
  const pendingFocusRef = useRef<
    'expandSidebar' | 'collapseSidebar' | 'openAssistant' | 'closeAssistant' | 'focusInput' | null
  >(null);

  // Sync theme attribute to <html> and persist only explicit user overrides
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    if (hasThemeOverride) {
      try {
        window.localStorage.setItem(GLOBAL_KEYS.theme, theme);
      } catch {
        // Ignore storage errors
      }
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#141416' : '#1e1e1e');
    }
  }, [theme, hasThemeOverride]);

  // Follow system prefers-color-scheme live when user has not overridden theme
  useEffect(() => {
    if (hasThemeOverride || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => {
      setTheme(event.matches ? 'dark' : 'light');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [hasThemeOverride]);

  // Persist active profile choice
  useEffect(() => {
    try {
      window.localStorage.setItem(GLOBAL_KEYS.profile, activeProfileId);
    } catch {
      // Ignore storage errors
    }
  }, [activeProfileId]);

  // Sync mobile viewport state cleanly
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_BREAKPOINT);
    const onChange = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches);
      if (event.matches) {
        setSidebarCollapsed(true);
        setAssistantOpen(false);
      } else {
        setSidebarCollapsed(false);
        setAssistantOpen(true);
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const mergeRemoteFlashcards = useCallback((remotePapers: Paper[]) => {
    const preCached: Record<string, PaperFlashcard> = {};
    const preGrounding: Record<string, GroundingReport> = {};
    for (const p of remotePapers) {
      if (p.flashcard) preCached[p.id] = p.flashcard;
      if (p.flashcardGrounding) preGrounding[p.id] = p.flashcardGrounding;
    }
    if (Object.keys(preCached).length > 0) {
      setFlashcardsByPaper((prev) => ({ ...prev, ...preCached }));
    }
    if (Object.keys(preGrounding).length > 0) {
      setFlashcardGroundingByPaper((prev) => ({ ...prev, ...preGrounding }));
    }
  }, []);

  const loadFeedForProfile = useCallback(
    async (
      profileId: string,
      options?: { keepActive?: boolean; isReranking?: boolean; signal?: AbortSignal },
    ) => {
      if (!hasRemoteBackend) {
        const storedPrefs = loadPrefsForProfile(profileId);
        setPapers(rankDemoPapers(INITIAL_PAPERS, storedPrefs));
        setIsOfflineSample(false);
        setIsLoadingPapers(false);
        setIsReranking(false);
        return;
      }

      if (options?.isReranking) {
        setIsReranking(true);
      } else {
        setIsLoadingPapers(true);
      }

      try {
        const res = await fetchRemotePapers('all', {
          clientId: profileId,
          signal: options?.signal,
        });
        if (!res || options?.signal?.aborted) return;

        setPapers(res.papers);
        setIsOfflineSample(false);
        setPreferences(res.preferences);
        setStarredIds(new Set(res.starredIds));
        setSkippedIds(new Set(res.skippedIds));
        setReviewedToday(res.reviewedToday);
        setPendingRerank(false);
        updateQuota(res.quota);
        mergeRemoteFlashcards(res.papers);

        setActivePaperId((current) => {
          if (options?.keepActive && current && res.papers.some((p) => p.id === current)) {
            return current;
          }
          const firstNonSkipped = res.papers.find((p) => !res.skippedIds.includes(p.id));
          return firstNonSkipped?.id ?? res.papers[0]?.id ?? null;
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!options?.isReranking) {
          setPapers(INITIAL_PAPERS);
          setIsOfflineSample(true);
          setActivePaperId((current) => current ?? INITIAL_PAPERS[0]?.id ?? null);
        } else {
          setIsOfflineSample(true);
          announce('Unable to re-rank feed right now. Keeping current order.');
        }
      } finally {
        if (!options?.signal?.aborted) {
          if (options?.isReranking) setIsReranking(false);
          else setIsLoadingPapers(false);
        }
      }
    },
    [mergeRemoteFlashcards, announce],
  );

  // Load live ranked feed & saved Q&A bookmarks whenever active profile changes
  useEffect(() => {
    const controller = new AbortController();
    viewedDateRef.current = getTodayUtc();
    viewedSentRef.current = loadViewedSetForToday(activeProfileId);
    void loadFeedForProfile(activeProfileId, { signal: controller.signal });
    if (hasRemoteBackend) {
      void fetchSavedQa(activeProfileId)
        .then((items) => {
          if (!controller.signal.aborted) setSavedQa(items);
        })
        .catch(() => {});
    } else {
      setSavedQa([]);
    }
    return () => controller.abort();
  }, [activeProfileId, loadFeedForProfile]);

  // Auto-re-fetch when transitioning from offline -> online
  useEffect(() => {
    const wasOffline = prevOfflineRef.current;
    prevOfflineRef.current = isNetworkOffline;
    if (wasOffline && !isNetworkOffline && hasRemoteBackend) {
      announce('Back online. Refreshing feed…');
      void loadFeedForProfile(activeProfileId, { keepActive: true, isReranking: papers.length > 0 });
    }
  }, [isNetworkOffline, activeProfileId, loadFeedForProfile, papers.length, announce]);

  // Fetch ALL Favorites from D1 (bypasses 100-paper recency cap!)
  useEffect(() => {
    if (!hasRemoteBackend || filter !== 'favorites') {
      setFavoritePapers(null);
      return;
    }
    const controller = new AbortController();
    fetchRemotePapers('all', {
      clientId: activeProfileId,
      favoritesOnly: true,
      signal: controller.signal,
    })
      .then((res) => {
        if (!res || controller.signal.aborted) return;
        setFavoritePapers(res.papers);
        mergeRemoteFlashcards(res.papers);
      })
      .catch(() => {
        // Fallback to filtering local loaded papers
        setFavoritePapers(null);
      });
    return () => controller.abort();
  }, [activeProfileId, filter, mergeRemoteFlashcards]);

  // Persist per-profile client state
  useEffect(() => {
    try {
      window.localStorage.setItem(
        profileKey(activeProfileId, 'starred'),
        JSON.stringify([...starredIds]),
      );
    } catch {
      // Ignore quota/access errors
    }
  }, [activeProfileId, starredIds]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        profileKey(activeProfileId, 'skipped'),
        JSON.stringify([...skippedIds]),
      );
    } catch {
      // Ignore quota/access errors
    }
  }, [activeProfileId, skippedIds]);

  useEffect(() => {
    saveChatsToStorage(activeProfileId, chatsByPaper);
  }, [activeProfileId, chatsByPaper]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        profileKey(activeProfileId, 'prefs'),
        JSON.stringify(preferences),
      );
    } catch {
      // Ignore quota/access errors
    }
  }, [activeProfileId, preferences]);

  useEffect(() => {
    try {
      window.localStorage.setItem(GLOBAL_KEYS.flashcards, JSON.stringify(flashcardsByPaper));
    } catch {
      // Ignore quota/access errors
    }
  }, [flashcardsByPaper]);

  // Cleanup timers and in-flight requests on unmount
  useEffect(() => {
    const chatControllers = chatControllersRef.current;
    const fcControllers = flashcardControllersRef.current;
    return () => {
      for (const c of chatControllers.values()) c.abort();
      for (const c of fcControllers.values()) c.abort();
      chatControllers.clear();
      fcControllers.clear();
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  // Restore focus when sidebar or assistant toggles mount/unmount
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;

    if (target === 'expandSidebar') expandSidebarRef.current?.focus();
    else if (target === 'collapseSidebar') collapseSidebarRef.current?.focus();
    else if (target === 'openAssistant') {
      const openerRef =
        lastAssistantOpenerRef.current === 'mobileBottom'
          ? openAssistantMobileRef.current
          : openAssistantRef.current;
      (openerRef ?? openAssistantRef.current ?? openAssistantMobileRef.current)?.focus();
    } else if (target === 'closeAssistant') {
      closeAssistantRef.current?.focus();
    } else if (target === 'focusInput') {
      assistantInputRef.current?.focus();
    }
  }, [sidebarCollapsed, assistantOpen]);

  const sourcePool = useMemo(() => {
    if (filter === 'favorites') {
      if (favoritePapers) return favoritePapers;
      return papers.filter((p) => starredIds.has(p.id));
    }
    return papers;
  }, [filter, favoritePapers, papers, starredIds]);

  const categories = useMemo(() => {
    return Array.from(new Set(papers.map((p) => p.category)));
  }, [papers]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of papers) counts[p.category] = (counts[p.category] ?? 0) + 1;
    return counts;
  }, [papers]);

  const visiblePapers = useMemo(() => {
    return sourcePool.filter((paper) => {
      if (filter === 'feed' && skippedIds.has(paper.id) && !starredIds.has(paper.id)) {
        return false;
      }
      if (selectedCategory !== 'all' && paper.category !== selectedCategory) return false;
      return true;
    });
  }, [sourcePool, filter, skippedIds, starredIds, selectedCategory]);

  const activeIndex = useMemo(() => {
    if (visiblePapers.length === 0) return -1;
    const found = activePaperId ? visiblePapers.findIndex((p) => p.id === activePaperId) : -1;
    return found >= 0 ? found : 0;
  }, [visiblePapers, activePaperId]);

  const activePaper = activeIndex >= 0 ? visiblePapers[activeIndex] : null;

  // Record implicit view signal once per paper per profile per UTC day (persisted in sessionStorage)
  useEffect(() => {
    if (!hasRemoteBackend || !activePaper || isLoadingPapers || isOfflineSample) return;
    const todayUtc = getTodayUtc();
    if (viewedDateRef.current !== todayUtc) {
      viewedDateRef.current = todayUtc;
      viewedSentRef.current = loadViewedSetForToday(activeProfileId);
    }
    const key = `${activeProfileId}:${activePaper.id}`;
    if (viewedSentRef.current.has(key)) return;
    viewedSentRef.current.add(key);
    saveViewedSetForToday(activeProfileId, viewedSentRef.current);
    setReviewedToday((prev) => prev + 1);
    void sendPaperFeedback(activeProfileId, activePaper.id, 'view', true).catch(() => {
      // Non-blocking telemetry
    });
  }, [activeProfileId, activePaper, isLoadingPapers, isOfflineSample]);

  const ensureFlashcard = useCallback(
    async (paper: Paper) => {
      const paperId = paper.id;
      if (flashcardsByPaper[paperId] || flashcardControllersRef.current.has(paperId)) {
        return;
      }

      const controller = new AbortController();
      flashcardControllersRef.current.set(paperId, controller);

      setFlashcardErrors((prev) => {
        if (!prev[paperId]) return prev;
        const next = { ...prev };
        delete next[paperId];
        return next;
      });
      setFlashcardLoadingIds((prev) => {
        const next = new Set(prev);
        next.add(paperId);
        return next;
      });

      try {
        const result = await generatePaperFlashcard(paper, {
          clientId: activeProfileId,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setFlashcardsByPaper((prev) => ({ ...prev, [paperId]: result.flashcard }));
        if (result.grounding) {
          setFlashcardGroundingByPaper((prev) => ({ ...prev, [paperId]: result.grounding! }));
        }
        updateQuota(result.quota);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (error instanceof ApiError && error.quota) updateQuota(error.quota);
        setFlashcardErrors((prev) => ({
          ...prev,
          [paperId]:
            error instanceof Error ? error.message : 'Unable to generate flashcard right now.',
        }));
      } finally {
        if (flashcardControllersRef.current.get(paperId) === controller) {
          flashcardControllersRef.current.delete(paperId);
        }
        setFlashcardLoadingIds((prev) => {
          if (!prev.has(paperId)) return prev;
          const next = new Set(prev);
          next.delete(paperId);
          return next;
        });
      }
    },
    [flashcardsByPaper, activeProfileId, updateQuota],
  );

  const handleTrustFeedback = useCallback(
    (
      paperId: string,
      targetType: 'flashcard' | 'chat',
      rating: 1 | -1,
      reason?: string,
      snippet?: string,
    ) => {
      if (!hasRemoteBackend || isOfflineSample) return;
      void submitTrustFeedback({
        clientId: activeProfileId,
        paperId,
        targetType,
        rating,
        reason,
        snippet,
      }).catch(() => {});
    },
    [activeProfileId, isOfflineSample],
  );

  const handleSaveQa = useCallback(
    (question: string, answer: string, source?: string | null) => {
      if (!activePaper) return;
      const paperId = activePaper.id;
      const paperTitle = activePaper.title;
      const arxivId = activePaper.arxivId;
      void saveQaItem({ clientId: activeProfileId, paperId, question, answer, source })
        .then((res) => {
          const item: SavedQaItem = {
            id: res?.id ?? createId('sqa'),
            paperId,
            paperTitle,
            arxivId,
            question,
            answer,
            source: source ?? null,
            createdAt: res?.createdAt ?? new Date().toISOString(),
          };
          setSavedQa((prev) => [item, ...prev]);
          announce('Saved Q&A bookmark');
        })
        .catch(() => {});
    },
    [activePaper, activeProfileId, announce],
  );

  const handleDeleteSavedQa = useCallback(
    (id: string) => {
      setSavedQa((prev) => prev.filter((item) => item.id !== id));
      if (hasRemoteBackend) {
        void deleteSavedQaItem(activeProfileId, id).catch(() => {});
      }
    },
    [activeProfileId],
  );

  const trackSignal = useCallback(
    (paperId: string, action: FeedbackOrInteractionAction) => {
      if (!hasRemoteBackend || isOfflineSample) return;
      void sendPaperFeedback(activeProfileId, paperId, action, true).catch(() => {
        // Non-blocking telemetry
      });
    },
    [activeProfileId, isOfflineSample],
  );

  // Lazy-generate flashcard only when user is on Flashcard tab for a paper not yet cached
  useEffect(() => {
    if (contentTab === 'flashcard' && activePaper) {
      trackSignal(activePaper.id, 'flashcard_open');
      if (!hasRemoteBackend && !activePaper.flashcard) return;
      if (!flashcardsByPaper[activePaper.id] && !flashcardErrors[activePaper.id]) {
        void ensureFlashcard(activePaper);
      }
    }
  }, [contentTab, activePaper, flashcardsByPaper, flashcardErrors, ensureFlashcard, trackSignal]);

  const handleSelectProfile = useCallback(
    (nextProfileId: string) => {
      if (nextProfileId === activeProfileId) return;

      // Bump generation for all tracked paper threads so stale responses cannot land
      const genIds = new Set<string>([
        ...threadGenRef.current.keys(),
        ...chatControllersRef.current.keys(),
      ]);
      for (const id of genIds) {
        threadGenRef.current.set(id, (threadGenRef.current.get(id) ?? 0) + 1);
      }

      for (const c of chatControllersRef.current.values()) c.abort();
      chatControllersRef.current.clear();
      inFlightQuestionRef.current.clear();

      for (const c of flashcardControllersRef.current.values()) c.abort();
      flashcardControllersRef.current.clear();

      setLoadingPaperIds(new Set());
      setFlashcardLoadingIds(new Set());
      setFlashcardErrors({});
      setUndoToast(null);
      setFavoritePapers(null);
      setPendingRerank(false);
      setIsReranking(false);
      setPrefsSaveError(null);
      setReviewedToday(0);
      resetQuota();
      if (hasRemoteBackend) {
        setPapers([]);
        setActivePaperId(null);
        setIsLoadingPapers(true);
      }
      setFilter('feed');
      setSelectedCategory('all');
      setActiveProfileId(nextProfileId);
      setStarredIds(loadIdSet(profileKey(nextProfileId, 'starred')));
      setSkippedIds(loadIdSet(profileKey(nextProfileId, 'skipped')));
      setPreferences(loadPrefsForProfile(nextProfileId));
      setChatsByPaper(loadChatsForProfile(nextProfileId));

      const nextProfile = USER_PROFILES.find((p) => p.id === nextProfileId);
      if (nextProfile) {
        announce(`Switched to ${nextProfile.name}’s feed`);
      }
    },
    [activeProfileId, announce],
  );

  const handleCycleProfile = useCallback(() => {
    const idx = USER_PROFILES.findIndex((p) => p.id === activeProfileId);
    const next = USER_PROFILES[(idx + 1) % USER_PROFILES.length];
    handleSelectProfile(next.id);
  }, [activeProfileId, handleSelectProfile]);

  const handleSelectFilter = (nextFilter: FeedFilter) => {
    setFilter(nextFilter);
    setActivePaperId(null);
  };

  const handleSelectCategory = (nextCat: string) => {
    setSelectedCategory(nextCat);
    setActivePaperId(null);
  };

  const handleResetFilter = () => {
    setFilter('feed');
    setSelectedCategory('all');
    setActivePaperId(null);
  };

  const handlePrevious = useCallback(() => {
    if (visiblePapers.length <= 1 || activeIndex < 0) return;
    const wrapped = activeIndex === 0;
    const nextIdx = (activeIndex - 1 + visiblePapers.length) % visiblePapers.length;
    setActivePaperId(visiblePapers[nextIdx].id);
    if (wrapped) {
      announce(`Wrapped to last paper (${visiblePapers.length} of ${visiblePapers.length})`);
    }
  }, [visiblePapers, activeIndex, announce]);

  const handleNext = useCallback(() => {
    if (visiblePapers.length <= 1 || activeIndex < 0) return;
    const wrapped = activeIndex === visiblePapers.length - 1;
    const nextIdx = (activeIndex + 1) % visiblePapers.length;
    setActivePaperId(visiblePapers[nextIdx].id);
    if (wrapped) {
      announce(`Wrapped to first paper (1 of ${visiblePapers.length})`);
    }
  }, [visiblePapers, activeIndex, announce]);

  const handleToggleStar = useCallback(() => {
    if (!activePaper) return;
    const id = activePaper.id;
    const wasStarred = starredIds.has(id);

    if (filter === 'favorites' && wasStarred) {
      const remaining = visiblePapers.filter((p) => p.id !== id);
      const fallback = remaining[Math.min(activeIndex, remaining.length - 1)] ?? null;
      setActivePaperId(fallback?.id ?? null);
      setFavoritePapers((prev) => (prev ? prev.filter((p) => p.id !== id) : prev));
    }

    setStarredIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

    if (filter === 'feed' && hasRemoteBackend) {
      setPendingRerank(true);
    }

    if (hasRemoteBackend) {
      void sendPaperFeedback(activeProfileId, id, 'star', !wasStarred).catch(() => {
        // Keep local state resilient
      });
    }
  }, [activePaper, activeIndex, activeProfileId, filter, starredIds, visiblePapers]);

  const handleSkip = useCallback(() => {
    if (!activePaper) return;
    const id = activePaper.id;
    const title = activePaper.title;
    const remaining = visiblePapers.filter((p) => p.id !== id);
    const nextPaper = remaining[Math.min(activeIndex, remaining.length - 1)] ?? null;

    setSkippedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setActivePaperId(nextPaper?.id ?? null);
    if (hasRemoteBackend) {
      setPendingRerank(true);
      void sendPaperFeedback(activeProfileId, id, 'skip', true).catch(() => {
        // Keep local skip
      });
    }

    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast({ paperId: id, title, prevActiveId: id });
    announce(`Skipped ${title.slice(0, 60)}`);
    undoTimerRef.current = setTimeout(() => setUndoToast(null), 5000);
  }, [activePaper, activeIndex, activeProfileId, visiblePapers, announce]);

  const handleUndoSkip = useCallback(() => {
    if (!undoToast) return;
    const { paperId } = undoToast;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast(null);
    setSkippedIds((prev) => {
      const next = new Set(prev);
      next.delete(paperId);
      return next;
    });
    setActivePaperId(paperId);
    if (hasRemoteBackend) {
      void sendPaperFeedback(activeProfileId, paperId, 'skip', false).catch(() => {
        // Ignore transient network error
      });
    }
  }, [activeProfileId, undoToast]);

  const handleSavePreferences = async (nextPrefs: UserPreferences) => {
    setIsSavingPrefs(true);
    setPrefsSaveError(null);
    try {
      const saved = hasRemoteBackend
        ? await saveUserPreferences(activeProfileId, profile.name, nextPrefs)
        : nextPrefs;
      setPreferences(saved);
      setPrefsOpen(false);
      if (hasRemoteBackend) {
        await loadFeedForProfile(activeProfileId, {
          keepActive: true,
          isReranking: papers.length > 0,
        });
      } else {
        setPapers(rankDemoPapers(INITIAL_PAPERS, saved));
      }
      announce('Preferences saved and feed updated');
    } catch (error) {
      setPrefsSaveError(
        error instanceof Error && error.message
          ? error.message
          : 'Unable to save preferences right now. Please try again.',
      );
    } finally {
      setIsSavingPrefs(false);
    }
  };

  const handleSendQuestion = async (question: string) => {
    if (!activePaper) return;
    const paper = activePaper;
    const paperId = paper.id;

    if (chatControllersRef.current.has(paperId)) return;

    const generation = (threadGenRef.current.get(paperId) ?? 0) + 1;
    threadGenRef.current.set(paperId, generation);

    const controller = new AbortController();
    chatControllersRef.current.set(paperId, controller);
    inFlightQuestionRef.current.set(paperId, question);

    const history = chatsByPaper[paperId] ?? [];
    const userMsg: ChatMessage = {
      id: createId('u'),
      role: 'user',
      content: question,
      kind: 'message',
    };
    const streamMsgId = createId('a');
    let streamedStarted = false;

    setChatsByPaper((prev) => ({
      ...prev,
      [paperId]: [...(prev[paperId] ?? []), userMsg],
    }));
    setLoadingPaperIds((prev) => {
      const next = new Set(prev);
      next.add(paperId);
      return next;
    });
    trackSignal(paperId, 'ai_ask');

    try {
      const result = await askPaperAssistant(paper, history, question, {
        clientId: activeProfileId,
        signal: controller.signal,
        onDelta: (partialReply) => {
          if (threadGenRef.current.get(paperId) !== generation || controller.signal.aborted) return;
          if (!streamedStarted) {
            streamedStarted = true;
            setChatsByPaper((prev) => ({
              ...prev,
              [paperId]: [
                ...(prev[paperId] ?? []),
                { id: streamMsgId, role: 'assistant', content: partialReply, kind: 'message' },
              ],
            }));
          } else {
            setChatsByPaper((prev) => ({
              ...prev,
              [paperId]: (prev[paperId] ?? []).map((m) =>
                m.id === streamMsgId ? { ...m, content: partialReply } : m,
              ),
            }));
          }
        },
      });
      if (threadGenRef.current.get(paperId) !== generation || controller.signal.aborted) return;

      updateQuota(result.quota);
      if (result.presetKey) {
        const pKey = result.presetKey;
        setPapers((prev) =>
          prev.map((p) => {
            if (p.id !== paperId) return p;
            const existing = p.cachedPresetKeys ?? [];
            if (existing.includes(pKey)) return p;
            return { ...p, cachedPresetKeys: [...existing, pKey] };
          }),
        );
      }

      const assistantMsg: ChatMessage = {
        id: streamMsgId,
        role: 'assistant',
        content: result.reply,
        kind: 'message',
        source: result.source,
        costCredits: result.costCredits,
        grounding: result.grounding ?? null,
      };
      setChatsByPaper((prev) => {
        const list = prev[paperId] ?? [];
        const hasStreamMsg = list.some((m) => m.id === streamMsgId);
        return {
          ...prev,
          [paperId]: hasStreamMsg
            ? list.map((m) => (m.id === streamMsgId ? assistantMsg : m))
            : [...list, assistantMsg],
        };
      });
    } catch (error) {
      if (
        (error instanceof DOMException && error.name === 'AbortError') ||
        threadGenRef.current.get(paperId) !== generation
      ) {
        return;
      }
      if (error instanceof ApiError && error.quota) {
        updateQuota(error.quota);
      }

      const errorMessage =
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? `Unable to reach AI assistant: ${error.message}`
            : 'Unable to reach AI assistant.';

      const errMsg: ChatMessage = {
        id: createId('e'),
        role: 'assistant',
        kind: 'error',
        content: errorMessage,
        retryQuestion: question,
        errorStatus: error instanceof ApiError ? error.status : undefined,
      };
      setChatsByPaper((prev) => ({
        ...prev,
        [paperId]: [...(prev[paperId] ?? []), errMsg],
      }));
    } finally {
      if (chatControllersRef.current.get(paperId) === controller) {
        chatControllersRef.current.delete(paperId);
        inFlightQuestionRef.current.delete(paperId);
      }
      if (threadGenRef.current.get(paperId) === generation) {
        setLoadingPaperIds((prev) => {
          const next = new Set(prev);
          next.delete(paperId);
          return next;
        });
      }
    }
  };

  const handleStopQuestion = (options?: { recordCancelled?: boolean }) => {
    if (!activePaper) return;
    const paperId = activePaper.id;
    const wasInFlight = chatControllersRef.current.has(paperId);
    const inFlightQuestion = inFlightQuestionRef.current.get(paperId);

    threadGenRef.current.set(paperId, (threadGenRef.current.get(paperId) ?? 0) + 1);
    const controller = chatControllersRef.current.get(paperId);
    if (controller) {
      controller.abort();
      chatControllersRef.current.delete(paperId);
      inFlightQuestionRef.current.delete(paperId);
    }
    setLoadingPaperIds((prev) => {
      if (!prev.has(paperId)) return prev;
      const next = new Set(prev);
      next.delete(paperId);
      return next;
    });

    if (options?.recordCancelled !== false && wasInFlight) {
      const cancelledMsg: ChatMessage = {
        id: createId('c'),
        role: 'assistant',
        kind: 'cancelled',
        content: 'Stopped',
        retryQuestion: inFlightQuestion,
      };
      setChatsByPaper((prev) => ({
        ...prev,
        [paperId]: [...(prev[paperId] ?? []), cancelledMsg],
      }));
    }
  };

  const handleNewThread = () => {
    if (!activePaper) return;
    handleStopQuestion({ recordCancelled: false });
    const paperId = activePaper.id;
    setChatsByPaper((prev) => ({
      ...prev,
      [paperId]: [],
    }));
  };

  const handleCollapseSidebar = () => {
    pendingFocusRef.current = 'expandSidebar';
    setSidebarCollapsed(true);
  };

  const handleExpandSidebar = () => {
    pendingFocusRef.current = 'collapseSidebar';
    setSidebarCollapsed(false);
  };

  const handleCloseAssistant = () => {
    pendingFocusRef.current = 'openAssistant';
    setAssistantOpen(false);
  };

  const handleOpenAssistant = (source: 'desktop' | 'mobileTop' | 'mobileBottom' = 'desktop') => {
    lastAssistantOpenerRef.current = source;
    pendingFocusRef.current = 'closeAssistant';
    setAssistantOpen(true);
  };

  const hasModalOverlay = searchOpen || prefsOpen || systemsOpen;
  const hasMobileOverlay = isMobile && (!sidebarCollapsed || assistantOpen);
  const isMainInert = hasModalOverlay || hasMobileOverlay;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        searchOpen ||
        prefsOpen ||
        systemsOpen ||
        hasMobileOverlay
      ) {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const insideDialog = Boolean(target?.closest('[role="dialog"]'));
      const insideAssistant = Boolean(target?.closest('#assistant-panel'));

      if (event.key === 'ArrowLeft') handlePrevious();
      else if (event.key === 'ArrowRight') handleNext();
      else if (event.key === 's' || event.key === 'S') handleToggleStar();
      else if (event.key === 'x' || event.key === 'X') handleSkip();
      else if (event.key === 't' || event.key === 'T') {
        setContentTab((prev) => (prev === 'abstract' ? 'flashcard' : 'abstract'));
      } else if (event.key === '/') {
        event.preventDefault();
        setSearchOpen(true);
      } else if (event.key === 'a' || event.key === 'A') {
        if (insideAssistant || insideDialog) return;
        event.preventDefault();
        if (!assistantOpen) {
          lastAssistantOpenerRef.current = isMobile ? 'mobileBottom' : 'desktop';
          pendingFocusRef.current = 'focusInput';
          setAssistantOpen(true);
        } else {
          assistantInputRef.current?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handlePrevious,
    handleNext,
    handleToggleStar,
    handleSkip,
    assistantOpen,
    searchOpen,
    prefsOpen,
    systemsOpen,
    hasMobileOverlay,
    isMobile,
  ]);

  const shellClasses = [
    'app-shell',
    sidebarCollapsed ? 'is-sidebar-collapsed' : '',
    !assistantOpen ? 'is-assistant-closed' : '',
    !isMobile && assistantOpen && assistantExpanded ? 'is-assistant-expanded' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const hasCustomPrefs = preferences.categories.length > 0 || preferences.keywords.length > 0;

  return (
    <div className={shellClasses}>
      <LiveAnnouncer message={announcement.text} announceId={announcement.id} />

      {!sidebarCollapsed && (
        <Sidebar
          profile={profile}
          filter={filter}
          favoritesCount={starredIds.size}
          reviewedToday={reviewedToday}
          categories={categories}
          categoryCounts={categoryCounts}
          totalPapersCount={papers.length}
          selectedCategory={selectedCategory}
          theme={theme}
          hasCustomPrefs={hasCustomPrefs}
          isMobile={isMobile}
          inert={hasModalOverlay}
          collapseButtonRef={collapseSidebarRef}
          restoreFocusRef={isMobile ? expandSidebarRef : undefined}
          onSelectProfile={handleSelectProfile}
          onSelectFilter={handleSelectFilter}
          onSelectCategory={handleSelectCategory}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenPreferences={() => {
            setPrefsSaveError(null);
            setPrefsOpen(true);
          }}
          onOpenSystems={() => setSystemsOpen(true)}
          onToggleTheme={() => {
            setHasThemeOverride(true);
            setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
          }}
          onToggleSidebar={handleCollapseSidebar}
        />
      )}

      <PaperReader
        profile={profile}
        paper={activePaper}
        paperIndex={activeIndex}
        totalPapers={visiblePapers.length}
        isLoadingPapers={isLoadingPapers}
        isReranking={isReranking}
        isOfflineSample={isOfflineSample}
        isNetworkOffline={isNetworkOffline}
        filter={filter}
        favoritesCount={starredIds.size}
        contentTab={contentTab}
        flashcard={activePaper ? (flashcardsByPaper[activePaper.id] ?? null) : null}
        flashcardGrounding={
          activePaper
            ? (flashcardGroundingByPaper[activePaper.id] ?? activePaper.flashcardGrounding ?? null)
            : null
        }
        flashcardLoading={activePaper ? flashcardLoadingIds.has(activePaper.id) : false}
        flashcardError={activePaper ? (flashcardErrors[activePaper.id] ?? null) : null}
        isStarred={activePaper ? starredIds.has(activePaper.id) : false}
        isSkipped={activePaper ? skippedIds.has(activePaper.id) : false}
        canNavigate={visiblePapers.length > 1}
        pendingRerank={pendingRerank}
        isMobile={isMobile}
        inert={isMainInert}
        sidebarCollapsed={sidebarCollapsed}
        assistantOpen={assistantOpen}
        expandSidebarRef={expandSidebarRef}
        openAssistantRef={openAssistantRef}
        openAssistantMobileRef={openAssistantMobileRef}
        onSelectTab={setContentTab}
        onRetryFlashcard={() => {
          if (activePaper) void ensureFlashcard(activePaper);
        }}
        onRetryLoad={() =>
          void loadFeedForProfile(activeProfileId, {
            keepActive: true,
            isReranking: papers.length > 0 && !isOfflineSample,
          })
        }
        onPrevious={handlePrevious}
        onNext={handleNext}
        onToggleStar={handleToggleStar}
        onSkip={handleSkip}
        onRerank={() =>
          void loadFeedForProfile(activeProfileId, {
            keepActive: false,
            isReranking: papers.length > 0,
          })
        }
        onToggleFavoritesFilter={() =>
          handleSelectFilter(filter === 'favorites' ? 'feed' : 'favorites')
        }
        onResetFilter={handleResetFilter}
        onOpenSearch={() => setSearchOpen(true)}
        onSwitchProfile={handleCycleProfile}
        onOpenSidebar={handleExpandSidebar}
        onOpenAssistant={handleOpenAssistant}
        onTrackSignal={trackSignal}
        onTrustFeedback={handleTrustFeedback}
        onAnnounce={announce}
      />

      {assistantOpen && (
        <PaperAssistant
          key={activeProfileId}
          paper={activePaper}
          profileName={profile.name}
          messages={activePaper ? (chatsByPaper[activePaper.id] ?? []) : []}
          savedQa={savedQa}
          hasFlashcard={Boolean(activePaper && (flashcardsByPaper[activePaper.id] || activePaper.flashcard))}
          quota={quota}
          effectiveRemaining={effectiveRemaining}
          isQuotaWarning={isQuotaWarning}
          isQuotaDepleted={isQuotaDepleted}
          resetsIn={resetsIn}
          isLoading={activePaper ? loadingPaperIds.has(activePaper.id) : false}
          isExpanded={assistantExpanded}
          isMobile={isMobile}
          inert={hasModalOverlay}
          closeButtonRef={closeAssistantRef}
          inputRef={assistantInputRef}
          restoreFocusRef={
            isMobile
              ? lastAssistantOpenerRef.current === 'mobileBottom'
                ? openAssistantMobileRef
                : openAssistantRef
              : undefined
          }
          onSendQuestion={handleSendQuestion}
          onRetry={(question) => void handleSendQuestion(question)}
          onStop={() => handleStopQuestion()}
          onNewThread={handleNewThread}
          onToggleExpand={() => setAssistantExpanded((prev) => !prev)}
          onSaveQa={handleSaveQa}
          onDeleteSavedQa={handleDeleteSavedQa}
          onTrustFeedback={handleTrustFeedback}
          onClose={handleCloseAssistant}
          onAnnounce={announce}
        />
      )}

      {searchOpen && (
        <FeedQueue
          papers={sourcePool}
          activePaperId={activePaper?.id ?? null}
          starredIds={starredIds}
          skippedIds={skippedIds}
          onSelectPaper={(id) => {
            if (skippedIds.has(id) && filter === 'feed') {
              setSkippedIds((prev) => {
                const next = new Set(prev);
                next.delete(id);
                return next;
              });
              if (hasRemoteBackend) {
                void sendPaperFeedback(activeProfileId, id, 'skip', false).catch(() => {});
              }
            }
            setSelectedCategory('all');
            setActivePaperId(id);
          }}
          onClose={() => setSearchOpen(false)}
        />
      )}

      {prefsOpen && (
        <PreferencesDialog
          profile={profile}
          availableCategories={categories}
          preferences={preferences}
          isSaving={isSavingPrefs}
          saveError={prefsSaveError}
          onSave={(prefs) => void handleSavePreferences(prefs)}
          onClose={() => {
            setPrefsSaveError(null);
            setPrefsOpen(false);
          }}
        />
      )}

      {systemsOpen && <SystemsDialog onClose={() => setSystemsOpen(false)} />}

      {undoToast && (
        <div className="undo-toast" role="status" aria-live="polite">
          <span>Skipped “{undoToast.title.slice(0, 34)}{undoToast.title.length > 34 ? '…' : ''}”</span>
          <button type="button" className="undo-btn" onClick={handleUndoSkip}>
            <UndoIcon width={14} height={14} />
            <span>Undo</span>
          </button>
        </div>
      )}
    </div>
  );
}
