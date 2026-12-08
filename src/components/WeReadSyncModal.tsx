import { useEffect, useState } from 'react';
import { X, BookMarked, Download, Loader2, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '../api';
import type { BookSummary } from '../types';

interface WeReadNotebook {
  bookId: string;
  title: string;
  author: string;
  cover: string;
  noteCount: number;
  reviewCount: number;
}

interface Props {
  hasWereadKey: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onImported: (book: BookSummary) => void;
}

export function WeReadSyncModal({ hasWereadKey, onClose, onOpenSettings, onImported }: Props) {
  const [loading, setLoading] = useState(false);
  const [notebooks, setNotebooks] = useState<WeReadNotebook[]>([]);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!hasWereadKey) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const res = await apiFetch<{ notebooks: WeReadNotebook[] }>('/api/weread/notebooks');
        if (!cancelled) setNotebooks(res.notebooks);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '拉取失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [hasWereadKey]);

  async function handleImport(nb: WeReadNotebook) {
    setImportingId(nb.bookId);
    setError('');
    try {
      const res = await apiFetch<{ book: BookSummary }>('/api/weread/import', {
        method: 'POST',
        body: JSON.stringify({
          bookId: nb.bookId,
          title: nb.title,
          author: nb.author,
          cover: nb.cover,
        }),
      });
      onImported(res.book);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImportingId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-lg max-h-[88dvh] flex flex-col bg-white text-stone-900 rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-100 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <BookMarked className="w-4 h-4 text-sky-600" />
            <h2 className="text-base font-semibold">同步微信读书笔记</h2>
          </div>
          <button onClick={onClose} className="text-stone-400 hover:text-stone-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!hasWereadKey ? (
            <div className="py-8 text-center space-y-3">
              <p className="text-sm text-stone-700 font-medium">尚未绑定微信读书 API Key</p>
              <p className="text-xs text-stone-500 leading-relaxed max-w-sm mx-auto">
                获取方式：在微信读书官方 AI Skill 授权页生成个人 Key（<code className="bg-stone-100 px-1 rounded">wrk-xxxx</code>），填入「设置」即可一键同步你的私人划线与想法。（全书热门划线与书友想法已默认开启，无需配置）
              </p>
              <button
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                className="px-4 py-2 text-xs font-medium bg-stone-900 hover:bg-stone-800 text-white rounded-xl cursor-pointer"
              >
                去设置填写微信读书 Key
              </button>
            </div>
          ) : loading ? (
            <div className="py-12 flex flex-col items-center gap-2 text-xs text-stone-400">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>正在拉取你的微信读书笔记本…</span>
            </div>
          ) : (
            <>
              {error && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                  {error}
                </div>
              )}
              {notebooks.length === 0 ? (
                <p className="text-xs text-stone-400 text-center py-8">未找到包含划线或想法的书籍</p>
              ) : (
                <div className="space-y-2.5">
                  {notebooks.map((nb) => (
                    <div
                      key={nb.bookId}
                      className="flex items-center gap-3 p-3 rounded-xl border border-stone-200/80 hover:border-amber-400 transition"
                    >
                      {nb.cover ? (
                        <img
                          src={nb.cover}
                          alt={nb.title}
                          className="w-10 h-14 rounded object-cover shrink-0 bg-stone-100"
                        />
                      ) : (
                        <div className="w-10 h-14 rounded bg-stone-200 shrink-0" />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-stone-900 truncate">{nb.title}</p>
                        <p className="text-[11px] text-stone-500 truncate">{nb.author || '未知作者'}</p>
                        <p className="text-[11px] text-stone-400 mt-0.5">
                          {nb.noteCount} 条划线 · {nb.reviewCount} 条想法
                        </p>
                      </div>
                      <button
                        disabled={importingId === nb.bookId}
                        onClick={() => handleImport(nb)}
                        className="px-3 py-1.5 text-xs font-medium bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white rounded-lg flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        {importingId === nb.bookId ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        同步
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-1.5 text-[11px] text-stone-400 pt-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>同步后会自动按章归类划线与想法，直接进入整章 AI 审阅。</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
