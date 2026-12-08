import { useState, useRef, useEffect } from 'react';
import {
  Upload,
  X,
  FileText,
  Loader2,
  ClipboardType,
  BookMarked,
  Download,
  CheckCircle2,
} from 'lucide-react';
import { apiFetch } from '../api';
import type { SettingsTab } from './SettingsModal';
import type { BookSummary } from '../types';

export type UploadMode = 'file' | 'paste' | 'weread';

interface WeReadNotebook {
  bookId: string;
  title: string;
  author: string;
  cover: string;
  noteCount: number;
  reviewCount: number;
}

interface Props {
  hasWereadKey?: boolean;
  initialMode?: UploadMode;
  onClose: () => void;
  onOpenSettings?: (tab?: SettingsTab) => void;
  onUploaded: (book: BookSummary) => void;
}

export function UploadBookModal({
  hasWereadKey = false,
  initialMode = 'file',
  onClose,
  onOpenSettings,
  onUploaded,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [sourceMode, setSourceMode] = useState<UploadMode>(initialMode);
  const [file, setFile] = useState<File | null>(null);
  const [pasteContent, setPasteContent] = useState('');
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // WeRead tab state
  const [loadingNotebooks, setLoadingNotebooks] = useState(false);
  const [notebooksLoaded, setNotebooksLoaded] = useState(false);
  const [notebooks, setNotebooks] = useState<WeReadNotebook[]>([]);
  const [importingId, setImportingId] = useState<string | null>(null);

  useEffect(() => {
    if (sourceMode !== 'weread' || !hasWereadKey || notebooksLoaded) return;
    let cancelled = false;
    (async () => {
      setLoadingNotebooks(true);
      setError('');
      try {
        const res = await apiFetch<{ notebooks: WeReadNotebook[] }>('/api/weread/notebooks');
        if (!cancelled) {
          setNotebooks(res.notebooks);
          setNotebooksLoaded(true);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '拉取微信读书列表失败');
      } finally {
        if (!cancelled) setLoadingNotebooks(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceMode, hasWereadKey, notebooksLoaded]);

  function pickFile(f: File | null) {
    if (!f) return;
    setFile(f);
    setError('');
  }

  async function handleWeReadImport(nb: WeReadNotebook) {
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
      onUploaded(res.book);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImportingId(null);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (sourceMode === 'file') {
      if (!file) {
        setError('请先选择一个电子书文件');
        return;
      }
      setLoading(true);
      try {
        const form = new FormData();
        form.append('file', file);
        if (title.trim()) form.append('title', title.trim());
        if (author.trim()) form.append('author', author.trim());
        form.append('learningStyle', 'auto');
        form.append('aiStrictness', 'objective');

        const res = await apiFetch<{ book: BookSummary }>('/api/books/upload', {
          method: 'POST',
          body: form,
        });
        onUploaded(res.book);
      } catch (err) {
        setError(err instanceof Error ? err.message : '上传解析失败');
      } finally {
        setLoading(false);
      }
    } else if (sourceMode === 'paste') {
      if (!title.trim()) {
        setError('请输入书名或文章标题');
        return;
      }
      if (pasteContent.trim().length < 20) {
        setError('请粘贴至少 20 字的正文内容');
        return;
      }
      setLoading(true);
      try {
        const res = await apiFetch<{ book: BookSummary }>('/api/books/text', {
          method: 'POST',
          body: JSON.stringify({
            title: title.trim(),
            author: author.trim(),
            content: pasteContent,
            learningStyle: 'auto',
            aiStrictness: 'objective',
          }),
        });
        onUploaded(res.book);
      } catch (err) {
        setError(err instanceof Error ? err.message : '创建失败');
      } finally {
        setLoading(false);
      }
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-stone-900/40 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[92dvh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-stone-100 shrink-0">
          <h2 className="text-base font-semibold text-stone-900">导入新书</h2>
          <button onClick={onClose} className="text-stone-400 hover:text-stone-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 sm:px-6 pt-4 shrink-0">
          {/* 3-Mode Switcher */}
          <div className="grid grid-cols-3 bg-stone-100 rounded-xl p-1 text-xs font-medium gap-1">
            <button
              type="button"
              onClick={() => {
                setSourceMode('file');
                setError('');
              }}
              className={`py-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                sourceMode === 'file' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>上传文件</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('paste');
                setError('');
              }}
              className={`py-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                sourceMode === 'paste' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <ClipboardType className="w-3.5 h-3.5" />
              <span>粘贴长文</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('weread');
                setError('');
              }}
              className={`py-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                sourceMode === 'weread' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <BookMarked className="w-3.5 h-3.5 text-sky-600" />
              <span>微信读书</span>
            </button>
          </div>
        </div>

        {sourceMode === 'weread' ? (
          <div className="p-5 sm:p-6 space-y-4 overflow-y-auto flex-1">
            {!hasWereadKey ? (
              <div className="py-6 text-center space-y-3">
                <p className="text-sm text-stone-700 font-medium">尚未绑定微信读书 API Key</p>
                <p className="text-xs text-stone-500 leading-relaxed max-w-sm mx-auto">
                  绑定 <code className="bg-stone-100 px-1 rounded">wrk-</code> 密钥后，上传电子书时会自动融合你的微信读书划线，也可在此直接导入仅存于微信读书的笔记。
                </p>
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSettings('weread');
                    }}
                    className="px-4 py-2 text-xs font-medium bg-stone-900 hover:bg-stone-800 text-white rounded-xl cursor-pointer"
                  >
                    去设置绑定微信读书 Key
                  </button>
                )}
              </div>
            ) : loadingNotebooks ? (
              <div className="py-10 flex flex-col items-center gap-2 text-xs text-stone-400">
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
                          type="button"
                          disabled={importingId === nb.bookId}
                          onClick={() => handleWeReadImport(nb)}
                          className="px-3 py-1.5 text-xs font-medium bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white rounded-lg flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          {importingId === nb.bookId ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          导入
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1.5 text-[11px] text-stone-400 pt-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>若书架中已有同名电子书，会自动将划线与想法融合进正文。</span>
                </div>
              </>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-4 overflow-y-auto">
            {sourceMode === 'file' ? (
              <div className="space-y-2">
                <div
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    pickFile(e.dataTransfer.files?.[0] || null);
                  }}
                  className="border-2 border-dashed border-stone-200 hover:border-amber-500 rounded-xl p-6 text-center cursor-pointer transition bg-stone-50/60"
                >
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".epub,.pdf,.zip,.txt,.md,.markdown"
                    className="hidden"
                    onChange={(e) => pickFile(e.target.files?.[0] || null)}
                  />
                  {file ? (
                    <div className="flex items-center justify-center gap-2.5 text-stone-800">
                      <FileText className="w-5 h-5 text-amber-600 shrink-0" />
                      <span className="text-sm font-medium truncate max-w-[200px] sm:max-w-xs">{file.name}</span>
                      <span className="text-xs text-stone-400 shrink-0">
                        ({(file.size / 1024 / 1024).toFixed(2)} MB)
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <Upload className="w-7 h-7 mx-auto text-stone-400" />
                      <p className="text-sm text-stone-700 font-medium">点击选择或拖拽电子书到这里</p>
                      <p className="text-xs text-stone-400">
                        支持 EPUB / PDF / ZIP（自动解压） / TXT / MD（最大 50MB）
                      </p>
                    </div>
                  )}
                </div>

                {hasWereadKey && (
                  <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 bg-emerald-50/70 border border-emerald-200/70 rounded-lg px-3 py-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>已绑定微信读书：上传后将自动同步本书的个人划线与想法</span>
                  </div>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">
                  粘贴正文内容（支持用 `# 标题` 自动分章）
                </label>
                <textarea
                  rows={6}
                  value={pasteContent}
                  onChange={(e) => setPasteContent(e.target.value)}
                  placeholder="把文章、论文或电子书章节粘贴到这里..."
                  className="w-full px-3 py-2 text-sm rounded-xl border border-stone-200 focus:outline-none focus:border-amber-600"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">
                  {sourceMode === 'file' ? '书名（留空由 AI 自动识别）' : '书名 / 文章标题'}
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={sourceMode === 'file' ? '留空自动识别正式书名' : '例如：非暴力沟通'}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:border-amber-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">作者（留空由 AI 自动识别）</label>
                <input
                  type="text"
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  placeholder="留空自动识别"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:border-amber-600"
                />
              </div>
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
                disabled={loading || (sourceMode === 'file' ? !file : !pasteContent.trim())}
                className="px-5 py-2 text-sm font-medium bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white rounded-lg flex items-center gap-2 cursor-pointer"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                {loading
                  ? hasWereadKey && sourceMode === 'file'
                    ? '解析并同步划线中...'
                    : '解析章节中...'
                  : sourceMode === 'file'
                  ? '上传并拆章'
                  : '创建并开始精读'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
