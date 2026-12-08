import { useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  BookOpen,
  Upload,
  Settings,
  LogOut,
  Download,
  MessageSquare,
  PenLine,
  Sparkles,
  Send,
  BookmarkCheck,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Plus,
  X,
  Menu,
  Type,
  Sun,
  Moon,
  FileText,
  SlidersHorizontal,
  Search,
  Flame,
  Highlighter,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';
import { apiFetch, apiStream, downloadBookMarkdown, getToken } from '../api';
import { BookSettingsModal } from './BookSettingsModal';
import { PaginatedReader, type PaginatedPositionReport } from './PaginatedReader';
import { HotHighlightsModal } from './HotHighlightsModal';
import {
  highlightKey,
  parseBlockquoteLines,
  renderTextWithSpans,
  resolveChapterHighlights,
  type PopularHighlight,
} from './HighlightText';
import {
  clamp01,
  extractServerPosition,
  markLocalBookPositionSynced,
  readLocalBookPosition,
  readLocalChapterPosition,
  resolveBookOpenPosition,
  writeLocalBookPosition,
  type ReadingAnchor,
  type ServerReadingPosition,
} from '../utils/readingPosition';

type ChapterOpenMode =
  | { type: 'start' }
  | { type: 'end' }
  | { type: 'paragraph'; pIdx: number }
  | { type: 'restore'; anchor: ReadingAnchor | null };
import type {
  User,
  BookSummary,
  ChapterMeta,
  ChapterDetail,
  BookContext,
  NoteItem,
  ChapterReview,
  DiscussionItem,
} from '../types';
import type { SettingsTab } from './SettingsModal';

interface Props {
  user: User;
  books: BookSummary[];
  initialBookId: string;
  onBackToShelf: () => void;
  onRefreshBooks: (selectId?: string) => Promise<void>;
  onRefreshUser?: () => Promise<unknown>;
  onOpenUpload: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onLogout: () => void;
}

type MobileTab = 'read' | 'review' | 'discuss';
type RightTab = 'review' | 'discuss';
type ReaderTheme = 'paper' | 'light' | 'dark';

const FONT_SIZES = [15, 17, 19, 21] as const;

const THEME_STYLES: Record<
  ReaderTheme,
  { bg: string; text: string; muted: string; border: string; title: string; btn: string }
> = {
  paper: {
    bg: 'bg-[#faf8f5]',
    text: 'text-stone-800',
    muted: 'text-stone-400',
    border: 'border-stone-200/80',
    title: 'text-stone-900',
    btn: 'bg-white border-stone-200 text-stone-700 hover:bg-stone-50',
  },
  light: {
    bg: 'bg-white',
    text: 'text-neutral-800',
    muted: 'text-neutral-400',
    border: 'border-neutral-200',
    title: 'text-neutral-900',
    btn: 'bg-neutral-50 border-neutral-200 text-neutral-700 hover:bg-neutral-100',
  },
  dark: {
    bg: 'bg-[#171719]',
    text: 'text-stone-300',
    muted: 'text-stone-500',
    border: 'border-stone-800',
    title: 'text-stone-100',
    btn: 'bg-stone-800 border-stone-700 text-stone-200 hover:bg-stone-700',
  },
};

export function Workbench({
  user,
  books,
  initialBookId,
  onBackToShelf,
  onRefreshBooks,
  onRefreshUser,
  onOpenUpload,
  onOpenSettings,
  onLogout,
}: Props) {
  const [activeBookId, setActiveBookId] = useState<string>(initialBookId || books[0]?.id || '');
  const [zoomImg, setZoomImg] = useState<string | null>(null);
  const [bookDetail, setBookDetail] = useState<BookSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterMeta[]>([]);
  const [chapter, setChapter] = useState<ChapterDetail | null>(null);

  // Ultra-clean 3-tab navigation (read / review / discuss)
  const [mobileTab, setMobileTab] = useState<MobileTab>('read');
  const [rightTab, setRightTab] = useState<RightTab>('review');
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(
    () => localStorage.getItem('workbench_right_panel') !== '0'
  );
  const [showPopularHighlights, setShowPopularHighlights] = useState<boolean>(
    () => localStorage.getItem('show_popular_highlights') !== '0'
  );
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Reader appearance preferences
  const [showAppearance, setShowAppearance] = useState(false);
  const [readerTheme, setReaderTheme] = useState<ReaderTheme>(
    () => (localStorage.getItem('reader_theme') as ReaderTheme) || 'paper'
  );
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem('reader_font_size'));
    return FONT_SIZES.includes(saved as (typeof FONT_SIZES)[number]) ? saved : 17;
  });
  const [readingMode, setReadingMode] = useState<'paged' | 'scroll'>(
    () => (localStorage.getItem('reader_mode') as 'paged' | 'scroll') || 'paged'
  );
  const [chromeVisible, setChromeVisible] = useState(true);
  const [chapterNavNonce, setChapterNavNonce] = useState(0);
  const [startAtLastPage, setStartAtLastPage] = useState(false);
  const [chapterInitialPos, setChapterInitialPos] = useState<ReadingAnchor | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{ pIdx: number; nonce: number } | null>(null);

  // Full-book search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<
    Array<{ chapterIdx: number; chapterTitle: string; paragraphIdx: number; snippet: string }>
  >([]);

  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [allBookNotes, setAllBookNotes] = useState<NoteItem[]>([]);
  const [notesScope, setNotesScope] = useState<'chapter' | 'book'>('chapter');
  const [flashNoteId, setFlashNoteId] = useState<string | null>(null);
  const [chapterReview, setChapterReview] = useState<ChapterReview | null>(null);
  const [reviewingChapter, setReviewingChapter] = useState(false);
  const [streamingChapterReview, setStreamingChapterReview] = useState('');

  const [showBookSettings, setShowBookSettings] = useState(false);
  const [showHotHighlights, setShowHotHighlights] = useState(false);
  const [readProgress, setReadProgress] = useState(0);
  const [discussions, setDiscussions] = useState<DiscussionItem[]>([]);
  const [activeDiscId, setActiveDiscId] = useState<string>('');
  const [draftDiscMessages, setDraftDiscMessages] = useState<
    Array<{ role: 'user' | 'assistant'; content: string }>
  >([]);
  const [savingDraftDisc, setSavingDraftDisc] = useState(false);
  const [pendingDiscardAction, setPendingDiscardAction] = useState<(() => void) | null>(null);

  // Inline WeRead popular highlights & reader-thoughts bottom sheet
  const [wereadBookId, setWereadBookId] = useState<string>('');
  const [popularHighlights, setPopularHighlights] = useState<PopularHighlight[]>([]);
  const [activeHighlight, setActiveHighlight] = useState<PopularHighlight | null>(null);
  const [activeUserNote, setActiveUserNote] = useState<NoteItem | null>(null);
  const [highlightThoughts, setHighlightThoughts] = useState<
    Array<{ reviewId: string; content: string; authorName: string; authorAvatar?: string; createTime?: number }>
  >([]);
  const [loadingHighlightThoughts, setLoadingHighlightThoughts] = useState(false);
  const [replyingToFriend, setReplyingToFriend] = useState<{
    reviewId: string;
    authorName: string;
    content: string;
    idx: number;
  } | null>(null);
  const [friendReplyInput, setFriendReplyInput] = useState('');
  const [sendingFriendReply, setSendingFriendReply] = useState(false);

  // Inline AI chat directly inside the "My Highlight & Thought" popup
  const [noteChatMessages, setNoteChatMessages] = useState<
    Array<{ role: 'user' | 'assistant'; content: string }>
  >([]);
  const [noteChatInput, setNoteChatInput] = useState('');
  const [noteChatSending, setNoteChatSending] = useState(false);
  const [noteChatPendingUser, setNoteChatPendingUser] = useState('');
  const [noteChatStreaming, setNoteChatStreaming] = useState('');
  const [noteChatSavedId, setNoteChatSavedId] = useState('');
  const [savingNoteChat, setSavingNoteChat] = useState(false);
  const noteChatEndRef = useRef<HTMLDivElement>(null);

  // Text selection state WITH exact paragraph index!
  const readerRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);

  // Reading progress sync refs (single book-level bookmark, both paged & scroll modes, local + server)
  const serverBookPosRef = useRef<ServerReadingPosition | null>(null);
  const lastSyncedServerSigRef = useRef<string>('');
  const loadChapterSeqRef = useRef(0);
  const progressReqSeqRef = useRef(0);
  const progressAbortRef = useRef<AbortController | null>(null);
  const inFlightProgressPromiseRef = useRef<Promise<void> | null>(null);
  const pendingProgressRef = useRef<{
    bookId: string;
    chapterIdx: number;
    paragraphIdx: number | null;
    progress: number;
    clientUpdatedAt: number;
  } | null>(null);
  const progressSyncTimerRef = useRef<number | null>(null);
  const isRestoringScrollRef = useRef(false);
  const lastScrollRestoredKeyRef = useRef('');
  const lastScrollJumpNonceRef = useRef<number | null>(null);
  const scrollLocalTimerRef = useRef<number | null>(null);
  const pendingScrollLocalRef = useRef<{
    bookId: string;
    chapterIdx: number;
    paragraphIdx: number | null;
    progress: number;
    scrollTop: number;
    scrollHeight: number;
  } | null>(null);
  const [selectedQuote, setSelectedQuote] = useState<string>('');
  const [selectedParagraphIdx, setSelectedParagraphIdx] = useState<number | null>(null);
  const [selectionPos, setSelectionPos] = useState<{
    x: number;
    y: number;
    placement: 'above' | 'below';
  } | null>(null);

  // Inline thought bottom sheet (write a thought without leaving the reader!)
  const [thoughtSheetOpen, setThoughtSheetOpen] = useState(false);
  const [noteQuote, setNoteQuote] = useState('');
  const [noteParagraphIdx, setNoteParagraphIdx] = useState<number | null>(null);
  const [noteThought, setNoteThought] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // Discussion + streaming chat state (carries exact paragraphIdx!)
  const [chatQuote, setChatQuote] = useState('');
  const [chatParagraphIdx, setChatParagraphIdx] = useState<number | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [pendingUserMsg, setPendingUserMsg] = useState<string>('');
  const [streamingReply, setStreamingReply] = useState<string>('');
  const [savingDiscId, setSavingDiscId] = useState<string | null>(null);

  // Global toast & quota prompt
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [quotaPromptOpen, setQuotaPromptOpen] = useState(false);

  const showToast = useCallback((text: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const handleAiError = useCallback(
    (err: unknown, fallback: string) => {
      const msg = err instanceof Error ? err.message : fallback;
      const hasBalance = (user.balanceCny || 0) > 0.0001;
      if (/余额不足/.test(msg) || (/尚未配置 AI API Key/.test(msg) && !hasBalance)) {
        setQuotaPromptOpen(true);
        void onRefreshUser?.();
      } else {
        showToast(msg, 'err');
      }
    },
    [onRefreshUser, showToast, user.balanceCny]
  );

  // Split chapter content into indexed paragraphs for reliable highlight context!
  const paragraphs = useMemo(() => {
    if (!chapter?.content) return [];
    return chapter.content
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
  }, [chapter?.content]);

  const scrollHighlightMap = useMemo(
    () =>
      resolveChapterHighlights(
        paragraphs,
        notes,
        showPopularHighlights ? popularHighlights : [],
        chapter?.idx
      ),
    [paragraphs, notes, showPopularHighlights, popularHighlights, chapter?.idx]
  );

  useEffect(() => {
    localStorage.setItem('reader_theme', readerTheme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute(
        'content',
        readerTheme === 'dark' ? '#171719' : readerTheme === 'light' ? '#ffffff' : '#faf8f5'
      );
    }
  }, [readerTheme]);

  useEffect(() => {
    localStorage.setItem('reader_font_size', String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    localStorage.setItem('reader_mode', readingMode);
  }, [readingMode]);

  function switchPanel(tab: MobileTab) {
    setMobileTab(tab);
    if (tab !== 'read') {
      setRightTab(tab);
      setRightPanelOpen(true);
      setChromeVisible(true);
    }
    setShowAppearance(false);
  }

  useEffect(() => {
    if (books.length > 0 && (!activeBookId || !books.some((b) => b.id === activeBookId))) {
      setActiveBookId(books[0].id);
    } else if (books.length === 0) {
      setActiveBookId('');
      setBookDetail(null);
      setChapters([]);
      setChapter(null);
    }
  }, [books, activeBookId]);

  const flushProgressToServer = useCallback(async (useKeepalive = false) => {
    if (progressSyncTimerRef.current !== null) {
      window.clearTimeout(progressSyncTimerRef.current);
      progressSyncTimerRef.current = null;
    }
    const pending = pendingProgressRef.current;
    if (!pending) {
      if (inFlightProgressPromiseRef.current) {
        await inFlightProgressPromiseRef.current;
      }
      return;
    }
    pendingProgressRef.current = null;

    const sig = `${pending.bookId}:${pending.chapterIdx}:${pending.paragraphIdx ?? 'n'}:${Math.round(pending.progress * 1000)}`;
    if (sig === lastSyncedServerSigRef.current) return;

    const token = getToken();
    if (!token) return;

    if (!useKeepalive && progressAbortRef.current) {
      progressAbortRef.current.abort();
      progressAbortRef.current = null;
    }
    const controller = !useKeepalive ? new AbortController() : null;
    if (controller) {
      progressAbortRef.current = controller;
    }
    const reqSeq = ++progressReqSeqRef.current;

    const run = (async () => {
      try {
        const resp = await fetch(`/api/books/${pending.bookId}/progress`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            chapterIdx: pending.chapterIdx,
            paragraphIdx: pending.paragraphIdx,
            progress: pending.progress,
          }),
          keepalive: useKeepalive,
          signal: controller?.signal,
        });
        if (!resp.ok || reqSeq !== progressReqSeqRef.current) return;
        const data = (await resp.json().catch(() => null)) as {
          reading_progress_updated_at?: string;
        } | null;
        if (reqSeq !== progressReqSeqRef.current) return;
        lastSyncedServerSigRef.current = sig;
        if (data?.reading_progress_updated_at) {
          serverBookPosRef.current = {
            chapterIdx: pending.chapterIdx,
            paragraphIdx: pending.paragraphIdx,
            progress: pending.progress,
            updatedAtIso: data.reading_progress_updated_at,
          };
          markLocalBookPositionSynced(
            pending.bookId,
            pending.chapterIdx,
            data.reading_progress_updated_at,
            pending.clientUpdatedAt
          );
        }
      } catch {
        // Offline, aborted for a newer chapter switch, or page unloaded mid-request
      } finally {
        if (controller && progressAbortRef.current === controller) {
          progressAbortRef.current = null;
        }
      }
    })();

    inFlightProgressPromiseRef.current = run;
    await run;
    if (inFlightProgressPromiseRef.current === run) {
      inFlightProgressPromiseRef.current = null;
    }
  }, []);

  const scheduleServerProgressSync = useCallback(
    (
      bookId: string,
      chapterIdx: number,
      paragraphIdx: number | null,
      progress: number,
      clientUpdatedAt: number
    ) => {
      const sig = `${bookId}:${chapterIdx}:${paragraphIdx ?? 'n'}:${Math.round(progress * 1000)}`;
      if (sig === lastSyncedServerSigRef.current) return;
      pendingProgressRef.current = { bookId, chapterIdx, paragraphIdx, progress, clientUpdatedAt };
      if (progressSyncTimerRef.current !== null) {
        window.clearTimeout(progressSyncTimerRef.current);
      }
      progressSyncTimerRef.current = window.setTimeout(() => {
        progressSyncTimerRef.current = null;
        void flushProgressToServer(false);
      }, 350);
    },
    [flushProgressToServer]
  );

  const flushPendingScrollLocal = useCallback(
    (scheduleServer = true) => {
      if (scrollLocalTimerRef.current !== null) {
        window.clearTimeout(scrollLocalTimerRef.current);
        scrollLocalTimerRef.current = null;
      }
      const p = pendingScrollLocalRef.current;
      if (!p) return;
      pendingScrollLocalRef.current = null;
      const now = Date.now();
      const prev = readLocalBookPosition(p.bookId);
      const prevSrv = prev?.lastServerUpdatedAt || '';
      const currSrv = serverBookPosRef.current?.updatedAtIso || '';
      const bestSrv = currSrv > prevSrv ? currSrv : prevSrv;
      writeLocalBookPosition(p.bookId, {
        chapterIdx: p.chapterIdx,
        paragraphIdx: p.paragraphIdx,
        progress: p.progress,
        scrollTop: p.scrollTop,
        scrollHeight: p.scrollHeight,
        updatedAt: now,
        dirty: true,
        lastServerUpdatedAt: bestSrv,
      });
      if (scheduleServer) {
        scheduleServerProgressSync(p.bookId, p.chapterIdx, p.paragraphIdx, p.progress, now);
      }
    },
    [scheduleServerProgressSync]
  );

  const cancelPendingServerSync = useCallback(() => {
    if (scrollLocalTimerRef.current !== null) {
      window.clearTimeout(scrollLocalTimerRef.current);
      scrollLocalTimerRef.current = null;
    }
    pendingScrollLocalRef.current = null;
    if (progressSyncTimerRef.current !== null) {
      window.clearTimeout(progressSyncTimerRef.current);
      progressSyncTimerRef.current = null;
    }
    pendingProgressRef.current = null;
    progressReqSeqRef.current += 1;
    if (progressAbortRef.current) {
      progressAbortRef.current.abort();
      progressAbortRef.current = null;
    }
  }, []);

  const handleBackToShelf = useCallback(() => {
    flushPendingScrollLocal(true);
    const syncPromise = flushProgressToServer(true);
    Promise.race([syncPromise, new Promise((r) => window.setTimeout(r, 400))]).finally(() => {
      onBackToShelf();
    });
  }, [flushPendingScrollLocal, flushProgressToServer, onBackToShelf]);

  // Flush reading progress whenever tab is hidden, closed, refreshed, or unmounted
  useEffect(() => {
    const onHide = () => {
      flushPendingScrollLocal(true);
      void flushProgressToServer(true);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        onHide();
      }
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      onHide();
    };
  }, [flushPendingScrollLocal, flushProgressToServer]);

  const handlePagedPositionChange = useCallback(
    (pos: PaginatedPositionReport) => {
      if (!activeBookId) return;
      const now = Date.now();
      const prev = readLocalBookPosition(activeBookId);
      const prevSrv = prev?.lastServerUpdatedAt || '';
      const currSrv = serverBookPosRef.current?.updatedAtIso || '';
      const bestSrv = currSrv > prevSrv ? currSrv : prevSrv;
      const sig = `${activeBookId}:${pos.chapterIdx}:${pos.paragraphIdx ?? 'n'}:${Math.round(pos.progress * 1000)}`;
      const unchangedServer = sig === lastSyncedServerSigRef.current;

      writeLocalBookPosition(activeBookId, {
        chapterIdx: pos.chapterIdx,
        paragraphIdx: pos.paragraphIdx,
        progress: pos.progress,
        page: pos.page,
        totalPages: pos.totalPages,
        updatedAt: now,
        dirty: !unchangedServer,
        lastServerUpdatedAt: bestSrv,
      });

      if (!unchangedServer) {
        scheduleServerProgressSync(activeBookId, pos.chapterIdx, pos.paragraphIdx, pos.progress, now);
      }
    },
    [activeBookId, scheduleServerProgressSync]
  );

  useEffect(() => {
    if (!activeBookId) return;
    let cancelled = false;
    (async () => {
      try {
        const [bookRes, discRes, allNotesRes] = await Promise.all([
          apiFetch<{ book: BookSummary; chapters: ChapterMeta[]; context: BookContext }>(
            `/api/books/${activeBookId}`
          ),
          apiFetch<{ discussions: DiscussionItem[] }>(`/api/books/${activeBookId}/discussions`),
          apiFetch<{ notes: NoteItem[] }>(`/api/books/${activeBookId}/notes`),
        ]);
        if (cancelled) return;
        setBookDetail(bookRes.book);
        setChapters(bookRes.chapters);
        setDiscussions(discRes.discussions);
        setAllBookNotes(allNotesRes.notes);
        setNotesScope('chapter');
        setActiveDiscId('');
        setDraftDiscMessages([]);
        setPopularHighlights([]);
        setWereadBookId('');

        const serverPos = extractServerPosition(bookRes.book);
        const localBookPos =
          readLocalBookPosition(activeBookId) ||
          (serverPos ? readLocalChapterPosition(activeBookId, serverPos.chapterIdx) : null);
        const openRes = resolveBookOpenPosition(
          localBookPos,
          serverPos,
          bookRes.chapters.length
        );

        serverBookPosRef.current = serverPos;
        lastSyncedServerSigRef.current =
          serverPos && !openRes.syncLocalToServer
            ? `${activeBookId}:${serverPos.chapterIdx}:${serverPos.paragraphIdx ?? 'n'}:${Math.round(serverPos.progress * 1000)}`
            : '';

        if (bookRes.chapters.length > 0) {
          await loadChapter(activeBookId, openRes.chapterIdx, {
            type: 'restore',
            anchor: openRes.anchor,
          });
        }
      } catch (err) {
        if (!cancelled) showToast(err instanceof Error ? err.message : '加载书籍失败', 'err');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeBookId, showToast]);

  // Silently fetch chapter-specific WeRead popular highlights whenever the active chapter changes
  useEffect(() => {
    if (!activeBookId || !chapter) return;
    let cancelled = false;
    const qs = new URLSearchParams({
      silent: '1',
      chapterTitle: chapter.title,
      chapterIdx: String(chapter.idx),
    });
    apiFetch<{
      matchedBook: { bookId: string } | null;
      items: PopularHighlight[];
    }>(`/api/books/${activeBookId}/weread-popular?${qs.toString()}`)
      .then((pop) => {
        if (cancelled) return;
        if (pop.matchedBook?.bookId) setWereadBookId(pop.matchedBook.bookId);
        setPopularHighlights(Array.isArray(pop.items) ? pop.items : []);
      })
      .catch(() => {
        // Silent when WeRead Key isn't configured or offline
      });
    return () => {
      cancelled = true;
    };
  }, [activeBookId, chapter?.idx, chapter?.title]);

  // Track text selection + exact paragraph index + popover anchor position inside reader
  useEffect(() => {
    let timer: number | undefined;
    const updateSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !readerRef.current || sel.rangeCount === 0) {
        setSelectedQuote('');
        setSelectedParagraphIdx(null);
        setSelectionPos(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const anchor = sel.anchorNode;
      const inReader =
        (anchor && readerRef.current.contains(anchor)) ||
        readerRef.current.contains(range.startContainer);
      if (inReader) {
        const text = sel.toString().trim();
        if (text.length >= 2) {
          setSelectedQuote(text.slice(0, 600));
          const readPIdxFromNode = (node: Node | null, offset?: number): number | null => {
            if (!node) return null;
            const directEl =
              node.nodeType === Node.ELEMENT_NODE
                ? (node as HTMLElement)
                : node.parentElement;
            const directP = directEl?.closest('[data-pidx]') as HTMLElement | null;
            if (directP) {
              const n = Number(directP.dataset.pidx);
              if (Number.isInteger(n)) return n;
            }
            if (node.nodeType === Node.ELEMENT_NODE && offset !== undefined) {
              const child =
                node.childNodes[offset] ||
                (offset > 0 ? node.childNodes[offset - 1] : null);
              if (child) {
                const childEl =
                  child.nodeType === Node.ELEMENT_NODE
                    ? (child as HTMLElement)
                    : child.parentElement;
                const found =
                  (childEl?.closest('[data-pidx]') as HTMLElement | null) ||
                  (childEl?.querySelector?.('[data-pidx]') as HTMLElement | null);
                if (found) {
                  const n = Number(found.dataset.pidx);
                  if (Number.isInteger(n)) return n;
                }
              }
            }
            return null;
          };
          const pIdx =
            readPIdxFromNode(range.startContainer, range.startOffset) ??
            readPIdxFromNode(range.endContainer, range.endOffset) ??
            readPIdxFromNode(anchor);
          setSelectedParagraphIdx(pIdx);

          try {
            const rect = range.getBoundingClientRect();
            if (rect.width > 0 || rect.height > 0) {
              const halfBar = 165;
              const x = Math.min(Math.max(rect.left + rect.width / 2, halfBar), window.innerWidth - halfBar);
              if (rect.top > 76) {
                setSelectionPos({ x, y: rect.top - 10, placement: 'above' });
              } else {
                setSelectionPos({ x, y: rect.bottom + 10, placement: 'below' });
              }
            }
          } catch {
            setSelectionPos(null);
          }
        } else {
          setSelectedQuote('');
          setSelectedParagraphIdx(null);
          setSelectionPos(null);
        }
      } else {
        setSelectedQuote('');
        setSelectedParagraphIdx(null);
        setSelectionPos(null);
      }
    };

    const onSelectionChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(updateSelection, 120);
    };
    const onMouseUp = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(updateSelection, 30);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('mouseup', onMouseUp);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  useEffect(() => {
    if (streamingReply || pendingUserMsg) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [streamingReply, pendingUserMsg]);

  async function loadChapter(
    bookId: string,
    idx: number,
    mode: ChapterOpenMode = { type: 'start' }
  ) {
    const seq = ++loadChapterSeqRef.current;
    if (mode.type !== 'restore') {
      cancelPendingServerSync();
    }
    try {
      const [chapRes, notesRes, revRes] = await Promise.all([
        apiFetch<{ chapter: ChapterDetail; reading_progress_updated_at?: string }>(
          `/api/books/${bookId}/chapters/${idx}`
        ),
        apiFetch<{ notes: NoteItem[] }>(`/api/books/${bookId}/notes?chapterIdx=${idx}`),
        apiFetch<{ review: ChapterReview | null }>(`/api/books/${bookId}/chapters/${idx}/review`),
      ]);
      if (seq !== loadChapterSeqRef.current) return;

      const serverTs = chapRes.reading_progress_updated_at || '';
      const prevLocal = readLocalBookPosition(bookId);
      const prevSrvTs = Math.max(
        serverTs ? 1 : 0,
        serverBookPosRef.current?.updatedAtIso ? 1 : 0
      )
        ? [serverTs, serverBookPosRef.current?.updatedAtIso || '', prevLocal?.lastServerUpdatedAt || '']
            .filter(Boolean)
            .sort()
            .pop() || ''
        : '';

      if (mode.type !== 'restore') {
        serverBookPosRef.current = serverTs
          ? { chapterIdx: idx, paragraphIdx: null, progress: 0, updatedAtIso: serverTs }
          : null;
        lastSyncedServerSigRef.current = '';

        const now = Date.now();
        if (mode.type === 'start') {
          writeLocalBookPosition(bookId, {
            chapterIdx: idx,
            paragraphIdx: 0,
            progress: 0,
            page: 0,
            scrollTop: 0,
            updatedAt: now,
            dirty: false,
            lastServerUpdatedAt: prevSrvTs,
          });
        } else if (mode.type === 'end') {
          writeLocalBookPosition(bookId, {
            chapterIdx: idx,
            paragraphIdx: null,
            progress: 1,
            updatedAt: now,
            dirty: true,
            lastServerUpdatedAt: prevSrvTs,
          });
        } else if (mode.type === 'paragraph') {
          writeLocalBookPosition(bookId, {
            chapterIdx: idx,
            paragraphIdx: mode.pIdx,
            progress: 0,
            updatedAt: now,
            dirty: true,
            lastServerUpdatedAt: prevSrvTs,
          });
        }
      } else if (serverTs && serverBookPosRef.current && serverTs > serverBookPosRef.current.updatedAtIso) {
        serverBookPosRef.current = {
          ...serverBookPosRef.current,
          updatedAtIso: serverTs,
        };
      }

      lastScrollRestoredKeyRef.current = '';
      setChapterNavNonce((n) => n + 1);
      setStartAtLastPage(mode.type === 'end');
      setJumpTarget(mode.type === 'paragraph' ? { pIdx: mode.pIdx, nonce: Date.now() } : null);
      setChapterInitialPos(mode.type === 'restore' ? mode.anchor : null);
      setChapter(chapRes.chapter);
      setNotes(notesRes.notes);
      setChapterReview(revRes.review);
      setStreamingChapterReview('');
      setSelectedQuote('');
      setSelectedParagraphIdx(null);
      setDrawerOpen(false);
    } catch (err) {
      if (seq === loadChapterSeqRef.current) {
        showToast(err instanceof Error ? err.message : '加载章节失败', 'err');
      }
    }
  }

  function detectTopScrollParagraph(container: HTMLElement): number | null {
    const containerTop = container.getBoundingClientRect().top;
    const nodes = container.querySelectorAll<HTMLElement>('[data-pidx]');
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      const rect = el.getBoundingClientRect();
      if (rect.bottom > containerTop + 12) {
        const pIdx = Number(el.dataset.pidx);
        if (Number.isInteger(pIdx)) return pIdx;
      }
    }
    return nodes.length > 0 ? nodes.length - 1 : null;
  }

  // Restore scroll position cleanly after DOM commits (handles initial open, chapter switch, mode switch, mobile tab return)
  useLayoutEffect(() => {
    if (readingMode !== 'scroll' || !activeBookId || !chapter) return;
    const el = readerRef.current;
    if (!el || el.clientHeight <= 0) return;

    // Handle explicit jump to paragraph (search result / note click)
    if (jumpTarget && jumpTarget.nonce !== lastScrollJumpNonceRef.current) {
      lastScrollJumpNonceRef.current = jumpTarget.nonce;
      const pEl = el.querySelector(`[data-pidx="${jumpTarget.pIdx}"]`) as HTMLElement | null;
      if (pEl) {
        isRestoringScrollRef.current = true;
        const delta = pEl.getBoundingClientRect().top - el.getBoundingClientRect().top;
        el.scrollTop = Math.max(0, el.scrollTop + delta - Math.round(el.clientHeight * 0.25));
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        const progress = max > 0 ? clamp01(el.scrollTop / max) : 0;
        setReadProgress(max > 0 ? Math.min(100, Math.round(progress * 100)) : 100);
        const now = Date.now();
        const prev = readLocalBookPosition(activeBookId);
        const bestSrv = [serverBookPosRef.current?.updatedAtIso || '', prev?.lastServerUpdatedAt || '']
          .filter(Boolean)
          .sort()
          .pop() || '';
        writeLocalBookPosition(activeBookId, {
          chapterIdx: chapter.idx,
          paragraphIdx: jumpTarget.pIdx,
          progress,
          scrollTop: Math.round(el.scrollTop),
          scrollHeight: Math.round(el.scrollHeight),
          updatedAt: now,
          dirty: true,
          lastServerUpdatedAt: bestSrv,
        });
        scheduleServerProgressSync(activeBookId, chapter.idx, jumpTarget.pIdx, progress, now);
        let r2 = 0;
        const r1 = requestAnimationFrame(() => {
          r2 = requestAnimationFrame(() => {
            isRestoringScrollRef.current = false;
          });
        });
        return () => {
          cancelAnimationFrame(r1);
          cancelAnimationFrame(r2);
          isRestoringScrollRef.current = false;
        };
      }
    }

    const scrollKey = `${activeBookId}:${chapter.idx}:${chapterNavNonce}:${readingMode}:${mobileTab === 'read' ? 'vis' : 'hid'}`;
    if (lastScrollRestoredKeyRef.current === scrollKey) return;
    lastScrollRestoredKeyRef.current = scrollKey;

    isRestoringScrollRef.current = true;
    const localPos = readLocalBookPosition(activeBookId);
    const matchingLocal = localPos && localPos.chapterIdx === chapter.idx ? localPos : null;
    const anchor = startAtLastPage
      ? null
      : chapterInitialPos && chapterInitialPos.chapterIdx === chapter.idx
        ? chapterInitialPos
        : matchingLocal;

    if (startAtLastPage) {
      el.scrollTop = el.scrollHeight;
    } else if (anchor) {
      if (
        typeof anchor.scrollTop === 'number' &&
        anchor.scrollTop > 0 &&
        (!anchor.scrollHeight || Math.abs(el.scrollHeight - anchor.scrollHeight) <= 120)
      ) {
        el.scrollTop = anchor.scrollTop;
      } else if (anchor.paragraphIdx !== null && anchor.paragraphIdx > 0) {
        const pEl = el.querySelector(`[data-pidx="${anchor.paragraphIdx}"]`) as HTMLElement | null;
        if (pEl) {
          const delta = pEl.getBoundingClientRect().top - el.getBoundingClientRect().top;
          el.scrollTop = Math.max(0, el.scrollTop + delta - 16);
        } else if (anchor.progress > 0) {
          const max = Math.max(0, el.scrollHeight - el.clientHeight);
          el.scrollTop = Math.round(anchor.progress * max);
        } else {
          el.scrollTop = 0;
        }
      } else if (anchor.progress > 0) {
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        el.scrollTop = Math.round(anchor.progress * max);
      } else {
        el.scrollTop = 0;
      }
    } else {
      el.scrollTop = 0;
    }

    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const restoredProgress = max > 0 ? clamp01(el.scrollTop / max) : 0;
    setReadProgress(max > 0 ? Math.min(100, Math.round(restoredProgress * 100)) : 100);
    if (startAtLastPage) {
      const pIdx = detectTopScrollParagraph(el);
      const now = Date.now();
      const bestSrv = [serverBookPosRef.current?.updatedAtIso || '', localPos?.lastServerUpdatedAt || '']
        .filter(Boolean)
        .sort()
        .pop() || '';
      writeLocalBookPosition(activeBookId, {
        chapterIdx: chapter.idx,
        paragraphIdx: pIdx,
        progress: restoredProgress,
        scrollTop: Math.round(el.scrollTop),
        scrollHeight: Math.round(el.scrollHeight),
        updatedAt: now,
        dirty: true,
        lastServerUpdatedAt: bestSrv,
      });
      scheduleServerProgressSync(activeBookId, chapter.idx, pIdx, restoredProgress, now);
    }

    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        isRestoringScrollRef.current = false;
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      isRestoringScrollRef.current = false;
    };
  }, [
    readingMode,
    activeBookId,
    chapter,
    chapterNavNonce,
    mobileTab,
    startAtLastPage,
    jumpTarget,
    chapterInitialPos,
    scheduleServerProgressSync,
  ]);

  async function handleSearchBook(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBookId || !searchQuery.trim()) return;
    setSearching(true);
    try {
      const res = await apiFetch<{
        results: Array<{ chapterIdx: number; chapterTitle: string; paragraphIdx: number; snippet: string }>;
      }>(`/api/books/${activeBookId}/search?q=${encodeURIComponent(searchQuery.trim())}`);
      setSearchResults(res.results);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '搜索失败', 'err');
    } finally {
      setSearching(false);
    }
  }

  function handleReaderScroll() {
    if (isRestoringScrollRef.current || !readerRef.current || !activeBookId || !chapter) return;
    const el = readerRef.current;
    if (el.clientHeight <= 0) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const progress = max > 0 ? clamp01(el.scrollTop / max) : 0;
    setReadProgress(max > 0 ? Math.min(100, Math.round(progress * 100)) : 100);

    const paragraphIdx = detectTopScrollParagraph(el);
    pendingScrollLocalRef.current = {
      bookId: activeBookId,
      chapterIdx: chapter.idx,
      paragraphIdx,
      progress,
      scrollTop: Math.round(el.scrollTop),
      scrollHeight: Math.round(el.scrollHeight),
    };
    if (scrollLocalTimerRef.current !== null) {
      window.clearTimeout(scrollLocalTimerRef.current);
    }
    scrollLocalTimerRef.current = window.setTimeout(() => {
      flushPendingScrollLocal(true);
    }, 150);
  }

  function clearSelection() {
    window.getSelection()?.removeAllRanges();
    setSelectedQuote('');
    setSelectedParagraphIdx(null);
    setSelectionPos(null);
  }

  async function handleQuickHighlight(quote: string, pIdx: number | null) {
    if (!activeBookId || !chapter || !quote.trim() || savingNote) return;
    setSavingNote(true);
    try {
      const res = await apiFetch<{ note: NoteItem }>(`/api/books/${activeBookId}/notes`, {
        method: 'POST',
        body: JSON.stringify({
          chapterIdx: chapter.idx,
          quote: quote.trim(),
          paragraphIdx: pIdx,
          thought: '',
        }),
      });
      setNotes((prev) => [res.note, ...prev]);
      setAllBookNotes((prev) => [res.note, ...prev]);
      setChapters((prev) =>
        prev.map((c) => (c.idx === chapter.idx ? { ...c, notes_count: (c.notes_count || 0) + 1 } : c))
      );
      clearSelection();
      showToast('已划线标记');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '划线失败', 'err');
    } finally {
      setSavingNote(false);
    }
  }

  useEffect(() => {
    if (noteChatStreaming || noteChatPendingUser || noteChatMessages.length > 0) {
      noteChatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [noteChatStreaming, noteChatPendingUser, noteChatMessages.length]);

  function openUserNoteModal(note: NoteItem) {
    let savedMsgs: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    try {
      const parsed = JSON.parse(note.chat_json || '[]');
      if (Array.isArray(parsed)) savedMsgs = parsed;
    } catch {
      savedMsgs = [];
    }
    setActiveUserNote(note);
    setNoteChatMessages(savedMsgs);
    setNoteChatInput('');
    setNoteChatPendingUser('');
    setNoteChatStreaming('');
    setNoteChatSavedId('');
  }

  function closeUserNoteModal() {
    if (noteChatSending) return;
    setActiveUserNote(null);
    setNoteChatMessages([]);
    setNoteChatInput('');
    setNoteChatPendingUser('');
    setNoteChatStreaming('');
    setNoteChatSavedId('');
  }

  async function handleSendNoteChat(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBookId || !chapter || !activeUserNote || !noteChatInput.trim() || noteChatSending) return;
    const msg = noteChatInput.trim();
    setNoteChatSending(true);
    setNoteChatInput('');
    setNoteChatPendingUser(msg);
    setNoteChatStreaming('');

    const isFirstTurn = noteChatMessages.length === 0 && !noteChatSavedId;
    const contextParts: string[] = [];
    if (isFirstTurn) {
      if (activeUserNote.quote?.trim()) contextParts.push(activeUserNote.quote.trim());
      if (activeUserNote.thought?.trim()) contextParts.push(`我的想法：${activeUserNote.thought.trim()}`);
      if (activeUserNote.ai_review?.trim()) contextParts.push(`AI 眉批：${activeUserNote.ai_review.trim()}`);
    }

    try {
      const res = await apiStream<{
        saved?: boolean;
        discussion?: DiscussionItem;
        messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
      }>(
        `/api/books/${activeBookId}/discussions/chat-stream`,
        {
          discussionId: noteChatSavedId || undefined,
          noteId: activeUserNote.id,
          chapterIdx: activeUserNote.chapter_idx,
          messages: noteChatSavedId ? undefined : noteChatMessages,
          quote: contextParts.length > 0 ? contextParts.join('\n') : undefined,
          paragraphIdx: isFirstTurn ? activeUserNote.paragraph_idx ?? null : null,
          message: msg,
        },
        (delta) => setNoteChatStreaming((prev) => prev + delta)
      );
      const nextMsgs = res.discussion?.messages || res.messages || [];
      if (nextMsgs.length > 0) {
        const nextJson = JSON.stringify(nextMsgs);
        setActiveUserNote((curr) => (curr ? { ...curr, chat_json: nextJson } : curr));
        setNotes((prev) =>
          prev.map((n) => (n.id === activeUserNote.id ? { ...n, chat_json: nextJson } : n))
        );
        setAllBookNotes((prev) =>
          prev.map((n) => (n.id === activeUserNote.id ? { ...n, chat_json: nextJson } : n))
        );
      }
      if (res.discussion) {
        const wasUnsaved = !noteChatSavedId;
        setNoteChatSavedId(res.discussion.id);
        setNoteChatMessages(res.discussion.messages);
        setDiscussions((prev) => {
          const exists = prev.some((d) => d.id === res.discussion!.id);
          return exists
            ? prev.map((d) => (d.id === res.discussion!.id ? res.discussion! : d))
            : [res.discussion!, ...prev];
        });
        if (wasUnsaved && res.saved) {
          showToast(`已设为精选《${res.discussion.title}》`);
        }
      } else if (res.messages) {
        setNoteChatMessages(res.messages);
      }
      void onRefreshUser?.();
    } catch (err) {
      setNoteChatInput(msg);
      handleAiError(err, '发送失败');
    } finally {
      setNoteChatSending(false);
      setNoteChatPendingUser('');
      setNoteChatStreaming('');
    }
  }

  async function handleSaveNoteChat() {
    if (!activeBookId || !activeUserNote || savingNoteChat || noteChatMessages.length === 0) return;
    setSavingNoteChat(true);
    try {
      const res = await apiFetch<{ discussion: DiscussionItem; context: BookContext }>(
        `/api/books/${activeBookId}/discussions/save-draft`,
        {
          method: 'POST',
          body: JSON.stringify({
            chapterIdx: activeUserNote.chapter_idx,
            messages: noteChatMessages,
          }),
        }
      );
      setNoteChatSavedId(res.discussion.id);
      setDiscussions((prev) => [res.discussion, ...prev]);
      void onRefreshUser?.();
      showToast(`已设为精选《${res.discussion.title}》`);
    } catch (err) {
      handleAiError(err, '设为精选失败');
    } finally {
      setSavingNoteChat(false);
    }
  }

  function handleViewAiWhispers() {
    setNotesScope('chapter');
    switchPanel('review');
    const firstAiNote = notes.find((n) => Boolean(n.ai_review && n.ai_review.trim()));
    if (firstAiNote) {
      setFlashNoteId(firstAiNote.id);
      window.setTimeout(() => {
        const el = document.querySelector(`[data-note-id="${firstAiNote.id}"]`) as HTMLElement | null;
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 80);
      window.setTimeout(() => {
        setFlashNoteId((curr) => (curr === firstAiNote.id ? null : curr));
      }, 2200);
    }
  }

  function scheduleSilentNoteRefresh(bookId: string, chapIdx: number) {
    // Quietly refresh chapter notes a few seconds later to pick up any silent AI margin notes
    [4500, 11000].forEach((delay) => {
      window.setTimeout(async () => {
        try {
          const res = await apiFetch<{ notes: NoteItem[] }>(`/api/books/${bookId}/notes?chapterIdx=${chapIdx}`);
          setNotes((curr) => {
            if (curr.length === 0 || curr[0].chapter_idx !== chapIdx) return curr;
            return res.notes;
          });
          const byId = new Map(res.notes.map((n) => [n.id, n]));
          setAllBookNotes((prev) => prev.map((n) => byId.get(n.id) || n));
        } catch {
          // ignore silent poll errors
        }
      }, delay);
    });
  }

  async function handleSaveNote(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBookId || !chapter || !noteThought.trim()) return;
    setSavingNote(true);
    try {
      const res = await apiFetch<{ note: NoteItem }>(`/api/books/${activeBookId}/notes`, {
        method: 'POST',
        body: JSON.stringify({
          chapterIdx: chapter.idx,
          quote: noteQuote,
          paragraphIdx: noteParagraphIdx,
          thought: noteThought,
        }),
      });
      setNotes((prev) => [res.note, ...prev]);
      setAllBookNotes((prev) => [res.note, ...prev]);
      setChapters((prev) =>
        prev.map((c) => (c.idx === chapter.idx ? { ...c, notes_count: (c.notes_count || 0) + 1 } : c))
      );
      setNoteQuote('');
      setNoteParagraphIdx(null);
      setNoteThought('');
      setThoughtSheetOpen(false);
      showToast('已记下想法');
      scheduleSilentNoteRefresh(activeBookId, chapter.idx);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存想法失败', 'err');
    } finally {
      setSavingNote(false);
    }
  }

  async function handleSendFriendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBookId || !chapter || !activeHighlight || !replyingToFriend || !friendReplyInput.trim() || sendingFriendReply) {
      return;
    }
    const text = friendReplyInput.trim();
    const others = highlightThoughts
      .filter((_o, oi) => oi !== replyingToFriend.idx)
      .slice(0, 3)
      .map((o) => `- ${o.authorName}：${o.content.slice(0, 120)}`)
      .join('\n');
    const contextQuote = [
      activeHighlight.markText,
      `【回应书友 ${replyingToFriend.authorName}】：${replyingToFriend.content}`,
      others ? `【同句其他书友想法】\n${others}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    setSendingFriendReply(true);
    try {
      const res = await apiFetch<{ note: NoteItem }>(`/api/books/${activeBookId}/notes`, {
        method: 'POST',
        body: JSON.stringify({
          chapterIdx: chapter.idx,
          quote: contextQuote,
          paragraphIdx: null,
          thought: text,
        }),
      });
      setNotes((prev) => [res.note, ...prev]);
      setAllBookNotes((prev) => [res.note, ...prev]);
      setChapters((prev) =>
        prev.map((c) => (c.idx === chapter.idx ? { ...c, notes_count: (c.notes_count || 0) + 1 } : c))
      );
      setFriendReplyInput('');
      setReplyingToFriend(null);
      showToast(`已回复 ${replyingToFriend.authorName}，并收入我的想法`);
      scheduleSilentNoteRefresh(activeBookId, chapter.idx);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发送失败', 'err');
    } finally {
      setSendingFriendReply(false);
    }
  }

  function renderVerdictBadge(verdict?: string) {
    const v = (verdict || '').trim();
    if (!v) return null;
    let cls = 'bg-indigo-100 text-indigo-800 border-indigo-200/80';
    if (/准确/.test(v) && !/不/.test(v)) cls = 'bg-emerald-100 text-emerald-800 border-emerald-200/80';
    else if (/基本/.test(v)) cls = 'bg-amber-100 text-amber-900 border-amber-200/80';
    else if (/偏差|错误/.test(v)) cls = 'bg-rose-100 text-rose-800 border-rose-200/80';
    return (
      <span className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium border ${cls}`}>
        {v}
      </span>
    );
  }

  async function handleReviewChapter() {
    if (!activeBookId || !chapter || reviewingChapter || sendingChat) return;
    if (notes.length === 0) {
      showToast('本章还没有划线或想法，先在阅读页划词再审阅吧', 'err');
      return;
    }
    setReviewingChapter(true);
    setSendingChat(true);
    setActiveDiscId('');
    setDraftDiscMessages([]);
    setPendingUserMsg('');
    setStreamingReply('');
    switchPanel('discuss');
    try {
      const res = await apiStream<{ review: ChapterReview; notes?: NoteItem[]; context: BookContext }>(
        `/api/books/${activeBookId}/chapters/${chapter.idx}/review-stream`,
        {},
        (delta) => setStreamingReply((prev) => prev + delta)
      );
      setChapterReview(res.review);
      if (res.review?.review_md) {
        setDraftDiscMessages([{ role: 'assistant', content: res.review.review_md }]);
      }
      if (Array.isArray(res.notes)) {
        setNotes(res.notes);
        const byId = new Map(res.notes.map((n) => [n.id, n]));
        setAllBookNotes((prev) => prev.map((n) => byId.get(n.id) || n));
      }
      void onRefreshUser?.();
      showToast('整章审阅完成！逐条 AI 点评已贴回对应划线，可在下方继续讨论');
    } catch (err) {
      handleAiError(err, '整章审阅失败');
    } finally {
      setReviewingChapter(false);
      setSendingChat(false);
      setStreamingReply('');
    }
  }

  async function handleDeleteNote(noteId: string) {
    if (!activeBookId) return;
    const target = allBookNotes.find((n) => n.id === noteId) || notes.find((n) => n.id === noteId);
    await apiFetch(`/api/books/${activeBookId}/notes/${noteId}`, { method: 'DELETE' });
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
    setAllBookNotes((prev) => prev.filter((n) => n.id !== noteId));
    if (target) {
      setChapters((prev) =>
        prev.map((c) =>
          c.idx === target.chapter_idx
            ? { ...c, notes_count: Math.max(0, (c.notes_count || 0) - 1) }
            : c
        )
      );
    }
  }

  const DISCARD_WARN_KEY = 'gongdu_discard_warned';
  const hasUnsavedUserDisc = !activeDiscId && draftDiscMessages.some((m) => m.role === 'user');

  function guardUnsavedDisc(action: () => void) {
    if (sendingChat) return;
    if (hasUnsavedUserDisc && !localStorage.getItem(DISCARD_WARN_KEY)) {
      setPendingDiscardAction(() => action);
      return;
    }
    action();
  }

  async function handleOpenBookChat() {
    if (!activeBookId || sendingChat) return;
    setActiveDiscId('');
    setDraftDiscMessages([]);
    setSendingChat(true);
    setPendingUserMsg('');
    setStreamingReply('');
    try {
      const res = await apiStream<{
        saved?: boolean;
        messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
      }>(
        `/api/books/${activeBookId}/discussions/open-stream`,
        {},
        (delta) => setStreamingReply((prev) => prev + delta)
      );
      if (res.messages) {
        setDraftDiscMessages(res.messages);
      }
      void onRefreshUser?.();
    } catch (err) {
      handleAiError(err, '开启聊聊本书失败');
    } finally {
      setSendingChat(false);
      setStreamingReply('');
    }
  }

  async function handleSaveDraftDiscussion(): Promise<boolean> {
    if (!activeBookId || !chapter || savingDraftDisc || draftDiscMessages.length === 0) return false;
    setSavingDraftDisc(true);
    try {
      const res = await apiFetch<{ discussion: DiscussionItem; context: BookContext }>(
        `/api/books/${activeBookId}/discussions/save-draft`,
        {
          method: 'POST',
          body: JSON.stringify({
            chapterIdx: chapter.idx,
            messages: draftDiscMessages,
          }),
        }
      );
      setDiscussions((prev) => [res.discussion, ...prev]);
      setActiveDiscId(res.discussion.id);
      setDraftDiscMessages([]);
      void onRefreshUser?.();
      showToast(`已保存对话《${res.discussion.title}》`);
      return true;
    } catch (err) {
      handleAiError(err, '保存对话失败');
      return false;
    } finally {
      setSavingDraftDisc(false);
    }
  }

  async function sendDiscussionMessage(messageText: string, quoteText: string, pIdx: number | null) {
    if (!activeBookId || !chapter || !messageText.trim() || sendingChat) return;
    const msg = messageText.trim();
    const q = quoteText.trim();
    const displayMsg = q ? `> 原文摘抄：${q}\n\n${msg}` : msg;

    setSendingChat(true);
    setChatInput('');
    setChatQuote('');
    setChatParagraphIdx(null);
    setPendingUserMsg(displayMsg);
    setStreamingReply('');

    try {
      const res = await apiStream<{
        saved?: boolean;
        discussion?: DiscussionItem;
        messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
      }>(
        `/api/books/${activeBookId}/discussions/chat-stream`,
        {
          discussionId: activeDiscId || undefined,
          chapterIdx: chapter.idx,
          messages: activeDiscId ? undefined : draftDiscMessages,
          quote: q || undefined,
          paragraphIdx: pIdx,
          message: msg,
        },
        (delta) => setStreamingReply((prev) => prev + delta)
      );
      if (res.discussion) {
        const wasDraft = !activeDiscId;
        setActiveDiscId(res.discussion.id);
        setDraftDiscMessages([]);
        setDiscussions((prev) => {
          const exists = prev.some((d) => d.id === res.discussion!.id);
          return exists
            ? prev.map((d) => (d.id === res.discussion!.id ? res.discussion! : d))
            : [res.discussion!, ...prev];
        });
        if (wasDraft && res.saved) {
          showToast(`已自动保存并命名《${res.discussion.title}》`);
        }
      } else if (res.messages) {
        setDraftDiscMessages(res.messages);
      }
      void onRefreshUser?.();
    } catch (err) {
      setChatInput(msg);
      setChatQuote(q);
      setChatParagraphIdx(pIdx);
      handleAiError(err, '发送失败');
    } finally {
      setSendingChat(false);
      setPendingUserMsg('');
      setStreamingReply('');
    }
  }

  function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    sendDiscussionMessage(chatInput, chatQuote, chatParagraphIdx);
  }

  async function handleSaveDiscussion(discId: string) {
    if (!activeBookId) return;
    setSavingDiscId(discId);
    try {
      const res = await apiFetch<{ discussion: DiscussionItem; context: BookContext }>(
        `/api/books/${activeBookId}/discussions/${discId}/save`,
        { method: 'POST' }
      );
      setDiscussions((prev) => prev.map((d) => (d.id === discId ? res.discussion : d)));
      void onRefreshUser?.();
      showToast('已沉淀讨论洞见');
    } catch (err) {
      handleAiError(err, '沉淀失败');
    } finally {
      setSavingDiscId(null);
    }
  }

  async function openInlinePopularHighlight(item: PopularHighlight) {
    setActiveHighlight(item);
    setHighlightThoughts([]);
    if (!activeBookId || !wereadBookId) return;
    setLoadingHighlightThoughts(true);
    try {
      const res = await apiFetch<{
        thoughts: Array<{ reviewId: string; content: string; authorName: string }>;
      }>(`/api/books/${activeBookId}/weread-reviews`, {
        method: 'POST',
        body: JSON.stringify({
          wereadBookId,
          chapterUid: item.chapterUid,
          range: item.range,
        }),
      });
      setHighlightThoughts(res.thoughts || []);
    } catch {
      setHighlightThoughts([]);
    } finally {
      setLoadingHighlightThoughts(false);
    }
  }

  async function handleDeleteBook() {
    if (!bookDetail) return;
    if (!window.confirm(`确定删除《${bookDetail.title}》及其所有笔记、讨论记录吗？此操作不可恢复。`)) {
      return;
    }
    await apiFetch(`/api/books/${bookDetail.id}`, { method: 'DELETE' });
    setDrawerOpen(false);
    await onRefreshBooks();
    showToast('已删除书籍');
  }

  const activeDisc = discussions.find((d) => d.id === activeDiscId) || null;
  const theme = THEME_STYLES[readerTheme];
  const isDarkChrome = readerTheme === 'dark' && mobileTab === 'read';
  const displayChapterReview = reviewingChapter
    ? streamingChapterReview.replace(/\n*```json[\s\S]*$/i, '').trim()
    : chapterReview?.review_md || '';

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full bg-[#f6f3ee] text-stone-900">
      <div className="p-3.5 border-b border-stone-200/80 space-y-2.5">
        <div className="flex items-center justify-between">
          <button
            onClick={() => {
              setDrawerOpen(false);
              guardUnsavedDisc(() => handleBackToShelf());
            }}
            className="text-xs font-semibold text-stone-700 hover:text-amber-800 flex items-center gap-1 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4 -ml-1" />
            返回书架
          </button>
          <button
            onClick={() => {
              setDrawerOpen(false);
              onOpenUpload();
            }}
            className="text-xs text-amber-800 hover:text-amber-950 font-medium flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            添加新书
          </button>
        </div>
        {bookDetail && (
          <div className="space-y-1.5 pt-1">
            <h2 className="text-sm font-semibold text-stone-900 leading-snug line-clamp-2">
              {bookDetail.title}
            </h2>
            <div className="flex items-center justify-between text-[11px] text-stone-500">
              <span className="truncate">
                {bookDetail.author || bookDetail.source_format.toUpperCase()} · 第{' '}
                {(chapter?.idx ?? bookDetail.current_chapter_idx) + 1}/{chapters.length} 章
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => {
                    setDrawerOpen(false);
                    setShowBookSettings(true);
                  }}
                  title="本书精读偏好"
                  className="text-stone-500 hover:text-stone-800 p-1 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => downloadBookMarkdown(bookDetail.id, bookDetail.title)}
                  title="导出 Markdown"
                  className="text-stone-500 hover:text-stone-800 p-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={handleDeleteBook}
                  title="删除本书"
                  className="text-stone-400 hover:text-red-600 p-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
        {chapters.map((c) => {
          const isCurrent = chapter?.idx === c.idx;
          return (
            <button
              key={c.id}
              onClick={() => {
                loadChapter(activeBookId, c.idx);
                setMobileTab('read');
              }}
              className={`w-full text-left px-3 py-2.5 rounded-lg text-xs transition flex items-start gap-2 cursor-pointer ${
                isCurrent
                  ? 'bg-amber-700/12 text-amber-950 font-medium border border-amber-700/20'
                  : 'text-stone-600 hover:bg-stone-200/60'
              }`}
            >
              <span className="text-[10px] text-stone-400 mt-0.5 tabular-nums w-5 shrink-0">
                {String(c.idx + 1).padStart(2, '0')}
              </span>
              <span className="line-clamp-2 leading-snug flex-1">{c.title}</span>
              {(c.notes_count || 0) > 0 && (
                <span
                  title={`本章有 ${c.notes_count} 条划线/想法`}
                  className="shrink-0 mt-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 text-amber-800 tabular-nums"
                >
                  {c.notes_count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="p-3 border-t border-stone-200/80 flex items-center justify-between text-xs text-stone-600">
        <button
          onClick={() => {
            setDrawerOpen(false);
            onOpenSettings();
          }}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-stone-200/60 cursor-pointer"
        >
          <Settings className="w-4 h-4" />
          <span>{user.displayName} · AI 设置</span>
        </button>
        <button
          onClick={onLogout}
          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-stone-500 hover:text-red-600 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>退出</span>
        </button>
      </div>
    </div>
  );

  const hideMobileChrome = false;

  return (
    <div
      className={`h-[100dvh] w-full flex flex-col overflow-hidden ${
        isDarkChrome ? 'bg-[#171719] text-stone-100' : 'bg-[#faf8f5] text-stone-900'
      }`}
    >
      {/* Ultra-Clean Minimal Header (auto-hides in WeRead immersive mode on mobile) */}
      <header
        className={`h-12 shrink-0 border-b px-3 lg:px-4 items-center justify-between gap-2 z-20 transition-colors ${
          hideMobileChrome ? 'hidden lg:flex' : 'flex'
        } ${
          isDarkChrome
            ? 'bg-[#1e1e21] border-stone-800 text-stone-100'
            : 'bg-white border-stone-200/70 text-stone-900'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            onClick={() => guardUnsavedDisc(() => handleBackToShelf())}
            aria-label="返回书架"
            title="返回书架"
            className={`p-1.5 -ml-1 rounded-lg shrink-0 flex items-center gap-0.5 text-xs font-medium cursor-pointer ${
              isDarkChrome ? 'text-stone-300 hover:bg-stone-800' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            <ChevronLeft className="w-4 h-4" />
            <span className="hidden sm:inline">书架</span>
          </button>
          {books.length > 0 && (
            <button
              onClick={() => setDrawerOpen(true)}
              aria-label="打开目录"
              className={`lg:hidden p-1.5 rounded-lg shrink-0 cursor-pointer ${
                isDarkChrome ? 'text-stone-200 hover:bg-stone-800' : 'text-stone-700 hover:bg-stone-100'
              }`}
            >
              <Menu className="w-4 h-4" />
            </button>
          )}
          <span
            className={`text-sm font-medium truncate ${
              isDarkChrome ? 'text-stone-100' : 'text-stone-800'
            }`}
          >
            {bookDetail ? bookDetail.title : '共读 · AI 精读'}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* Full-book Search */}
          {books.length > 0 && (
            <button
              onClick={() => {
                setShowAppearance(false);
                setSearchOpen(true);
              }}
              title="全书搜索"
              className={`p-2 rounded-lg text-xs cursor-pointer ${
                isDarkChrome ? 'text-stone-300 hover:bg-stone-800' : 'text-stone-600 hover:bg-stone-100'
              }`}
            >
              <Search className="w-4 h-4" />
            </button>
          )}

          {/* Reader Appearance Toggle (Aa) */}
          {books.length > 0 && (
            <div className="relative">
              <button
                onClick={() => setShowAppearance((v) => !v)}
                title="字号与主题"
                className={`p-2 rounded-lg text-xs font-medium cursor-pointer ${
                  showAppearance
                    ? 'bg-amber-100 text-amber-900'
                    : isDarkChrome
                      ? 'text-stone-300 hover:bg-stone-800'
                      : 'text-stone-600 hover:bg-stone-100'
                }`}
              >
                <Type className="w-4 h-4" />
              </button>
              {showAppearance && (
                <div className="absolute right-0 mt-2 w-60 bg-white text-stone-900 border border-stone-200 rounded-2xl shadow-xl p-4 space-y-3.5 z-50">
                  <div>
                    <p className="text-[11px] font-medium text-stone-500 mb-2">翻页方式</p>
                    <div className="grid grid-cols-2 gap-1.5 text-xs">
                      <button
                        onClick={() => {
                          flushPendingScrollLocal(true);
                          if (activeBookId && chapter) {
                            const latest = readLocalChapterPosition(activeBookId, chapter.idx);
                            if (latest) setChapterInitialPos(latest);
                          }
                          setStartAtLastPage(false);
                          setReadingMode('paged');
                        }}
                        className={`py-1.5 rounded-lg border font-medium cursor-pointer ${
                          readingMode === 'paged'
                            ? 'bg-stone-900 text-white border-stone-900'
                            : 'bg-stone-50 text-stone-700 border-stone-200'
                        }`}
                      >
                        左右翻页
                      </button>
                      <button
                        onClick={() => {
                          lastScrollRestoredKeyRef.current = '';
                          setStartAtLastPage(false);
                          setReadingMode('scroll');
                          setChromeVisible(true);
                        }}
                        className={`py-1.5 rounded-lg border font-medium cursor-pointer ${
                          readingMode === 'scroll'
                            ? 'bg-stone-900 text-white border-stone-900'
                            : 'bg-stone-50 text-stone-700 border-stone-200'
                        }`}
                      >
                        上下滚动
                      </button>
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-stone-500 mb-2">阅读字号</p>
                    <div className="grid grid-cols-4 gap-1.5">
                      {FONT_SIZES.map((sz) => (
                        <button
                          key={sz}
                          onClick={() => setFontSize(sz)}
                          className={`py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                            fontSize === sz
                              ? 'bg-stone-900 text-white border-stone-900'
                              : 'bg-stone-50 text-stone-700 border-stone-200'
                          }`}
                        >
                          {sz}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-stone-500 mb-2">阅读主题</p>
                    <div className="grid grid-cols-3 gap-1.5 text-xs">
                      <button
                        onClick={() => setReaderTheme('paper')}
                        className={`py-1.5 rounded-lg border flex items-center justify-center gap-1 cursor-pointer ${
                          readerTheme === 'paper'
                            ? 'border-amber-600 bg-[#faf8f5] text-amber-900 font-medium'
                            : 'border-stone-200 bg-[#faf8f5] text-stone-600'
                        }`}
                      >
                        <FileText className="w-3.5 h-3.5" />
                        暖纸
                      </button>
                      <button
                        onClick={() => setReaderTheme('light')}
                        className={`py-1.5 rounded-lg border flex items-center justify-center gap-1 cursor-pointer ${
                          readerTheme === 'light'
                            ? 'border-amber-600 bg-white text-stone-900 font-medium'
                            : 'border-stone-200 bg-white text-stone-600'
                        }`}
                      >
                        <Sun className="w-3.5 h-3.5" />
                        纯白
                      </button>
                      <button
                        onClick={() => setReaderTheme('dark')}
                        className={`py-1.5 rounded-lg border flex items-center justify-center gap-1 cursor-pointer ${
                          readerTheme === 'dark'
                            ? 'border-amber-500 bg-stone-900 text-amber-200 font-medium'
                            : 'border-stone-200 bg-stone-800 text-stone-300'
                        }`}
                      >
                        <Moon className="w-3.5 h-3.5" />
                        夜间
                      </button>
                    </div>
                  </div>
                  <div className="pt-2.5 border-t border-stone-100 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium text-stone-700">书友热门划线</p>
                      <p className="text-[10px] text-stone-400">正文虚线与书友想法</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={showPopularHighlights}
                      onClick={() => {
                        setShowPopularHighlights((v) => {
                          const next = !v;
                          localStorage.setItem('show_popular_highlights', next ? '1' : '0');
                          return next;
                        });
                      }}
                      className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer ${
                        showPopularHighlights ? 'bg-amber-600' : 'bg-stone-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                          showPopularHighlights ? 'translate-x-4.5' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Desktop Right-Panel Focus Toggle */}
          {books.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setRightPanelOpen((v) => {
                  const next = !v;
                  localStorage.setItem('workbench_right_panel', next ? '1' : '0');
                  return next;
                });
              }}
              title={rightPanelOpen ? '收起右侧栏，专注阅读' : '展开笔记与讨论栏'}
              className={`hidden lg:flex p-2 rounded-lg text-xs font-medium cursor-pointer ${
                isDarkChrome
                  ? 'text-stone-300 hover:bg-stone-800'
                  : 'text-stone-600 hover:bg-stone-100'
              }`}
            >
              {rightPanelOpen ? (
                <PanelRightClose className="w-4 h-4" />
              ) : (
                <PanelRightOpen className="w-4 h-4" />
              )}
            </button>
          )}

          {/* Desktop subtle actions (on mobile these live inside the drawer to keep reading screen spotless) */}
          <button
            onClick={onOpenUpload}
            title="添加新书"
            className="hidden lg:flex px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 rounded-lg items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>添加书籍</span>
          </button>
          <button
            onClick={() => onOpenSettings('account')}
            title="AI 模型与个人设置"
            className="hidden lg:flex px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 rounded-lg items-center gap-1.5 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>{user.displayName}</span>
          </button>
        </div>
      </header>

      {/* Subtle 2px Reading Progress Bar */}
      {books.length > 0 && chapter && (
        <div className={`h-[2px] w-full shrink-0 ${isDarkChrome ? 'bg-stone-800' : 'bg-stone-200/50'}`}>
          <div
            className="h-full bg-amber-600 transition-all duration-150"
            style={{ width: `${readProgress}%` }}
          />
        </div>
      )}

      {/* Mobile Slide-Over Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[80vw] max-w-xs h-full shadow-2xl relative z-10">{renderSidebarContent()}</div>
          <div
            onClick={() => setDrawerOpen(false)}
            className="flex-1 bg-stone-900/40 backdrop-blur-[1px]"
          />
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-16 left-1/2 -translate-x-1/2 lg:left-auto lg:translate-x-0 lg:bottom-5 lg:right-5 z-50 px-4 py-2 rounded-xl text-xs font-medium shadow-lg border max-w-[90vw] text-center pointer-events-none ${
            toast.type === 'err'
              ? 'bg-red-50 text-red-800 border-red-200'
              : 'bg-stone-900 text-white border-stone-800'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Empty State */}
      {books.length === 0 ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md text-center space-y-4">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center">
              <BookOpen className="w-7 h-7" />
            </div>
            <h2 className="text-xl font-semibold text-stone-900">你的书房还是空的</h2>
            <p className="text-sm text-stone-500 leading-relaxed">
              上传 EPUB、PDF、TXT 或直接粘贴文章。边读边划词讨论或写下想法，读完一章让 AI 统一整章审阅。
            </p>
            <button
              onClick={onOpenUpload}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-sm font-medium cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              添加第一本书
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden relative">
          {/* Desktop Left Sidebar */}
          <aside className="w-64 shrink-0 border-r border-stone-200/80 hidden lg:flex flex-col">
            {renderSidebarContent()}
          </aside>

          {/* Center: Focused Distraction-Free Reader (WeRead Paged OR Scroll mode) */}
          <main
            ref={readingMode === 'scroll' ? readerRef : undefined}
            onScroll={readingMode === 'scroll' ? handleReaderScroll : undefined}
            onClick={() => showAppearance && setShowAppearance(false)}
            className={`flex-1 min-w-0 relative ${theme.bg} ${
              readingMode === 'paged' ? 'overflow-hidden' : 'overflow-y-auto px-5 sm:px-10 lg:px-12 py-6 lg:py-8'
            } ${mobileTab === 'read' ? 'block' : 'hidden lg:block'}`}
          >
            {chapter ? (
              readingMode === 'paged' ? (
                <PaginatedReader
                  bookId={activeBookId}
                  chapter={chapter}
                  totalChapters={chapters.length}
                  paragraphs={paragraphs}
                  fontSize={fontSize}
                  theme={theme}
                  navNonce={chapterNavNonce}
                  startAtLastPage={startAtLastPage}
                  initialPosition={chapterInitialPos}
                  jumpTarget={jumpTarget}
                  popularHighlights={showPopularHighlights ? popularHighlights : []}
                  onSelectPopularHighlight={openInlinePopularHighlight}
                  userNotes={notes}
                  onSelectUserNote={openUserNoteModal}
                  onViewAiWhispers={handleViewAiWhispers}
                  onAskAiChapter={() => void handleReviewChapter()}
                  onPrevChapter={() => loadChapter(activeBookId, chapter.idx - 1, { type: 'end' })}
                  onNextChapter={() => loadChapter(activeBookId, chapter.idx + 1, { type: 'start' })}
                  onToggleChrome={() => {}}
                  onZoomImage={(src) => setZoomImg(src)}
                  onProgressChange={setReadProgress}
                  onPositionChange={handlePagedPositionChange}
                  readerContainerRef={readerRef}
                />
              ) : (
                <article className="max-w-2xl mx-auto pb-24 lg:pb-14">
                <div className={`mb-6 pb-4 border-b ${theme.border}`}>
                  <p className={`text-xs ${theme.muted} mb-1.5`}>
                    第 {chapter.idx + 1} / {chapters.length} 章
                  </p>
                  <h1 className={`text-xl sm:text-2xl font-semibold ${theme.title} leading-snug`}>
                    {chapter.title}
                  </h1>
                </div>

                {/* Indexed Paragraphs & Inline EPUB Images */}
                <div style={{ fontSize: `${fontSize}px` }} className={`reader-prose ${theme.text} space-y-5`}>
                  {paragraphs.map((para, pIdx) => {
                    const imgMatch = para.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
                    if (imgMatch) {
                      const [, alt, src] = imgMatch;
                      return (
                        <figure key={pIdx} data-pidx={pIdx} className="my-4 flex flex-col items-center">
                          <img
                            src={src}
                            alt={alt || '插图'}
                            loading="lazy"
                            onClick={() => setZoomImg(src)}
                            className="max-w-full max-h-[65vh] rounded-xl border border-stone-200/70 shadow-xs cursor-zoom-in object-contain bg-white/80"
                          />
                          {alt && alt !== '插图' && alt.length > 2 && !/^\d+$/.test(alt) && (
                            <figcaption className={`mt-1.5 text-xs ${theme.muted} text-center`}>
                              {alt}
                            </figcaption>
                          )}
                        </figure>
                      );
                    }
                    if (/^\s*-{3,}\s*$/.test(para)) {
                      return (
                        <div
                          key={pIdx}
                          data-pidx={pIdx}
                          aria-hidden="true"
                          className={`my-7 text-center tracking-[0.6em] text-sm select-none opacity-45 ${theme.muted}`}
                        >
                          ···
                        </div>
                      );
                    }
                    if (/^>\s?/.test(para)) {
                      const quoteLines = parseBlockquoteLines(para);
                      return (
                        <blockquote
                          key={pIdx}
                          data-pidx={pIdx}
                          className="my-5 pl-4 py-1 border-l-2 border-amber-700/35 reader-serif space-y-2 opacity-90"
                        >
                          {quoteLines.map((line, li) => (
                            <p key={li} className="!mb-0 leading-relaxed">
                              {renderTextWithSpans(
                                line,
                                scrollHighlightMap.get(highlightKey(pIdx, li)),
                                openInlinePopularHighlight,
                                openUserNoteModal
                              )}
                            </p>
                          ))}
                        </blockquote>
                      );
                    }
                    return (
                      <p key={pIdx} data-pidx={pIdx}>
                        {renderTextWithSpans(
                          para,
                          scrollHighlightMap.get(highlightKey(pIdx)),
                          openInlinePopularHighlight,
                          openUserNoteModal
                        )}
                      </p>
                    );
                  })}
                </div>

                {(() => {
                  const aiCount = notes.filter((n) => Boolean(n.ai_review && n.ai_review.trim())).length;
                  if (aiCount === 0) return null;
                  return (
                    <div className="mt-8 rounded-xl border border-indigo-200/70 bg-indigo-50/60 px-4 py-3 text-xs text-indigo-950 flex flex-wrap items-center justify-between gap-2 font-sans select-none">
                      <span>
                        <span className="text-indigo-500 mr-1">✦</span>
                        AI 在本章的 <strong>{aiCount}</strong> 处想法下悄悄留了眉批
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={handleViewAiWhispers}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium cursor-pointer"
                        >
                          去看看
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleReviewChapter()}
                          className="px-2.5 py-1 rounded-lg border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-900 text-[11px] font-medium cursor-pointer"
                        >
                          给 AI 看看整章
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* Chapter Footer Nav */}
                <div className={`mt-12 pt-5 border-t ${theme.border} flex items-center justify-between gap-3`}>
                  <button
                    disabled={chapter.idx <= 0}
                    onClick={() => loadChapter(activeBookId, chapter.idx - 1)}
                    className={`px-3.5 py-2.5 rounded-xl text-xs font-medium border disabled:opacity-35 flex items-center gap-1 cursor-pointer ${theme.btn}`}
                  >
                    <ChevronLeft className="w-4 h-4" />
                    上一章
                  </button>
                  <button
                    onClick={() => void handleReviewChapter()}
                    className={`px-3.5 py-2.5 rounded-xl text-xs font-medium border cursor-pointer ${theme.btn}`}
                  >
                    给 AI 看看
                  </button>
                  <button
                    disabled={chapter.idx >= chapters.length - 1}
                    onClick={() => loadChapter(activeBookId, chapter.idx + 1)}
                    className="px-4 py-2.5 rounded-xl text-xs font-medium bg-amber-700 text-white hover:bg-amber-800 disabled:opacity-35 flex items-center gap-1 cursor-pointer"
                  >
                    下一章
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </article>
              )
            ) : (
              <div className={`h-full flex items-center justify-center text-sm ${theme.muted}`}>
                正在加载章节内容...
              </div>
            )}

            {/* Highlight Action Popover: Desktop floats near cursor/selection; Mobile docks cleanly above bottom bar */}
            {selectedQuote && !thoughtSheetOpen && (
              <>
                {/* Desktop: Positioned right above/below the selected text */}
                {selectionPos && (
                  <div
                    style={{
                      left: `${selectionPos.x}px`,
                      top: `${selectionPos.y}px`,
                      transform:
                        selectionPos.placement === 'above'
                          ? 'translate(-50%, -100%)'
                          : 'translate(-50%, 0)',
                    }}
                    className="hidden lg:flex fixed z-40 items-center gap-1 bg-stone-900/95 text-white rounded-xl shadow-2xl px-2 py-1.5 border border-stone-700/80 backdrop-blur-sm"
                  >
                    <button
                      type="button"
                      disabled={savingNote}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleQuickHighlight(selectedQuote, selectedParagraphIdx)}
                      className="px-2.5 py-1.5 hover:bg-stone-700/90 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Highlighter className="w-3.5 h-3.5 text-amber-400" />
                      仅划线
                    </button>
                    <div className="w-px h-4 bg-stone-700" />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setNoteQuote(selectedQuote);
                        setNoteParagraphIdx(selectedParagraphIdx);
                        clearSelection();
                        setThoughtSheetOpen(true);
                      }}
                      className="px-2.5 py-1.5 bg-amber-600 hover:bg-amber-500 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <PenLine className="w-3.5 h-3.5" />
                      写个想法
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setChatQuote(selectedQuote);
                        setChatParagraphIdx(selectedParagraphIdx);
                        clearSelection();
                        switchPanel('discuss');
                      }}
                      className="px-2.5 py-1.5 bg-stone-700 hover:bg-stone-600 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      讨论
                    </button>
                    <button
                      type="button"
                      onClick={clearSelection}
                      aria-label="关闭划词浮条"
                      className="p-1 text-stone-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Mobile: Clean bottom-docked bar (avoids colliding with native iOS/Android selection menu) */}
                <div className="lg:hidden fixed bottom-16 left-1/2 -translate-x-1/2 z-40 w-[94vw] max-w-md bg-stone-900 text-white rounded-2xl shadow-2xl px-2.5 py-2 flex items-center justify-between gap-1.5 border border-stone-700/80">
                  <button
                    type="button"
                    disabled={savingNote}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleQuickHighlight(selectedQuote, selectedParagraphIdx)}
                    className="flex-1 py-1.5 bg-stone-800 hover:bg-stone-700 rounded-lg text-xs font-medium flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Highlighter className="w-3.5 h-3.5 text-amber-400" />
                    仅划线
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setNoteQuote(selectedQuote);
                      setNoteParagraphIdx(selectedParagraphIdx);
                      clearSelection();
                      setThoughtSheetOpen(true);
                    }}
                    className="flex-1 py-1.5 bg-amber-600 hover:bg-amber-500 rounded-lg text-xs font-medium flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <PenLine className="w-3.5 h-3.5" />
                    写个想法
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setChatQuote(selectedQuote);
                      setChatParagraphIdx(selectedParagraphIdx);
                      clearSelection();
                      switchPanel('discuss');
                    }}
                    className="flex-1 py-1.5 bg-stone-700 hover:bg-stone-600 rounded-lg text-xs font-medium flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    讨论
                  </button>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="p-1.5 text-stone-400 hover:text-white cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </>
            )}
          </main>

          {/* Right Panel: Notes / Discussion */}
          <section
            className={`w-full lg:w-[410px] xl:w-[450px] lg:shrink-0 bg-white lg:border-l border-stone-200/80 flex-col min-h-0 min-w-0 text-stone-900 ${
              mobileTab !== 'read'
                ? rightPanelOpen
                  ? 'flex'
                  : 'flex lg:hidden'
                : rightPanelOpen
                  ? 'hidden lg:flex'
                  : 'hidden'
            }`}
          >
            {/* Desktop 2-Tab Header with Close Button */}
            <div className="hidden lg:flex items-center border-b border-stone-200/80 text-xs font-medium shrink-0">
              <div className="flex-1 grid grid-cols-2">
                {(
                  [
                    { id: 'review', label: '笔记', icon: PenLine },
                    { id: 'discuss', label: '讨论', icon: MessageSquare },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = rightTab === t.id;
                  return (
                    <button
                      key={t.id}
                      onClick={() => setRightTab(t.id)}
                      className={`py-3 flex items-center justify-center gap-1.5 border-b-2 transition cursor-pointer ${
                        active
                          ? 'border-amber-700 text-amber-900 bg-amber-50/40'
                          : 'border-transparent text-stone-500 hover:text-stone-800'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => {
                  setRightPanelOpen(false);
                  localStorage.setItem('workbench_right_panel', '0');
                }}
                title="收起笔记与讨论栏，专注阅读"
                aria-label="关闭右侧栏"
                className="px-3 py-3 text-stone-400 hover:text-stone-700 hover:bg-stone-100/70 transition cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tab 1: Chapter & Book Notes with Inline AI Commentary */}
            {rightTab === 'review' && (
              <div className="flex-1 flex flex-col min-h-0">
                {/* Compact Chapter Review Action Bar */}
                <div className="p-3.5 sm:p-4 border-b border-stone-100 bg-stone-50/60 flex items-center justify-between gap-2 shrink-0">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-stone-900 truncate">
                      本章 {notes.length} 条划线与想法
                    </p>
                    <p className="text-[11px] text-stone-400 truncate">
                      读完本章后可交给 AI 一起看，眉批自动贴回划线
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {chapterReview?.review_md && !reviewingChapter && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveDiscId('');
                          setDraftDiscMessages([{ role: 'assistant', content: chapterReview.review_md }]);
                          switchPanel('discuss');
                        }}
                        className="px-2.5 py-2 text-xs font-medium text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 rounded-xl cursor-pointer"
                      >
                        上次点评
                      </button>
                    )}
                    <button
                      onClick={handleReviewChapter}
                      disabled={reviewingChapter || sendingChat || notes.length === 0}
                      className="px-3.5 py-2 text-xs font-medium bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white rounded-xl flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {reviewingChapter ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                      )}
                      {reviewingChapter ? '正在看...' : '给 AI 看看'}
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-4">
                  {/* Quick Add Chapter Thought */}
                  <form onSubmit={handleSaveNote} className="space-y-2">
                    <textarea
                      rows={2}
                      value={noteThought}
                      onChange={(e) => setNoteThought(e.target.value)}
                      placeholder="补充一条本章想法…（也可以在阅读页划词直接写想法）"
                      className="w-full px-3 py-2 text-sm lg:text-xs rounded-xl border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:border-amber-600 resize-none"
                    />
                    {noteThought.trim() && (
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={savingNote}
                          className="px-3.5 py-1.5 text-xs font-medium bg-stone-900 hover:bg-stone-800 text-white rounded-lg cursor-pointer"
                        >
                          {savingNote ? '保存中...' : '保存想法'}
                        </button>
                      </div>
                    )}
                  </form>

                  {/* Scope Switcher: Current Chapter vs Entire Book */}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <div className="inline-flex bg-stone-100 rounded-lg p-0.5 text-[11px] font-medium">
                      <button
                        type="button"
                        onClick={() => setNotesScope('chapter')}
                        className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                          notesScope === 'chapter'
                            ? 'bg-white text-stone-900 shadow-xs'
                            : 'text-stone-500 hover:text-stone-800'
                        }`}
                      >
                        本章 ({notes.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setNotesScope('book')}
                        className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                          notesScope === 'book'
                            ? 'bg-white text-stone-900 shadow-xs'
                            : 'text-stone-500 hover:text-stone-800'
                        }`}
                      >
                        全书 ({allBookNotes.length})
                      </button>
                    </div>
                  </div>

                  {/* Clean List of Chapter / Book Highlights & Thoughts */}
                  <div className="space-y-2.5">
                    {(() => {
                      const displayedNotes = notesScope === 'chapter' ? notes : allBookNotes;
                      if (displayedNotes.length === 0) {
                        return (
                          <div className="text-center py-8 space-y-2.5">
                            <p className="text-xs text-stone-400">
                              {notesScope === 'chapter'
                                ? '本章还没有划线或想法，在阅读页选中文字即可划线或写想法。'
                                : '全书还没有任何划线或想法。'}
                            </p>
                            {notesScope === 'chapter' && allBookNotes.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setNotesScope('book')}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200/80 text-xs font-medium cursor-pointer"
                              >
                                查看全书已导入的 {allBookNotes.length} 条划线与想法
                              </button>
                            )}
                          </div>
                        );
                      }
                      return displayedNotes.map((n, i) => {
                        const chTitle = chapters.find((c) => c.idx === n.chapter_idx)?.title;
                        return (
                          <div
                            key={n.id}
                            data-note-id={n.id}
                            className={`rounded-xl border p-3.5 space-y-2 bg-white transition-all duration-300 ${
                              flashNoteId === n.id
                                ? 'border-indigo-400 ring-2 ring-indigo-300/70 bg-indigo-50/30'
                                : 'border-stone-200/80'
                            }`}
                          >
                            {notesScope === 'book' && (
                              <button
                                type="button"
                                onClick={() => {
                                  loadChapter(
                                    activeBookId,
                                    n.chapter_idx,
                                    typeof n.paragraph_idx === 'number'
                                      ? { type: 'paragraph', pIdx: n.paragraph_idx }
                                      : { type: 'start' }
                                  );
                                  setMobileTab('read');
                                }}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 hover:text-amber-950 bg-amber-50/80 hover:bg-amber-100/80 px-2 py-0.5 rounded-md cursor-pointer max-w-full"
                              >
                                <span className="truncate">
                                  第 {n.chapter_idx + 1} 章{chTitle ? ` · ${chTitle}` : ''}
                                </span>
                              </button>
                            )}
                            {n.quote && (
                              <button
                                type="button"
                                onClick={() => {
                                  loadChapter(
                                    activeBookId,
                                    n.chapter_idx,
                                    typeof n.paragraph_idx === 'number'
                                      ? { type: 'paragraph', pIdx: n.paragraph_idx }
                                      : { type: 'start' }
                                  );
                                  setMobileTab('read');
                                }}
                                title="点击跳转到正文对应段落"
                                className="w-full text-left text-xs text-stone-500 hover:text-stone-800 bg-stone-50 hover:bg-amber-50/60 border-l-2 border-amber-500/70 pl-2.5 pr-2 py-1.5 rounded-r transition cursor-pointer"
                              >
                                {n.quote}
                              </button>
                            )}
                            {n.thought?.trim() ? (
                              <p className="text-sm text-stone-900 whitespace-pre-wrap leading-relaxed">
                                {n.thought}
                              </p>
                            ) : (
                              <span className="inline-block text-[11px] text-amber-800 bg-amber-50 border border-amber-200/70 px-2 py-0.5 rounded-full">
                                纯划线
                              </span>
                            )}
                            {n.ai_review?.trim() && (
                              <div className="rounded-xl bg-indigo-50/75 border border-indigo-200/80 p-3 space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[11px] font-semibold text-indigo-900 flex items-center gap-1">
                                    <Sparkles className="w-3 h-3 text-indigo-600" />
                                    AI 点评
                                  </span>
                                  {renderVerdictBadge(n.review_verdict)}
                                </div>
                                <div className="md-body text-xs text-indigo-950/90 leading-relaxed">
                                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{n.ai_review}</ReactMarkdown>
                                </div>
                              </div>
                            )}
                            <div className="flex items-center justify-between text-[11px] text-stone-400 pt-0.5">
                              <span>
                                #{displayedNotes.length - i}
                                {typeof n.paragraph_idx === 'number' ? ` · 第 ${n.paragraph_idx + 1} 段` : ''}
                              </span>
                              <button
                                onClick={() => handleDeleteNote(n.id)}
                                className="text-stone-400 hover:text-red-600 p-1 cursor-pointer"
                                title="删除"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              </div>
            )}

            {/* Tab 2: Unified Book & Chapter Discussion */}
            {rightTab === 'discuss' && (
              <div className="flex-1 flex flex-col min-h-0">
                <div className="px-3 py-2 border-b border-stone-100 flex items-center gap-1.5 bg-stone-50/50 shrink-0">
                  <select
                    value={activeDiscId}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      guardUnsavedDisc(() => {
                        setActiveDiscId(nextVal);
                        if (!nextVal) setDraftDiscMessages([]);
                      });
                    }}
                    className="flex-1 min-w-0 text-xs bg-white border border-stone-200 rounded-lg px-2.5 py-1.5 focus:outline-none"
                  >
                    <option value="">
                      {draftDiscMessages.length > 0 ? '当前临时对话（未保存）' : '+ 开启新讨论'}
                    </option>
                    {discussions.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.saved ? '★ ' : ''}
                        {d.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={sendingChat}
                    onClick={() => guardUnsavedDisc(() => void handleOpenBookChat())}
                    title="让 AI 结合你在本书的全部划线与想法主动发起话题"
                    className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-40"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    聊聊本书
                  </button>
                  {!activeDisc && draftDiscMessages.length > 0 && (
                    <button
                      type="button"
                      onClick={handleSaveDraftDiscussion}
                      disabled={savingDraftDisc || sendingChat}
                      title="保存对话、自动命名并沉淀洞见"
                      className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {savingDraftDisc ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <BookmarkCheck className="w-3.5 h-3.5" />
                      )}
                      保存
                    </button>
                  )}
                  {activeDisc && (
                    <button
                      type="button"
                      onClick={() => handleSaveDiscussion(activeDisc.id)}
                      disabled={savingDiscId === activeDisc.id}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {savingDiscId === activeDisc.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <BookmarkCheck className="w-3.5 h-3.5" />
                      )}
                      {activeDisc.saved ? '已沉淀' : '保存'}
                    </button>
                  )}
                  {(activeDisc || draftDiscMessages.length > 0) && (
                    <button
                      type="button"
                      disabled={sendingChat}
                      onClick={() =>
                        guardUnsavedDisc(() => {
                          setActiveDiscId('');
                          setDraftDiscMessages([]);
                          setChatQuote('');
                          setChatParagraphIdx(null);
                        })
                      }
                      title="退出当前对话"
                      className="p-1.5 text-stone-400 hover:text-stone-700 hover:bg-stone-200/70 rounded-lg shrink-0 cursor-pointer disabled:opacity-40"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-3">
                  {activeDisc?.summary && (
                    <div className="text-xs bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 text-emerald-950">
                      <p className="font-semibold mb-1">★ 沉淀摘要</p>
                      <div className="md-body">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{activeDisc.summary}</ReactMarkdown>
                      </div>
                    </div>
                  )}

                  {(() => {
                    const displayDiscMsgs = activeDisc ? activeDisc.messages : draftDiscMessages;
                    if (displayDiscMsgs.length === 0 && !pendingUserMsg && !sendingChat) {
                      return (
                        <div className="py-10 px-4 text-center space-y-4">
                          <div className="space-y-1.5 text-xs text-stone-400">
                            <p className="text-stone-600 font-medium">随时围绕本章划词或整本书展开讨论</p>
                            <p>普通聊天默认不留档，点击上方「保存」或告诉 AI 保存才会命名沉淀。</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleOpenBookChat()}
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-medium shadow-xs cursor-pointer"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            让 AI 主动聊聊本书
                          </button>
                        </div>
                      );
                    }
                    return (
                      <>
                        {displayDiscMsgs.map((m, idx) => (
                          <div
                            key={idx}
                            className={`rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed ${
                              m.role === 'user'
                                ? 'bg-stone-900 text-stone-50 ml-8'
                                : 'bg-stone-100/90 text-stone-800 mr-3'
                            }`}
                          >
                            {m.role === 'user' ? (
                              <div className="whitespace-pre-wrap">{m.content}</div>
                            ) : (
                              <div className="md-body">
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                              </div>
                            )}
                          </div>
                        ))}

                        {pendingUserMsg && (
                          <div className="rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed bg-stone-900 text-stone-50 ml-8 whitespace-pre-wrap">
                            {pendingUserMsg}
                          </div>
                        )}

                        {sendingChat && (
                          <div className="rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed bg-stone-100/90 text-stone-800 mr-3">
                            {streamingReply.replace(/\n*```json[\s\S]*$/i, '').trim() ? (
                              <div className="md-body">
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                  {streamingReply.replace(/\n*```json[\s\S]*$/i, '').trim()}
                                </ReactMarkdown>
                              </div>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-stone-500">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                {reviewingChapter ? 'AI 正在通读你这章的划线并写眉批…' : '思考中…'}
                              </span>
                            )}
                          </div>
                        )}
                        <div ref={chatEndRef} />
                      </>
                    );
                  })()}
                </div>

                <form onSubmit={handleSendChat} className="p-3 border-t border-stone-200/80 space-y-2 bg-white shrink-0">
                  {chatQuote && (
                    <div className="relative text-[11px] bg-amber-50 border-l-2 border-amber-600 px-2.5 py-1.5 rounded-r pr-6 text-stone-600 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-amber-900">
                          已定位原文{chatParagraphIdx !== null ? `（第 ${chatParagraphIdx + 1} 段及上下文）` : ''}
                        </span>
                      </div>
                      <p className="line-clamp-2">{chatQuote}</p>
                      <div className="flex gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() =>
                            sendDiscussionMessage('请结合上下文解析这段话的核心含义与隐含前提。', chatQuote, chatParagraphIdx)
                          }
                          className="text-[11px] px-2 py-0.5 rounded bg-amber-200/70 hover:bg-amber-200 text-amber-950 font-medium cursor-pointer"
                        >
                          一键解析这段话
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setChatQuote('');
                          setChatParagraphIdx(null);
                        }}
                        className="absolute top-1.5 right-1.5 text-stone-400 hover:text-stone-700 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <input
                      ref={chatInputRef}
                      type="text"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="输入你的问题或想法..."
                      className="flex-1 min-w-0 px-3 py-2 text-sm lg:text-xs rounded-xl border border-stone-200 focus:outline-none focus:border-amber-600"
                    />
                    <button
                      type="submit"
                      disabled={sendingChat || !chatInput.trim()}
                      className="px-3.5 py-2 bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white rounded-xl shrink-0 cursor-pointer"
                    >
                      {sendingChat ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Inline Thought Bottom Sheet (Write a thought without leaving the reader!) */}
      {thoughtSheetOpen && (
        <div className="fixed inset-0 z-50 bg-stone-900/40 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSaveNote}
            className="w-full max-w-lg bg-white text-stone-900 rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl p-5 space-y-3.5 safe-bottom"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-stone-900">写下你的想法</h3>
              <button
                type="button"
                onClick={() => setThoughtSheetOpen(false)}
                className="text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {noteQuote && (
              <div className="text-xs text-stone-600 bg-amber-50/80 border-l-2 border-amber-600 px-3 py-2 rounded-r-lg max-h-24 overflow-y-auto">
                {noteQuote}
              </div>
            )}
            <textarea
              autoFocus
              rows={4}
              value={noteThought}
              onChange={(e) => setNoteThought(e.target.value)}
              placeholder="这段话让你想到什么？你认同还是质疑？写完后可继续阅读，读完本章再统一整章审阅。"
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-stone-200 focus:outline-none focus:border-amber-600 resize-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setThoughtSheetOpen(false)}
                className="px-4 py-2 text-xs text-stone-600 hover:bg-stone-100 rounded-lg cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingNote || !noteThought.trim()}
                className="px-5 py-2 text-xs font-medium bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white rounded-xl cursor-pointer"
              >
                {savingNote ? '保存中...' : '保存想法并继续阅读'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Ultra-Clean 3-Tab Mobile Bottom Navigation (auto-hides in WeRead immersive mode) */}
      {books.length > 0 && (
        <nav
          className={`lg:hidden shrink-0 border-t grid-cols-3 safe-bottom z-30 transition-colors ${
            hideMobileChrome ? 'hidden' : 'grid'
          } ${
            isDarkChrome ? 'bg-[#1e1e21] border-stone-800' : 'bg-white border-stone-200/80'
          }`}
        >
          {(
            [
              { id: 'read', label: '阅读', icon: BookOpen },
              { id: 'review', label: bookDetail?.learning_style === 'fiction' ? '共读' : '审阅', icon: PenLine },
              { id: 'discuss', label: '讨论', icon: MessageSquare },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = mobileTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => switchPanel(item.id)}
                className={`py-2 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
                  active
                    ? isDarkChrome
                      ? 'text-amber-400'
                      : 'text-amber-800'
                    : isDarkChrome
                      ? 'text-stone-400'
                      : 'text-stone-500'
                }`}
              >
                <Icon className={`w-5 h-5 ${active ? 'stroke-[2.2]' : 'stroke-[1.75]'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {showBookSettings && bookDetail && (
        <BookSettingsModal
          book={bookDetail}
          onClose={() => setShowBookSettings(false)}
          onJumpToChapter={(chapIdx) => loadChapter(bookDetail.id, chapIdx, { type: 'start' })}
          onUpdated={(updated) => {
            setBookDetail(updated);
            onRefreshBooks();
            showToast('已更新本书精读偏好');
          }}
        />
      )}

      {pendingDiscardAction && (
        <div
          onClick={() => setPendingDiscardAction(null)}
          className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs bg-white rounded-2xl border border-stone-200 shadow-2xl p-5 space-y-3.5"
          >
            <h3 className="text-sm font-semibold text-stone-900">未保存的对话将自动丢弃</h3>
            <p className="text-xs text-stone-500 leading-relaxed">
              普通讨论默认不写入历史列表。如果你想保留这段对话并自动起名沉淀，可以点击「保存对话并继续」。（此提示仅显示一次）
            </p>
            <div className="space-y-1.5 pt-1">
              <button
                type="button"
                disabled={savingDraftDisc}
                onClick={async () => {
                  localStorage.setItem(DISCARD_WARN_KEY, '1');
                  const ok = await handleSaveDraftDiscussion();
                  const act = pendingDiscardAction;
                  setPendingDiscardAction(null);
                  if (ok) act();
                }}
                className="w-full py-2 px-3 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-medium cursor-pointer"
              >
                {savingDraftDisc ? '保存中...' : '保存对话并继续'}
              </button>
              <button
                type="button"
                onClick={() => {
                  localStorage.setItem(DISCARD_WARN_KEY, '1');
                  const act = pendingDiscardAction;
                  setPendingDiscardAction(null);
                  act();
                }}
                className="w-full py-2 px-3 rounded-xl border border-stone-200 hover:bg-stone-50 text-stone-600 text-xs font-medium cursor-pointer"
              >
                直接丢弃
              </button>
            </div>
          </div>
        </div>
      )}

      {showHotHighlights && bookDetail && (
        <HotHighlightsModal
          bookId={bookDetail.id}
          bookTitle={bookDetail.title}
          onClose={() => setShowHotHighlights(false)}
          onAskAiWithViews={(quote, prompt) => {
            switchPanel('discuss');
            sendDiscussionMessage(prompt, quote, null);
          }}
        />
      )}

      {/* Full-Book Search Modal */}
      {searchOpen && (
        <div className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-lg h-[82dvh] sm:h-[70vh] flex flex-col bg-white text-stone-900 rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl overflow-hidden">
            <form
              onSubmit={handleSearchBook}
              className="p-3.5 border-b border-stone-100 flex items-center gap-2 shrink-0"
            >
              <Search className="w-4 h-4 text-stone-400 shrink-0 ml-1" />
              <input
                autoFocus
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索全书关键词（回车搜索）..."
                className="flex-1 min-w-0 text-sm focus:outline-none"
              />
              <button
                type="submit"
                disabled={searching || !searchQuery.trim()}
                className="px-3 py-1.5 text-xs font-medium bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white rounded-lg shrink-0 cursor-pointer"
              >
                {searching ? '搜索中' : '搜索'}
              </button>
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </form>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
              {searchResults.length === 0 ? (
                <p className="text-xs text-stone-400 text-center py-12">
                  {searchQuery.trim() && !searching ? '未找到匹配内容，换个关键词试试' : '输入关键词搜索整本书的正文内容'}
                </p>
              ) : (
                <>
                  <p className="text-[11px] text-stone-400 px-1">
                    共找到 {searchResults.length} 处匹配{searchResults.length >= 50 ? '（仅展示前 50 条）' : ''}
                  </p>
                  {searchResults.map((r, i) => {
                    const q = searchQuery.trim();
                    const parts = q ? r.snippet.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi')) : [r.snippet];
                    return (
                      <button
                        key={i}
                        onClick={() => {
                          setSearchOpen(false);
                          setMobileTab('read');
                          loadChapter(activeBookId, r.chapterIdx, { type: 'paragraph', pIdx: r.paragraphIdx });
                        }}
                        className="w-full text-left p-3 rounded-xl border border-stone-200/80 hover:border-amber-500 hover:bg-amber-50/30 transition space-y-1 cursor-pointer"
                      >
                        <div className="flex items-center justify-between text-[11px] text-stone-400">
                          <span className="font-medium text-stone-600 truncate">{r.chapterTitle}</span>
                          <span className="shrink-0 ml-2">第 {r.paragraphIdx + 1} 段</span>
                        </div>
                        <p className="text-xs text-stone-700 leading-relaxed">
                          {parts.map((part, idx) =>
                            part.toLowerCase() === q.toLowerCase() ? (
                              <mark key={idx} className="bg-amber-200/80 text-stone-900 rounded px-0.5">
                                {part}
                              </mark>
                            ) : (
                              <span key={idx}>{part}</span>
                            )
                          )}
                        </p>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Inline WeRead Reader Thoughts Bottom Sheet (when tapping a dashed highlight in text!) */}
      {activeHighlight && (
        <div
          onClick={() => {
            setActiveHighlight(null);
            setReplyingToFriend(null);
            setFriendReplyInput('');
          }}
          className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[82dvh] flex flex-col bg-white text-stone-900 rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl overflow-hidden safe-bottom"
          >
            <div className="px-5 py-3.5 border-b border-stone-100 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Flame className="w-4 h-4 text-orange-600 shrink-0" />
                <span className="text-sm font-semibold truncate">
                  {activeHighlight.totalCount.toLocaleString()} 位书友划了这句话
                </span>
              </div>
              <button
                onClick={() => {
                  setActiveHighlight(null);
                  setReplyingToFriend(null);
                  setFriendReplyInput('');
                }}
                className="text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              <div className="reader-serif text-[13px] text-stone-700 bg-[#faf8f5] border-l-2 border-amber-600/80 px-3.5 py-2.5 rounded-r-lg leading-relaxed">
                {activeHighlight.markText}
              </div>

              {loadingHighlightThoughts ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-stone-400">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在加载书友们的真实想法…</span>
                </div>
              ) : highlightThoughts.length === 0 ? (
                <p className="text-xs text-stone-400 text-center py-6">这句话下暂无公开书友想法</p>
              ) : (
                <div className="divide-y divide-stone-100">
                  {highlightThoughts.map((t, ti) => {
                    const dateStr =
                      t.createTime && t.createTime > 0
                        ? new Date(t.createTime * 1000).toISOString().slice(0, 10)
                        : '';
                    const isReplyingThis = replyingToFriend?.idx === ti;
                    const myReplies = notes.filter(
                      (n) =>
                        n.thought?.trim() &&
                        n.quote?.includes(`【回应书友 ${t.authorName}】`) &&
                        n.quote?.includes(activeHighlight.markText.slice(0, Math.min(18, activeHighlight.markText.length)))
                    );
                    return (
                      <div
                        key={t.reviewId || ti}
                        role="button"
                        tabIndex={0}
                        onClick={() =>
                          setReplyingToFriend({
                            reviewId: t.reviewId,
                            authorName: t.authorName,
                            content: t.content,
                            idx: ti,
                          })
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setReplyingToFriend({
                              reviewId: t.reviewId,
                              authorName: t.authorName,
                              content: t.content,
                              idx: ti,
                            });
                          }
                        }}
                        title={`点击回复 ${t.authorName}`}
                        className={`group py-3.5 px-2.5 -mx-2.5 first:pt-2 last:pb-2 rounded-xl transition cursor-pointer space-y-2 ${
                          isReplyingThis ? 'bg-amber-50/60' : 'hover:bg-stone-50/90'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {t.authorAvatar ? (
                              <img
                                src={t.authorAvatar}
                                alt={t.authorName}
                                loading="lazy"
                                className="w-5 h-5 rounded-full object-cover bg-stone-200 shrink-0"
                              />
                            ) : (
                              <span className="w-5 h-5 rounded-full bg-stone-200 text-stone-600 text-[10px] font-medium flex items-center justify-center shrink-0">
                                {t.authorName.slice(0, 1)}
                              </span>
                            )}
                            <span className="text-[11px] font-medium tracking-wide text-stone-400 truncate">
                              {t.authorName}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`text-[11px] text-amber-700 transition ${
                                isReplyingThis ? 'opacity-100 font-medium' : 'opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              {isReplyingThis ? '正在回复' : '回复'}
                            </span>
                            {dateStr && (
                              <span className="text-[10px] text-stone-300 tabular-nums">{dateStr}</span>
                            )}
                          </div>
                        </div>
                        <p className="text-[13.5px] sm:text-sm text-stone-800 leading-[1.75] whitespace-pre-wrap pl-7">
                          {t.content}
                        </p>

                        {myReplies.length > 0 && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="ml-7 mt-2 space-y-2 border-l-2 border-amber-200/90 pl-3"
                          >
                            {myReplies.map((rep) => (
                              <div key={rep.id} className="bg-[#faf8f5] rounded-xl px-3 py-2 space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="w-4 h-4 rounded-full bg-amber-700 text-amber-50 text-[9px] font-semibold flex items-center justify-center shrink-0">
                                      {user.displayName.slice(0, 1)}
                                    </span>
                                    <span className="text-[11px] font-medium text-stone-600 truncate">
                                      {user.displayName}
                                    </span>
                                    <span className="text-[10px] text-stone-400">回复 {t.authorName}</span>
                                  </div>
                                  <span className="text-[10px] text-stone-300 tabular-nums">
                                    {rep.created_at.slice(0, 10)}
                                  </span>
                                </div>
                                <p className="text-xs sm:text-[13px] text-stone-800 leading-relaxed whitespace-pre-wrap">
                                  {rep.thought}
                                </p>
                                {rep.ai_review?.trim() && (
                                  <div className="mt-1.5 rounded-lg bg-indigo-50/75 border border-indigo-200/70 px-2.5 py-1.5 text-[11px] text-indigo-950/90 leading-relaxed">
                                    <span className="font-semibold text-indigo-800 mr-1">✦ AI 眉批：</span>
                                    {rep.ai_review}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {replyingToFriend ? (
              <form
                onSubmit={handleSendFriendReply}
                className="p-3 border-t border-stone-100 bg-stone-50/70 space-y-2 shrink-0"
              >
                <div className="flex items-center justify-between text-[11px] text-stone-500 px-1">
                  <span className="truncate">
                    回复 <strong className="text-stone-700">{replyingToFriend.authorName}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setReplyingToFriend(null);
                      setFriendReplyInput('');
                    }}
                    className="text-stone-400 hover:text-stone-700 cursor-pointer"
                  >
                    取消
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    autoFocus
                    type="text"
                    value={friendReplyInput}
                    onChange={(e) => setFriendReplyInput(e.target.value)}
                    placeholder={`回应 ${replyingToFriend.authorName} 的观点…`}
                    className="flex-1 min-w-0 px-3 py-2 text-xs sm:text-sm rounded-xl border border-stone-200 bg-white focus:outline-none focus:border-amber-600"
                  />
                  <button
                    type="submit"
                    disabled={sendingFriendReply || !friendReplyInput.trim()}
                    className="px-3.5 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white text-xs font-medium shrink-0 cursor-pointer"
                  >
                    {sendingFriendReply ? '发送中...' : '回复'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="p-3.5 border-t border-stone-100 flex items-center justify-between gap-2 bg-white shrink-0">
                <span className="text-[11px] text-stone-400">点击任意书友评论可直接回复</span>
                <button
                  onClick={() => {
                    const viewsBlock = highlightThoughts.length
                      ? `\n书友想法参考：\n${highlightThoughts
                          .slice(0, 4)
                          .map((t, i) => `${i + 1}. ${t.authorName}：${t.content.slice(0, 120)}`)
                          .join('\n')}`
                      : '';
                    setChatQuote(`${activeHighlight.markText}${viewsBlock}`);
                    setChatParagraphIdx(null);
                    setActiveHighlight(null);
                    switchPanel('discuss');
                    setTimeout(() => chatInputRef.current?.focus(), 60);
                  }}
                  className="px-4 py-2 text-xs font-medium bg-stone-900 hover:bg-stone-800 text-white rounded-xl flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  带书友想法去讨论
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Inline User Highlight & Thought Modal with Built-In AI Chat */}
      {activeUserNote && (
        <div
          onClick={closeUserNoteModal}
          className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[84dvh] flex flex-col bg-white text-stone-900 rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl overflow-hidden safe-bottom"
          >
            <div className="px-5 py-3.5 border-b border-stone-100 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-block w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                <span className="text-sm font-semibold truncate">
                  {activeUserNote.thought?.trim() ? '我的划线与想法' : '我的划线'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {noteChatMessages.length > 0 && (
                  <button
                    type="button"
                    disabled={savingNoteChat || noteChatSending || Boolean(noteChatSavedId)}
                    onClick={handleSaveNoteChat}
                    title={noteChatSavedId ? '已沉淀至精选讨论与阅读记忆' : '将这段对话设为精选，自动命名并沉淀进阅读记忆'}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-lg border flex items-center gap-1 cursor-pointer disabled:opacity-60 ${
                      noteChatSavedId
                        ? 'text-amber-800 bg-amber-50 border-amber-200/80'
                        : 'text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border-emerald-200/80'
                    }`}
                  >
                    {savingNoteChat ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <BookmarkCheck className="w-3 h-3" />
                    )}
                    {noteChatSavedId ? '已设为精选' : '设为精选'}
                  </button>
                )}
                <button
                  onClick={closeUserNoteModal}
                  className="text-stone-400 hover:text-stone-700 p-1 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
              {activeUserNote.quote && (
                <div className="reader-serif text-[13px] text-stone-700 bg-[#faf8f5] border-l-2 border-amber-500 px-3.5 py-2.5 rounded-r-lg leading-relaxed">
                  {activeUserNote.quote}
                </div>
              )}
              {activeUserNote.thought?.trim() ? (
                <div className="bg-stone-50 rounded-xl p-3.5 text-sm text-stone-800 leading-relaxed whitespace-pre-wrap">
                  {activeUserNote.thought}
                </div>
              ) : (
                <p className="text-xs text-stone-400 text-center py-1">这是一条纯划线，暂无附带想法</p>
              )}
              {activeUserNote.ai_review?.trim() && (
                <div className="rounded-xl bg-indigo-50/80 border border-indigo-200/80 p-3.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-indigo-900 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                      AI 点评
                    </span>
                    {renderVerdictBadge(activeUserNote.review_verdict)}
                  </div>
                  <div className="md-body text-xs sm:text-[13px] text-indigo-950/90 leading-relaxed">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{activeUserNote.ai_review}</ReactMarkdown>
                  </div>
                </div>
              )}

              {/* Inline Chat History with AI right inside this highlight popup */}
              {(noteChatMessages.length > 0 || noteChatPendingUser || noteChatSending) && (
                <div className="pt-2 border-t border-stone-100 space-y-2.5">
                  {noteChatMessages.map((m, idx) => {
                    // Clean up the injected quote prefix on the first user turn for crisp bubble display
                    const displayContent =
                      m.role === 'user' && idx === 0
                        ? m.content.replace(/^> 原文摘抄：[\s\S]*?\n\n/, '')
                        : m.content;
                    return (
                      <div
                        key={idx}
                        className={`rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed ${
                          m.role === 'user'
                            ? 'bg-stone-900 text-stone-50 ml-8'
                            : 'bg-stone-100/90 text-stone-800 mr-3'
                        }`}
                      >
                        {m.role === 'user' ? (
                          <div className="whitespace-pre-wrap">{displayContent}</div>
                        ) : (
                          <div className="md-body">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{displayContent}</ReactMarkdown>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {noteChatPendingUser && (
                    <div className="rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed bg-stone-900 text-stone-50 ml-8 whitespace-pre-wrap">
                      {noteChatPendingUser}
                    </div>
                  )}

                  {noteChatSending && (
                    <div className="rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed bg-stone-100/90 text-stone-800 mr-3">
                      {noteChatStreaming ? (
                        <div className="md-body">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{noteChatStreaming}</ReactMarkdown>
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-stone-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          思考中…
                        </span>
                      )}
                    </div>
                  )}
                  <div ref={noteChatEndRef} />
                </div>
              )}
            </div>

            {/* Direct Inline Chat Input — zero jumping, zero fragmentation */}
            <form
              onSubmit={handleSendNoteChat}
              className="p-3 border-t border-stone-100 bg-white flex items-center gap-2 shrink-0"
            >
              <input
                type="text"
                value={noteChatInput}
                onChange={(e) => setNoteChatInput(e.target.value)}
                placeholder="和 AI 聊聊这条划线或想法…"
                className="flex-1 min-w-0 px-3.5 py-2 text-xs sm:text-sm rounded-xl border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:border-amber-600"
              />
              <button
                type="submit"
                disabled={noteChatSending || !noteChatInput.trim()}
                className="p-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white shrink-0 cursor-pointer"
              >
                {noteChatSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* AI Quota Exhausted Prompt Modal */}
      {quotaPromptOpen && (
        <div
          onClick={() => setQuotaPromptOpen(false)}
          className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-white rounded-2xl border border-stone-200 shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-stone-900">
                    {user.serverAiConfigured ? 'AI 体验额度已用完' : '需要配置个人 AI Key'}
                  </h3>
                  <p className="text-xs text-stone-500 mt-0.5">当前余额 ¥{(user.balanceCny || 0).toFixed(2)}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQuotaPromptOpen(false)}
                aria-label="关闭提示"
                className="p-1 text-stone-400 hover:text-stone-700 rounded-lg hover:bg-stone-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-stone-600 leading-relaxed">
              {user.serverAiConfigured
                ? '你的赠送体验额度已全部用完。现在填入你自己的 DeepSeek / OpenAI API Key（费用直连官方、不限次数），或兑换充值码，即可立即继续 AI 共读。'
                : '填入你自己的 DeepSeek / OpenAI API Key（费用直连官方、不限次数），即可开启 AI 整章审阅与共读漫谈。'}
            </p>

            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setQuotaPromptOpen(false);
                  onOpenSettings('ai');
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-sm font-medium transition cursor-pointer"
              >
                去填写个人 API Key
              </button>
              {user.serverAiConfigured && (
                <button
                  type="button"
                  onClick={() => {
                    setQuotaPromptOpen(false);
                    onOpenSettings('account');
                  }}
                  className="w-full py-2 px-4 rounded-xl border border-stone-200 hover:bg-stone-50 text-stone-700 text-xs font-medium transition cursor-pointer"
                >
                  我有充值码，去兑换额度
                </button>
              )}
              <button
                type="button"
                onClick={() => setQuotaPromptOpen(false)}
                className="w-full py-1.5 text-xs text-stone-400 hover:text-stone-700 transition cursor-pointer"
              >
                稍后再说，先继续看书
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Lightbox */}
      {zoomImg && (
        <div
          onClick={() => setZoomImg(null)}
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4 cursor-zoom-out"
        >
          <img
            src={zoomImg}
            alt="放大插图"
            className="max-w-full max-h-[92dvh] rounded-lg object-contain bg-white/95"
          />
        </div>
      )}
    </div>
  );
}
