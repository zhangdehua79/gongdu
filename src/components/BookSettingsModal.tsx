import { useEffect, useState } from 'react';
import { X, SlidersHorizontal, Brain, Loader2, ChevronDown, ChevronRight, ArrowRight } from 'lucide-react';
import { apiFetch } from '../api';
import type { BookContext, BookMemoryItem, BookSummary } from '../types';

interface Props {
  book: BookSummary;
  onClose: () => void;
  onUpdated: (book: BookSummary) => void;
  onJumpToChapter?: (chapterIdx: number) => void;
}

type ModalTab = 'prefs' | 'memory';

export function BookSettingsModal({ book, onClose, onUpdated, onJumpToChapter }: Props) {
  const [tab, setTab] = useState<ModalTab>('prefs');
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author || '');
  const [learningStyle, setLearningStyle] = useState(book.learning_style || 'auto');
  const [aiStrictness, setAiStrictness] = useState(book.ai_strictness || 'objective');
  const [aiReplyMode, setAiReplyMode] = useState(book.ai_reply_mode || 'selective');
  const [learningGoal, setLearningGoal] = useState(book.learning_goal || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Deep Reading Memory tab state (loaded lazily only when user opens this tab)
  const [context, setContext] = useState<BookContext | null>(null);
  const [loadingCtx, setLoadingCtx] = useState(false);
  const [savingCtx, setSavingCtx] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (tab !== 'memory' || context) return;
    let cancelled = false;
    (async () => {
      setLoadingCtx(true);
      try {
        const res = await apiFetch<{ context: BookContext }>(`/api/books/${book.id}`);
        if (!cancelled) setContext(res.context);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载阅读记忆失败');
      } finally {
        if (!cancelled) setLoadingCtx(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, book.id, context]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await apiFetch<{ book: BookSummary }>(`/api/books/${book.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: title.trim() || book.title,
          author: author.trim(),
          learningStyle,
          aiStrictness,
          aiReplyMode,
          learningGoal: learningGoal.trim(),
        }),
      });
      onUpdated(res.book);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function removeStructuredMemory(memoryId: string) {
    if (!context || savingCtx) return;
    setSavingCtx(true);
    setError('');
    try {
      const res = await apiFetch<{ context: BookContext }>(`/api/books/${book.id}/memories/${memoryId}`, {
        method: 'DELETE',
      });
      setContext(res.context);
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除记忆失败');
    } finally {
      setSavingCtx(false);
    }
  }

  async function clearBookRapport() {
    if (!context || savingCtx) return;
    setSavingCtx(true);
    setError('');
    try {
      const res = await apiFetch<{ context: BookContext }>(`/api/books/${book.id}/context`, {
        method: 'PATCH',
        body: JSON.stringify({ bookRapport: '' }),
      });
      setContext(res.context);
    } catch (err) {
      setError(err instanceof Error ? err.message : '清空默契失败');
    } finally {
      setSavingCtx(false);
    }
  }

  async function removeMemoryItem(
    field: 'insights' | 'mastered' | 'weakPoints' | 'openQuestions',
    idx: number
  ) {
    if (!context || savingCtx) return;
    const nextList = (context[field] || []).filter((_, i) => i !== idx);
    setSavingCtx(true);
    setError('');
    try {
      const res = await apiFetch<{ context: BookContext }>(`/api/books/${book.id}/context`, {
        method: 'PATCH',
        body: JSON.stringify({ [field]: nextList }),
      });
      setContext(res.context);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新记忆失败');
    } finally {
      setSavingCtx(false);
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-stone-900/40 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[92dvh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-stone-100 shrink-0">
          <div className="flex items-center gap-2">
            {tab === 'prefs' ? (
              <SlidersHorizontal className="w-4 h-4 text-amber-600" />
            ) : (
              <Brain className="w-4 h-4 text-amber-600" />
            )}
            <h2 className="text-base font-semibold text-stone-900">书籍设置</h2>
          </div>
          <button onClick={onClose} className="text-stone-400 hover:text-stone-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 2-Tab Switcher */}
        <div className="px-5 pt-3 pb-2 border-b border-stone-100 bg-stone-50/60 shrink-0">
          <div className="grid grid-cols-2 gap-1 bg-stone-200/60 p-1 rounded-xl text-xs font-medium">
            <button
              type="button"
              onClick={() => {
                setTab('prefs');
                setError('');
              }}
              className={`py-1.5 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                tab === 'prefs' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>精读偏好</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('memory');
                setError('');
              }}
              className={`py-1.5 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                tab === 'memory' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <Brain className="w-3.5 h-3.5" />
              <span>阅读记忆</span>
            </button>
          </div>
        </div>

        {tab === 'prefs' ? (
          <form onSubmit={handleSave} className="p-5 space-y-4 overflow-y-auto">
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">书名</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">作者</label>
              <input
                type="text"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">精读模式</label>
              <select
                value={learningStyle}
                onChange={(e) => setLearningStyle(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 bg-white focus:outline-none focus:border-amber-600"
              >
                <option value="auto">AI 自动识别体裁（推荐）</option>
                <option value="critical">批判性精读（找边界/反例）</option>
                <option value="fiction">小说 / 文学共读（人物/伏笔/防剧透）</option>
                <option value="textbook">教材系统学习（重定义/框架）</option>
                <option value="practical">技术/实用实战（重落地迁移）</option>
                <option value="humanities">人文社科思辨（重语境/交锋）</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">AI 反馈风格</label>
              <select
                value={aiStrictness}
                onChange={(e) => setAiStrictness(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 bg-white focus:outline-none focus:border-amber-600"
              >
                <option value="objective">客观直给（不讨好，错就直说）</option>
                <option value="balanced">理性平衡（兼顾肯定与纠偏）</option>
                <option value="gentle">温和启发（鼓励为主）</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">AI 眉批节奏</label>
              <select
                value={aiReplyMode}
                onChange={(e) => setAiReplyMode(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 bg-white focus:outline-none focus:border-amber-600"
              >
                <option value="selective">随性留白（默认，只挑有观点/疑问/盲区处回应）</option>
                <option value="every">逐条把关（每条想法都给反馈，适合严肃精读）</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">阅读目标</label>
              <input
                type="text"
                value={learningGoal}
                onChange={(e) => setLearningGoal(e.target.value)}
                placeholder="例如：建立系统框架并联系实际"
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:border-amber-600"
              />
            </div>

            {error && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm text-stone-600 hover:bg-stone-100 rounded-lg cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-sm font-medium bg-stone-900 hover:bg-stone-800 text-white rounded-lg cursor-pointer"
              >
                {saving ? '保存中...' : '保存'}
              </button>
            </div>
          </form>
        ) : (
          <div className="p-5 space-y-4 overflow-y-auto text-xs flex-1">
            {error && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            {loadingCtx || !context ? (
              <div className="py-12 flex justify-center text-stone-400">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
            ) : (
              <>
                <p className="text-[11px] text-stone-500 leading-relaxed">
                  AI 会在你阅读、翻章、审阅与设为精选时静默沉淀这本书的心智记忆（包含认知转变与原文溯源），并自动划掉已解开的问题。你可以随时清理。
                </p>

                {context.bookRapport?.trim() && (
                  <div className="rounded-xl bg-amber-50/55 border border-amber-200/70 px-3 py-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-amber-950">本书共读默契</span>
                      <button
                        type="button"
                        disabled={savingCtx}
                        onClick={clearBookRapport}
                        className="text-[11px] text-stone-400 hover:text-red-600 cursor-pointer"
                      >
                        清空
                      </button>
                    </div>
                    <p className="text-stone-700 leading-relaxed">{context.bookRapport}</p>
                  </div>
                )}

                {context.memories && context.memories.length > 0 ? (
                  <>
                    {(
                      [
                        {
                          key: 'shift',
                          title: '认知转变轨迹',
                          match: (m: BookMemoryItem) => m.kind === 'shift',
                          badge: 'bg-violet-50/70 border-violet-200/80 text-violet-950',
                        },
                        {
                          key: 'insight',
                          title: '核心感悟与立场',
                          match: (m: BookMemoryItem) => m.kind === 'insight' || m.kind === 'rapport',
                          badge: 'bg-stone-50 border-stone-200/90 text-stone-800',
                        },
                        {
                          key: 'open_question',
                          title: '待解悬念',
                          match: (m: BookMemoryItem) => m.kind === 'open_question',
                          badge: 'bg-indigo-50/80 border-indigo-200/80 text-indigo-950',
                        },
                        {
                          key: 'weak_point',
                          title: '待巩固 / 薄弱点',
                          match: (m: BookMemoryItem) => m.kind === 'weak_point',
                          badge: 'bg-amber-50/80 border-amber-200/80 text-amber-950',
                        },
                        {
                          key: 'mastered',
                          title: '已掌握知识点',
                          match: (m: BookMemoryItem) => m.kind === 'mastered',
                          badge: 'bg-emerald-50/70 border-emerald-200/80 text-emerald-950',
                        },
                      ] as const
                    ).map((sec) => {
                      const items = (context.memories || []).filter(sec.match);
                      if (items.length === 0 && sec.key === 'shift') return null;
                      return (
                        <div key={sec.key} className="space-y-1.5">
                          <h3 className="font-semibold text-stone-800">
                            {sec.title} <span className="text-stone-400 font-normal">({items.length})</span>
                          </h3>
                          {items.length === 0 ? (
                            <p className="text-[11px] text-stone-400 py-1">暂无记录</p>
                          ) : (
                            <div className="space-y-1.5">
                              {items.map((item) => (
                                <div
                                  key={item.id}
                                  className={`flex items-start justify-between gap-2 px-3 py-2 rounded-xl border ${sec.badge}`}
                                >
                                  <div className="space-y-1 min-w-0">
                                    {item.kind === 'shift' && item.prev_content ? (
                                      <div className="leading-relaxed flex flex-wrap items-center gap-1">
                                        <span className="line-through opacity-60">{item.prev_content}</span>
                                        <ArrowRight className="w-3 h-3 shrink-0 opacity-60" />
                                        <span className="font-medium">{item.content}</span>
                                      </div>
                                    ) : (
                                      <div className="leading-relaxed">{item.content}</div>
                                    )}
                                    {(typeof item.chapter_idx === 'number' || item.source_quote) && (
                                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-stone-500">
                                        {typeof item.chapter_idx === 'number' && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              if (onJumpToChapter) {
                                                onJumpToChapter(item.chapter_idx!);
                                                onClose();
                                              }
                                            }}
                                            className={`px-1.5 py-0.5 rounded bg-white/75 border border-stone-200/70 ${
                                              onJumpToChapter
                                                ? 'hover:border-amber-400 hover:text-amber-800 cursor-pointer'
                                                : ''
                                            }`}
                                          >
                                            第 {item.chapter_idx + 1} 章
                                          </button>
                                        )}
                                        {item.source_quote && (
                                          <span className="truncate max-w-[230px] opacity-80">
                                            「{item.source_quote}」
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    disabled={savingCtx}
                                    onClick={() => removeStructuredMemory(item.id)}
                                    title="移除此条记忆"
                                    className="text-stone-400 hover:text-red-600 shrink-0 p-0.5 cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </>
                ) : (
                  (
                    [
                      { key: 'insights', title: '核心感悟与立场', badge: 'bg-stone-50 border-stone-200/90 text-stone-800' },
                      { key: 'weakPoints', title: '待巩固 / 薄弱点', badge: 'bg-amber-50 border-amber-200/80 text-amber-950' },
                      { key: 'openQuestions', title: '待解问题', badge: 'bg-indigo-50 border-indigo-200/80 text-indigo-950' },
                      { key: 'mastered', title: '已掌握知识点', badge: 'bg-emerald-50 border-emerald-200/80 text-emerald-950' },
                    ] as const
                  ).map((sec) => {
                    const list = context[sec.key] || [];
                    return (
                      <div key={sec.key} className="space-y-1.5">
                        <h3 className="font-semibold text-stone-800">
                          {sec.title} <span className="text-stone-400 font-normal">({list.length})</span>
                        </h3>
                        {list.length === 0 ? (
                          <p className="text-[11px] text-stone-400 py-1">暂无记录</p>
                        ) : (
                          <div className="space-y-1.5">
                            {list.map((item, idx) => (
                              <div
                                key={`${sec.key}-${idx}`}
                                className={`flex items-start justify-between gap-2 px-3 py-2 rounded-xl border ${sec.badge}`}
                              >
                                <span className="leading-relaxed">{item}</span>
                                <button
                                  type="button"
                                  disabled={savingCtx}
                                  onClick={() => removeMemoryItem(sec.key, idx)}
                                  title="移除此条记忆"
                                  className="text-stone-400 hover:text-red-600 shrink-0 p-0.5 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}

                {context.memoryHistory && context.memoryHistory.length > 0 && (
                  <div className="pt-2 border-t border-stone-100">
                    <button
                      type="button"
                      onClick={() => setShowHistory((v) => !v)}
                      className="flex items-center gap-1 text-[11px] text-stone-500 hover:text-stone-800 cursor-pointer"
                    >
                      {showHistory ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      <span>已解决 / 演变历史（{context.memoryHistory.length}）</span>
                    </button>
                    {showHistory && (
                      <div className="mt-2 space-y-1.5">
                        {context.memoryHistory.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-start justify-between gap-2 px-3 py-2 rounded-xl border border-stone-200/60 bg-stone-50/70 text-stone-500"
                          >
                            <div className="leading-relaxed">
                              <span className="inline-block mr-1.5 text-[10px] px-1.5 py-0.5 rounded bg-stone-200/70 text-stone-600">
                                {item.status === 'resolved' ? '已解决' : '已迭代'}
                              </span>
                              <span className="line-through">{item.content}</span>
                            </div>
                            <button
                              type="button"
                              disabled={savingCtx}
                              onClick={() => removeStructuredMemory(item.id)}
                              title="彻底删除"
                              className="text-stone-400 hover:text-red-600 shrink-0 p-0.5 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
