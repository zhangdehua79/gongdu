import { useState } from 'react';
import {
  BookOpen,
  Plus,
  Settings,
  LogOut,
  MoreVertical,
  Download,
  Trash2,
  SlidersHorizontal,
  Sparkles,
  MessageCircle,
  BookMarked,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { apiFetch, downloadBookMarkdown } from '../api';
import { BookSettingsModal } from './BookSettingsModal';
import { LiaoliaoModal } from './LiaoliaoModal';
import { AdminModal } from './AdminModal';
import type { SettingsTab } from './SettingsModal';
import type { UploadMode } from './UploadBookModal';
import type { User, BookSummary } from '../types';
import {
  computeBookProgressPct,
  extractServerPosition,
  readLocalBookPosition,
  resolveBookOpenPosition,
} from '../utils/readingPosition';

interface Props {
  user: User;
  books: BookSummary[];
  onSelectBook: (bookId: string) => void;
  onRefreshBooks: () => Promise<void>;
  onOpenUpload: (mode?: UploadMode) => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onLogout: () => void;
}

const COVER_PALETTES = [
  { bg: 'from-[#2f4858] to-[#1e2f3a]', accent: 'border-amber-300/40', text: 'text-amber-50' },
  { bg: 'from-[#5c3d2e] to-[#3a241b]', accent: 'border-amber-200/40', text: 'text-amber-50' },
  { bg: 'from-[#2d4a3e] to-[#1b2e26]', accent: 'border-emerald-200/35', text: 'text-stone-50' },
  { bg: 'from-[#4a3b5c] to-[#2e233a]', accent: 'border-purple-200/35', text: 'text-stone-50' },
  { bg: 'from-[#6b3434] to-[#451f1f]', accent: 'border-rose-200/35', text: 'text-amber-50' },
  { bg: 'from-[#3f4652] to-[#262b33]', accent: 'border-stone-300/35', text: 'text-stone-100' },
];

function pickPalette(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return COVER_PALETTES[Math.abs(hash) % COVER_PALETTES.length];
}

export function Bookshelf({
  user,
  books,
  onSelectBook,
  onRefreshBooks,
  onOpenUpload,
  onOpenSettings,
  onLogout,
}: Props) {
  const [menuBookId, setMenuBookId] = useState<string | null>(null);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [editingBook, setEditingBook] = useState<BookSummary | null>(null);
  const [showLiaoliao, setShowLiaoliao] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [syncingBookId, setSyncingBookId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  function showToast(text: string, type: 'ok' | 'err' = 'ok') {
    setToast({ type, text });
    window.setTimeout(() => setToast(null), 3500);
  }

  async function handleSyncWeReadBook(book: BookSummary) {
    setMenuBookId(null);
    setSyncingBookId(book.id);
    try {
      const res = await apiFetch<{
        matched: boolean;
        highlights: number;
        thoughts: number;
        wereadTitle?: string;
      }>(`/api/books/${book.id}/sync-weread`, { method: 'POST' });
      if (!res.matched) {
        showToast('未在你的微信读书笔记中找到同名书籍', 'err');
      } else if (res.highlights === 0 && res.thoughts === 0) {
        showToast(`《${book.title}》的微信读书划线已是最新`);
      } else {
        showToast(`已同步 ${res.highlights} 条划线、${res.thoughts} 条想法到《${book.title}》`);
        await onRefreshBooks();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '同步失败，请稍后重试', 'err');
    } finally {
      setSyncingBookId(null);
    }
  }

  async function handleDelete(book: BookSummary) {
    setMenuBookId(null);
    if (!window.confirm(`确定删除《${book.title}》及其所有笔记、讨论记录吗？`)) return;
    await apiFetch(`/api/books/${book.id}`, { method: 'DELETE' });
    await onRefreshBooks();
  }

  return (
    <div
      className="h-[100dvh] w-full flex flex-col bg-[#faf8f5] text-stone-900 overflow-hidden"
      onClick={() => {
        if (menuBookId) setMenuBookId(null);
        if (mobileMoreOpen) setMobileMoreOpen(false);
      }}
    >
      {/* Top Bar */}
      <header className="h-14 shrink-0 bg-white/95 border-b border-stone-200/80 px-3.5 sm:px-6 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-amber-700 text-amber-50 flex items-center justify-center shadow-xs shrink-0">
            <BookOpen className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-semibold tracking-tight leading-tight whitespace-nowrap truncate">
              <span className="sm:hidden">共读</span>
              <span className="hidden sm:inline">共读 · 与AI一起读</span>
            </h1>
            <p className="text-[11px] text-stone-400 leading-tight hidden sm:block">
              点击封面开始阅读，边读边划词讨论与整章审阅
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Desktop actions */}
          <button
            onClick={() => setShowLiaoliao(true)}
            className="hidden sm:flex px-3 py-1.5 text-xs font-medium bg-amber-700 hover:bg-amber-800 text-white rounded-lg items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <MessageCircle className="w-3.5 h-3.5 shrink-0" />
            <span>聊聊</span>
          </button>

          {/* Always-visible primary CTA */}
          <button
            onClick={() => onOpenUpload('file')}
            className="px-3 py-1.5 text-xs font-medium bg-stone-900 hover:bg-stone-800 text-white rounded-lg flex items-center gap-1 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>导入新书</span>
          </button>

          {user.isAdmin && (
            <button
              onClick={() => setShowAdmin(true)}
              title="站长控制台（充值码与全站额度）"
              className="hidden sm:flex p-2 text-amber-800 hover:bg-amber-50 rounded-lg cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
            </button>
          )}

          <button
            onClick={() => onOpenSettings('account')}
            title="AI 模型、余额与微信读书设置"
            className="hidden sm:flex px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 rounded-lg items-center gap-1.5 cursor-pointer"
          >
            <Settings className="w-4 h-4" />
            <span>{user.displayName}</span>
          </button>

          <button
            onClick={onLogout}
            title="退出登录"
            className="hidden sm:flex p-2 text-stone-400 hover:text-stone-700 hover:bg-stone-100 rounded-lg cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>

          {/* Mobile compact "More" menu */}
          <div className="relative sm:hidden">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMobileMoreOpen((v) => !v);
              }}
              aria-label="更多功能"
              className="p-2 text-stone-600 hover:bg-stone-100 rounded-lg cursor-pointer"
            >
              <MoreVertical className="w-4 h-4" />
            </button>
            {mobileMoreOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-10 z-30 w-44 bg-white border border-stone-200 rounded-xl shadow-xl py-1.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    setShowLiaoliao(true);
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-stone-50 flex items-center gap-2 text-stone-800 cursor-pointer"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-amber-700" />
                  <span>聊聊（跨书对话）</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    onOpenSettings('account');
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-stone-50 flex items-center gap-2 text-stone-800 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-stone-500" />
                  <span>设置（{user.displayName}）</span>
                </button>
                {user.isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      setShowAdmin(true);
                    }}
                    className="w-full px-3.5 py-2.5 text-left hover:bg-stone-50 flex items-center gap-2 text-amber-800 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>站长控制台</span>
                  </button>
                )}
                <div className="my-1 border-t border-stone-100" />
                <button
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    onLogout();
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-red-50 flex items-center gap-2 text-red-600 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Scrollable Shelf */}
      <main className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-5xl mx-auto space-y-6">
          {/* Quota Banner: hidden when user has balance or personal key; only shown when balance is exhausted */}
          {!user.usingPersonalKey && (user.balanceCny || 0) <= 0.0001 && (
            <div className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3 text-xs border bg-amber-50/70 border-amber-200/90">
              <div className="flex items-center gap-2 text-amber-950 min-w-0">
                <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                <span className="truncate">
                  {user.serverAiConfigured
                    ? 'AI 体验额度已用完（¥0.00），填入个人 API Key 或兑换充值码即可继续 AI 共读'
                    : '尚未配置 AI Key，填入自己的 API Key 即可开启 AI 伴读'}
                </span>
              </div>
              <button
                onClick={() => onOpenSettings('ai')}
                className="font-medium shrink-0 cursor-pointer px-3 py-1 rounded-lg bg-amber-700 hover:bg-amber-800 text-white"
              >
                去配置 API Key
              </button>
            </div>
          )}

          {books.length === 0 ? (
            <div className="py-10 sm:py-14 max-w-2xl mx-auto space-y-6">
              <div className="text-center space-y-2">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center">
                  <BookOpen className="w-7 h-7" />
                </div>
                <h2 className="text-lg font-semibold text-stone-900">欢迎来到你的书房</h2>
                <p className="text-xs sm:text-sm text-stone-500">
                  选一种最顺手的方式，放进第一本书就能开始共读
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-white border border-stone-200/90 rounded-2xl p-5 flex flex-col justify-between gap-4 shadow-xs hover:border-amber-300 transition">
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-800 bg-amber-50 px-2.5 py-0.5 rounded-full">
                      方式一 · 推荐
                    </div>
                    <h3 className="text-sm font-semibold text-stone-900">上传本地电子书</h3>
                    <p className="text-xs text-stone-500 leading-relaxed">
                      支持 EPUB、PDF、TXT、Markdown 或直接粘贴文章，自动提取封面、插图与目录。
                    </p>
                  </div>
                  <button
                    onClick={() => onOpenUpload('file')}
                    className="w-full py-2.5 px-4 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs sm:text-sm font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    导入第一本书
                  </button>
                </div>

                <div className="bg-white border border-stone-200/90 rounded-2xl p-5 flex flex-col justify-between gap-4 shadow-xs hover:border-sky-300 transition">
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-sky-800 bg-sky-50 px-2.5 py-0.5 rounded-full">
                      方式二 · 同步笔记
                    </div>
                    <h3 className="text-sm font-semibold text-stone-900">从微信读书同步划线</h3>
                    <p className="text-xs text-stone-500 leading-relaxed">
                      一键同步你在微信读书里的个人划线与想法；若已上传同名电子书，还会自动融合进正文。
                    </p>
                  </div>
                  <button
                    onClick={() => onOpenUpload('weread')}
                    className="w-full py-2.5 px-4 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-200/80 text-xs sm:text-sm font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <BookMarked className="w-4 h-4" />
                    同步微信读书
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-x-4 gap-y-6 sm:gap-x-6 sm:gap-y-8 pb-10">
              {books.map((book) => {
                const palette = pickPalette(book.title);
                const resolvedOpen = resolveBookOpenPosition(
                  readLocalBookPosition(book.id),
                  extractServerPosition(book),
                  book.total_chapters
                );
                const displayChapIdx = resolvedOpen.chapterIdx;
                const displayChapProgress = resolvedOpen.anchor?.progress ?? 0;
                const progressPct = computeBookProgressPct(
                  displayChapIdx,
                  book.total_chapters,
                  displayChapProgress
                );
                const menuOpen = menuBookId === book.id;

                return (
                  <div key={book.id} className="group flex flex-col relative">
                    {/* Book Cover Card (3:4 ratio) */}
                    <div
                      onClick={() => onSelectBook(book.id)}
                      className="relative aspect-[3/4] w-full rounded-r-xl rounded-l-[4px] overflow-hidden shadow-md hover:shadow-xl hover:-translate-y-0.5 transition-all duration-200 cursor-pointer bg-stone-200 border border-stone-900/10"
                    >
                      {book.cover_url ? (
                        <img
                          src={book.cover_url}
                          alt={book.title}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div
                          className={`w-full h-full bg-gradient-to-br ${palette.bg} ${palette.text} p-4 flex flex-col justify-between relative`}
                        >
                          {/* Subtle Book Spine Crease */}
                          <div className="absolute inset-y-0 left-0 w-3 bg-gradient-to-r from-black/25 via-white/10 to-transparent" />
                          <div className={`border-t border-b ${palette.accent} py-2.5 pl-2 mt-2`}>
                            <h3 className="reader-prose text-sm sm:text-[15px] font-semibold leading-snug line-clamp-3">
                              {book.title}
                            </h3>
                          </div>
                          <div className="pl-2 flex items-center justify-between gap-2 text-[11px] opacity-80">
                            <span className="truncate">{book.author || book.source_format.toUpperCase()}</span>
                            {book.source_format === 'builtin' && (
                              <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-white/15 border border-white/20">
                                原创
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Subtle spine highlight overlay for real covers too */}
                      {book.cover_url && (
                        <div className="pointer-events-none absolute inset-y-0 left-0 w-2.5 bg-gradient-to-r from-black/20 to-transparent" />
                      )}

                      {/* Top-right context menu trigger */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuBookId(menuOpen ? null : book.id);
                        }}
                        className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center backdrop-blur-[2px] cursor-pointer"
                      >
                        <MoreVertical className="w-3.5 h-3.5" />
                      </button>

                      {/* Progress bar at bottom of cover */}
                      <div className="absolute bottom-0 inset-x-0 h-1 bg-black/20">
                        <div className="h-full bg-amber-500" style={{ width: `${progressPct}%` }} />
                      </div>
                    </div>

                    {/* Dropdown Menu */}
                    {menuOpen && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute top-10 right-2 z-30 w-36 bg-white rounded-xl shadow-xl border border-stone-200 py-1 text-xs"
                      >
                        <button
                          onClick={() => {
                            setMenuBookId(null);
                            setEditingBook(book);
                          }}
                          className="w-full px-3 py-2 text-left text-stone-700 hover:bg-stone-50 flex items-center gap-2 cursor-pointer"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          精读偏好
                        </button>
                        {user.hasWereadKey && (
                          <button
                            disabled={syncingBookId === book.id}
                            onClick={() => handleSyncWeReadBook(book)}
                            className="w-full px-3 py-2 text-left text-sky-800 hover:bg-sky-50 disabled:opacity-50 flex items-center gap-2 cursor-pointer"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${syncingBookId === book.id ? 'animate-spin' : ''}`} />
                            同步微信读书划线
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setMenuBookId(null);
                            downloadBookMarkdown(book.id, book.title);
                          }}
                          className="w-full px-3 py-2 text-left text-stone-700 hover:bg-stone-50 flex items-center gap-2 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          导出档案
                        </button>
                        <button
                          onClick={() => handleDelete(book)}
                          className="w-full px-3 py-2 text-left text-red-600 hover:bg-red-50 flex items-center gap-2 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          删除书籍
                        </button>
                      </div>
                    )}

                    {/* Title & Progress below cover */}
                    <div
                      onClick={() => onSelectBook(book.id)}
                      className="mt-2.5 space-y-1 cursor-pointer px-0.5"
                    >
                      <h3 className="text-xs sm:text-[13px] font-medium text-stone-900 line-clamp-2 leading-snug">
                        {book.title}
                      </h3>
                      <p className="text-[11px] text-stone-400">
                        读至第 {displayChapIdx + 1} / {book.total_chapters} 章 · {progressPct}%
                      </p>
                    </div>
                  </div>
                );
              })}

              {/* Add Book Card */}
              <button
                onClick={() => onOpenUpload('file')}
                className="aspect-[3/4] w-full rounded-xl border-2 border-dashed border-stone-300/80 hover:border-amber-600 hover:bg-amber-50/30 flex flex-col items-center justify-center gap-2 text-stone-400 hover:text-amber-800 transition cursor-pointer"
              >
                <Plus className="w-7 h-7" />
                <span className="text-xs font-medium">导入新书</span>
              </button>
            </div>
          )}
        </div>
      </main>

      {toast && (
        <div
          className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl text-xs font-medium shadow-xl border ${
            toast.type === 'err'
              ? 'bg-red-900 text-red-50 border-red-700'
              : 'bg-stone-900 text-white border-stone-700'
          }`}
        >
          {toast.text}
        </div>
      )}

      {editingBook && (
        <BookSettingsModal
          book={editingBook}
          onClose={() => setEditingBook(null)}
          onUpdated={async () => {
            setEditingBook(null);
            await onRefreshBooks();
          }}
        />
      )}

      {showLiaoliao && <LiaoliaoModal scope="global" onClose={() => setShowLiaoliao(false)} />}

      {showAdmin && <AdminModal currentUserId={user.id} onClose={() => setShowAdmin(false)} />}
    </div>
  );
}
