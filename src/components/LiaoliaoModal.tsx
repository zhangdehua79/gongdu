import { useEffect, useState, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { X, Sparkles, Send, Loader2, RefreshCw, BookmarkCheck, CheckCircle2 } from 'lucide-react';
import { apiFetch, apiStream } from '../api';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface ChatSession {
  id: string;
  scope: 'global' | 'book';
  book_id: string;
  title: string;
  messages: ChatMessage[];
  updated_at: string;
}

interface Props {
  scope: 'global' | 'book';
  bookId?: string;
  bookTitle?: string;
  onClose: () => void;
}

const DISCARD_WARN_KEY = 'gongdu_discard_warned';

export function LiaoliaoModal({ scope, bookId = '', bookTitle, onClose }: Props) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [draftMessages, setDraftMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [pendingUser, setPendingUser] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [error, setError] = useState('');
  const [pendingLeaveAction, setPendingLeaveAction] = useState<'close' | 'new' | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const activeSession = sessions.find((s) => s.id === activeId) || null;
  const currentMessages = activeSession ? activeSession.messages : draftMessages;
  const isDraft = !activeSession;
  const hasUnsavedUserChat = isDraft && draftMessages.some((m) => m.role === 'user');

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [streamingText, pendingUser, currentMessages.length]);

  const startProactiveOpen = async () => {
    setBusy(true);
    setError('');
    setSavedNotice('');
    setStreamingText('');
    setPendingUser('');
    setActiveId('');
    setDraftMessages([]);
    try {
      const res = await apiStream<{ saved?: boolean; messages?: ChatMessage[]; session?: ChatSession }>(
        '/api/liaoliao/open-stream',
        { scope, bookId: scope === 'book' ? bookId : undefined },
        (delta) => setStreamingText((prev) => prev + delta)
      );
      if (res.session) {
        setSessions((prev) => [res.session!, ...prev]);
        setActiveId(res.session.id);
      } else if (res.messages) {
        setDraftMessages(res.messages);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 开场失败');
    } finally {
      setBusy(false);
      setStreamingText('');
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const q = `scope=${scope}${scope === 'book' && bookId ? `&bookId=${encodeURIComponent(bookId)}` : ''}`;
        const res = await apiFetch<{ sessions: ChatSession[] }>(`/api/liaoliao/sessions?${q}`);
        if (cancelled) return;
        setSessions(res.sessions);
        // Always start a fresh ephemeral chat on open (saved chats remain accessible in dropdown)
        await startProactiveOpen();
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [scope, bookId]);

  async function handleSaveDraft(): Promise<boolean> {
    if (saving || currentMessages.length === 0) return false;
    setSaving(true);
    setError('');
    try {
      const res = await apiFetch<{ session: ChatSession }>('/api/liaoliao/save', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: activeId || undefined,
          scope,
          bookId: scope === 'book' ? bookId : undefined,
          messages: currentMessages,
        }),
      });
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === res.session.id);
        return exists ? prev.map((s) => (s.id === res.session.id ? res.session : s)) : [res.session, ...prev];
      });
      setActiveId(res.session.id);
      setDraftMessages([]);
      setSavedNotice(`已保存对话《${res.session.title}》`);
      setTimeout(() => setSavedNotice(''), 3000);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
      return false;
    } finally {
      setSaving(false);
    }
  }

  function requestLeave(action: 'close' | 'new') {
    if (busy) return;
    if (hasUnsavedUserChat && !localStorage.getItem(DISCARD_WARN_KEY)) {
      setPendingLeaveAction(action);
      return;
    }
    if (action === 'close') onClose();
    else void startProactiveOpen();
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true);
    setError('');
    setSavedNotice('');
    setInput('');
    setPendingUser(text);
    setStreamingText('');
    try {
      const res = await apiStream<{ saved?: boolean; session?: ChatSession; messages?: ChatMessage[] }>(
        '/api/liaoliao/send-stream',
        {
          sessionId: activeId || undefined,
          scope,
          bookId: scope === 'book' ? bookId : undefined,
          messages: activeId ? undefined : draftMessages,
          message: text,
        },
        (delta) => setStreamingText((prev) => prev + delta)
      );
      if (res.session) {
        setActiveId(res.session.id);
        setDraftMessages([]);
        setSessions((prev) => {
          const exists = prev.some((s) => s.id === res.session!.id);
          return exists ? prev.map((s) => (s.id === res.session!.id ? res.session! : s)) : [res.session!, ...prev];
        });
        if (res.saved && !activeId) {
          setSavedNotice(`已自动保存并命名《${res.session.title}》`);
          setTimeout(() => setSavedNotice(''), 3000);
        }
      } else if (res.messages) {
        setDraftMessages(res.messages);
      }
    } catch (err) {
      setInput(text);
      setError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setBusy(false);
      setPendingUser('');
      setStreamingText('');
    }
  }

  return (
    <div
      onClick={() => requestLeave('close')}
      className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl h-[88dvh] sm:h-[78vh] flex flex-col bg-white text-stone-900 rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl overflow-hidden relative"
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-stone-100 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">
                {scope === 'book' ? `聊聊 · 《${bookTitle || '本书'}》` : '聊聊 · 全书架跨界漫谈'}
              </h2>
              <p className="text-[11px] text-stone-400 truncate">
                {activeSession ? `已保存：${activeSession.title}` : '临时漫谈 · 点「保存」或告诉 AI 保存才会留档'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isDraft && currentMessages.length > 0 && (
              <button
                type="button"
                onClick={handleSaveDraft}
                disabled={saving || busy}
                title="保存对话并由 AI 自动命名"
                className="px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 rounded-lg flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookmarkCheck className="w-3.5 h-3.5" />}
                <span>保存</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => requestLeave('new')}
              disabled={busy}
              title="开启新话题"
              className="px-2.5 py-1.5 text-xs font-medium text-amber-900 bg-amber-50 hover:bg-amber-100 rounded-lg flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              <span>新话题</span>
            </button>
            <button
              onClick={() => requestLeave('close')}
              className="p-1.5 text-stone-400 hover:text-stone-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Saved Sessions Switcher */}
        {sessions.length > 0 && (
          <div className="px-4 py-2 border-b border-stone-100 bg-stone-50/50 shrink-0">
            <select
              value={activeId}
              onChange={(e) => {
                setActiveId(e.target.value);
                setError('');
              }}
              className="w-full text-xs bg-white border border-stone-200 rounded-lg px-2.5 py-1.5 focus:outline-none"
            >
              <option value="">当前临时对话（未保存）</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  ★ {s.title}（{s.updated_at.slice(0, 10)}）
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Saved Toast */}
        {savedNotice && (
          <div className="mx-4 mt-2.5 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-1.5 shrink-0">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{savedNotice}</span>
          </div>
        )}

        {/* Messages */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {error}
            </div>
          )}

          {currentMessages.map((m, idx) => (
            <div
              key={idx}
              className={`rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                m.role === 'user'
                  ? 'bg-stone-900 text-white ml-8'
                  : 'bg-stone-100/90 text-stone-800 mr-4'
              }`}
            >
              {m.role === 'assistant' ? (
                <div className="md-body text-xs sm:text-[13px]">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                </div>
              ) : (
                <p className="whitespace-pre-wrap text-xs sm:text-[13px]">{m.content}</p>
              )}
            </div>
          ))}

          {pendingUser && (
            <div className="rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed bg-stone-900 text-white ml-8">
              <p className="whitespace-pre-wrap">{pendingUser}</p>
            </div>
          )}

          {busy && (
            <div className="rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed bg-stone-100/90 text-stone-800 mr-4">
              {streamingText ? (
                <div className="md-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingText}</ReactMarkdown>
                </div>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-stone-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  正在思考…
                </span>
              )}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Input */}
        <form onSubmit={handleSend} className="p-3 border-t border-stone-100 bg-white flex items-center gap-2 shrink-0">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="聊聊你的想法…（想留档可点右上角「保存」或直接说「保存这个对话」）"
            className="flex-1 px-3.5 py-2 text-xs sm:text-sm rounded-xl border border-stone-200 focus:outline-none focus:border-amber-600"
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            className="p-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white cursor-pointer"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>

        {/* First-time Unsaved Discard Notice */}
        {pendingLeaveAction && (
          <div className="absolute inset-0 z-20 bg-stone-900/40 backdrop-blur-[1px] flex items-center justify-center p-4">
            <div className="w-full max-w-xs bg-white rounded-2xl border border-stone-200 shadow-2xl p-5 space-y-3.5">
              <h3 className="text-sm font-semibold text-stone-900">未保存的对话将自动丢弃</h3>
              <p className="text-xs text-stone-500 leading-relaxed">
                普通漫谈默认不写入历史列表。如果你希望保留本次对话并自动起名，可以点击「保存并继续」。（此提示仅显示一次）
              </p>
              <div className="space-y-1.5 pt-1">
                <button
                  type="button"
                  disabled={saving}
                  onClick={async () => {
                    localStorage.setItem(DISCARD_WARN_KEY, '1');
                    const ok = await handleSaveDraft();
                    const act = pendingLeaveAction;
                    setPendingLeaveAction(null);
                    if (ok) {
                      if (act === 'close') onClose();
                      else void startProactiveOpen();
                    }
                  }}
                  className="w-full py-2 px-3 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-medium cursor-pointer"
                >
                  {saving ? '保存中...' : '保存对话并继续'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    localStorage.setItem(DISCARD_WARN_KEY, '1');
                    const act = pendingLeaveAction;
                    setPendingLeaveAction(null);
                    if (act === 'close') onClose();
                    else void startProactiveOpen();
                  }}
                  className="w-full py-2 px-3 rounded-xl border border-stone-200 hover:bg-stone-50 text-stone-600 text-xs font-medium cursor-pointer"
                >
                  直接丢弃
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
