import { useEffect, useState } from 'react';
import { X, Flame, MessageSquare, Loader2, Sparkles, ChevronDown, ChevronUp } from 'lucide-react';
import { apiFetch } from '../api';

interface PopularItem {
  bookmarkId: string;
  chapterUid: number;
  chapterTitle: string;
  range: string;
  markText: string;
  totalCount: number;
}

interface ReaderThought {
  reviewId: string;
  content: string;
  authorName: string;
  createTime: number;
}

interface Props {
  bookId: string;
  bookTitle: string;
  onClose: () => void;
  onAskAiWithViews: (quote: string, prompt: string) => void;
}

export function HotHighlightsModal({ bookId, bookTitle, onClose, onAskAiWithViews }: Props) {
  const [loading, setLoading] = useState(true);
  const [matchedBook, setMatchedBook] = useState<{ bookId: string; title: string; author: string } | null>(null);
  const [items, setItems] = useState<PopularItem[]>([]);
  const [error, setError] = useState('');

  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [loadingReviewsKey, setLoadingReviewsKey] = useState<string | null>(null);
  const [reviewsMap, setReviewsMap] = useState<Record<string, { total: number; thoughts: ReaderThought[] }>>({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const res = await apiFetch<{
          matchedBook: { bookId: string; title: string; author: string } | null;
          items: PopularItem[];
        }>(`/api/books/${bookId}/weread-popular`);
        if (cancelled) return;
        setMatchedBook(res.matchedBook);
        setItems(res.items);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载热门划线失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bookId]);

  async function toggleExpand(item: PopularItem) {
    const key = `${item.chapterUid}_${item.range}`;
    if (expandedKey === key) {
      setExpandedKey(null);
      return;
    }
    setExpandedKey(key);
    if (reviewsMap[key] || !matchedBook) return;

    setLoadingReviewsKey(key);
    try {
      const res = await apiFetch<{ totalCount: number; thoughts: ReaderThought[] }>(
        `/api/books/${bookId}/weread-reviews`,
        {
          method: 'POST',
          body: JSON.stringify({
            wereadBookId: matchedBook.bookId,
            chapterUid: item.chapterUid,
            range: item.range,
          }),
        }
      );
      setReviewsMap((prev) => ({ ...prev, [key]: { total: res.totalCount, thoughts: res.thoughts } }));
    } catch {
      setReviewsMap((prev) => ({ ...prev, [key]: { total: 0, thoughts: [] } }));
    } finally {
      setLoadingReviewsKey(null);
    }
  }

  function askAi(item: PopularItem) {
    const key = `${item.chapterUid}_${item.range}`;
    const thoughts = reviewsMap[key]?.thoughts || [];
    const viewsBlock = thoughts.length
      ? `\n\n【微信读书书友在这句话下的部分想法】\n${thoughts
          .slice(0, 4)
          .map((t, i) => `${i + 1}. ${t.authorName}：${t.content.slice(0, 140)}`)
          .join('\n')}`
      : '';
    const prompt = `这句话在微信读书上有 ${item.totalCount} 人划线。请客观分析作者想表达的核心观点，并批判性点评书友们的想法哪些说得在理、哪些可能是常见误区？${viewsBlock}`;
    onAskAiWithViews(item.markText, prompt);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-xl h-[86dvh] sm:h-[76vh] flex flex-col bg-white text-stone-900 rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-100 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Flame className="w-4 h-4 text-orange-600 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">书友热门划线与想法</h2>
              <p className="text-[11px] text-stone-400 truncate">
                {matchedBook ? `已匹配微信读书《${matchedBook.title}》` : `《${bookTitle}》`}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-stone-400 hover:text-stone-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {loading ? (
            <div className="py-16 flex flex-col items-center gap-2 text-xs text-stone-400">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>正在从微信读书拉取热门划线…</span>
            </div>
          ) : error ? (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-4 leading-relaxed">
              {error}
            </div>
          ) : items.length === 0 ? (
            <p className="text-xs text-stone-400 text-center py-12">
              暂未在微信读书找到《{bookTitle}》的热门划线数据。
            </p>
          ) : (
            items.map((item, idx) => {
              const key = `${item.chapterUid}_${item.range}`;
              const isOpen = expandedKey === key;
              const rev = reviewsMap[key];
              return (
                <div key={key + idx} className="rounded-xl border border-stone-200/90 p-3.5 space-y-2.5 bg-white">
                  <div className="flex items-center justify-between text-[11px] text-stone-400">
                    <span className="truncate max-w-[65%]">{item.chapterTitle || `热门 #${idx + 1}`}</span>
                    <span className="text-orange-700 font-medium shrink-0">
                      🔥 {item.totalCount.toLocaleString()} 人划线
                    </span>
                  </div>

                  <p className="text-xs sm:text-[13px] text-stone-800 leading-relaxed bg-amber-50/50 border-l-2 border-amber-500/80 pl-2.5 py-1.5 rounded-r">
                    {item.markText}
                  </p>

                  <div className="flex items-center justify-between pt-0.5">
                    <button
                      type="button"
                      onClick={() => toggleExpand(item)}
                      className="text-xs text-stone-600 hover:text-stone-900 flex items-center gap-1 cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>查看书友想法</span>
                      {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => askAi(item)}
                      className="px-2.5 py-1 text-xs font-medium rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 flex items-center gap-1 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      带书友观点问 AI
                    </button>
                  </div>

                  {isOpen && (
                    <div className="pt-2.5 border-t border-stone-100 space-y-2">
                      {loadingReviewsKey === key ? (
                        <div className="py-3 flex items-center gap-1.5 text-xs text-stone-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>拉取书友想法中…</span>
                        </div>
                      ) : rev && rev.thoughts.length > 0 ? (
                        rev.thoughts.map((t, ti) => (
                          <div key={t.reviewId || ti} className="bg-stone-50 rounded-lg p-2.5 text-xs space-y-1">
                            <span className="font-medium text-stone-700">{t.authorName}</span>
                            <p className="text-stone-600 leading-relaxed whitespace-pre-wrap">{t.content}</p>
                          </div>
                        ))
                      ) : (
                        <p className="text-xs text-stone-400 py-1">这条划线下暂无公开书友想法。</p>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
