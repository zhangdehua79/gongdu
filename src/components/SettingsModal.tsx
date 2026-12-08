import { useState } from 'react';
import {
  X,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Ticket,
  BookMarked,
  User as UserIcon,
  Cpu,
  Eye,
  EyeOff,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../api';
import type { User } from '../types';

export type SettingsTab = 'account' | 'ai' | 'weread';

interface Props {
  user: User;
  initialTab?: SettingsTab;
  onClose: () => void;
  onUpdated: (user: User) => void;
}

const AI_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek（推荐）',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
];

export function SettingsModal({ user, initialTab = 'account', onClose, onUpdated }: Props) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  const [displayName, setDisplayName] = useState(user.displayName);
  const [readingProfile, setReadingProfile] = useState(user.readingProfile || '');
  const [aiBaseUrl, setAiBaseUrl] = useState(user.aiBaseUrl || 'https://api.deepseek.com/v1');
  const [aiModel, setAiModel] = useState(
    !user.aiModel || user.aiModel === 'deepseek-flash' ? 'deepseek-chat' : user.aiModel
  );
  const [aiApiKey, setAiApiKey] = useState('');
  const [showAiKey, setShowAiKey] = useState(false);

  const [wereadApiKey, setWereadApiKey] = useState('');
  const [showWereadKey, setShowWereadKey] = useState(false);

  const [redeemCode, setRedeemCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  function switchTab(next: SettingsTab) {
    setTab(next);
    setFeedback(null);
  }

  async function save(opts?: { clearPersonalKey?: boolean; clearWereadKey?: boolean }) {
    setFeedback(null);

    // Client-side validation for clear, immediate error messages
    if (tab === 'account' && !opts && displayName.trim().length === 0) {
      setFeedback({ type: 'err', text: '显示昵称不能为空' });
      return;
    }
    if (tab === 'ai' && !opts?.clearPersonalKey) {
      const url = aiBaseUrl.trim();
      if (url && !/^https?:\/\/.+/i.test(url)) {
        setFeedback({ type: 'err', text: 'Base URL 格式不正确，请以 https:// 或 http:// 开头' });
        return;
      }
      if (!user.hasPersonalAiKey && !aiApiKey.trim()) {
        setFeedback({ type: 'err', text: '请先填入你的 API Key（sk-...）再保存' });
        return;
      }
    }
    if (tab === 'weread' && !opts?.clearWereadKey) {
      const k = wereadApiKey.trim();
      if (!k) {
        setFeedback({
          type: 'err',
          text: user.hasWereadKey ? '如需更换请输入新的 wrk- 密钥，或点击下方「解绑」' : '请先粘贴微信读书 API Key（wrk-...）',
        });
        return;
      }
      if (!k.startsWith('wrk-')) {
        setFeedback({ type: 'err', text: '微信读书 API Key 应以 wrk- 开头，请检查是否复制完整' });
        return;
      }
    }

    setSaving(true);
    try {
      const body: Record<string, unknown> = {};
      if (tab === 'account') {
        body.displayName = displayName.trim();
        body.readingProfile = readingProfile.trim();
      } else if (tab === 'ai') {
        body.aiBaseUrl = aiBaseUrl.trim() || 'https://api.deepseek.com/v1';
        body.aiModel = aiModel.trim() || 'deepseek-chat';
        if (aiApiKey.trim()) body.aiApiKey = aiApiKey.trim();
        if (opts?.clearPersonalKey) body.clearPersonalKey = true;
      } else if (tab === 'weread') {
        if (wereadApiKey.trim()) body.wereadApiKey = wereadApiKey.trim();
        if (opts?.clearWereadKey) body.clearWereadKey = true;
      }

      const res = await apiFetch<{ user: User }>('/api/auth/settings', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      onUpdated(res.user);
      setAiApiKey('');
      setWereadApiKey('');

      if (opts?.clearPersonalKey) {
        setFeedback({ type: 'ok', text: '已清除个人 AI Key，切回平台默认额度' });
      } else if (opts?.clearWereadKey) {
        setFeedback({ type: 'ok', text: '已解绑个人微信读书 API Key' });
      } else if (tab === 'account') {
        setFeedback({ type: 'ok', text: '账号信息与跨书印象已保存' });
      } else if (tab === 'ai') {
        setFeedback({ type: 'ok', text: 'AI 模型配置已保存，后续对话将立即生效' });
      } else {
        setFeedback({ type: 'ok', text: '微信读书 API Key 已绑定，现在可去书架一键同步笔记' });
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '保存失败，请稍后重试' });
    } finally {
      setSaving(false);
    }
  }

  async function handleRedeem() {
    const code = redeemCode.trim();
    if (!code) {
      setFeedback({ type: 'err', text: '请先输入充值码' });
      return;
    }
    setRedeeming(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ addedCny: number; user: User }>('/api/billing/redeem', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      onUpdated(res.user);
      setRedeemCode('');
      setFeedback({
        type: 'ok',
        text: `兑换成功！到账 ¥${res.addedCny.toFixed(2)}，当前余额 ¥${(res.user.balanceCny || 0).toFixed(2)}`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '兑换失败，请检查充值码是否正确' });
    } finally {
      setRedeeming(false);
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[90dvh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl overflow-hidden safe-bottom"
      >
        {/* Fixed Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-stone-100 shrink-0">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-amber-700" />
            <h2 className="text-base font-semibold text-stone-900">设置</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="p-1 text-stone-400 hover:text-stone-700 rounded-lg hover:bg-stone-100 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Clean 3-Tab Switcher */}
        <div className="px-5 sm:px-6 pt-3 pb-2 border-b border-stone-100 bg-stone-50/60 shrink-0">
          <div className="grid grid-cols-3 gap-1 bg-stone-200/60 p-1 rounded-xl text-xs font-medium">
            <button
              type="button"
              onClick={() => switchTab('account')}
              className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                tab === 'account' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <UserIcon className="w-3.5 h-3.5" />
              <span>账号与额度</span>
            </button>
            <button
              type="button"
              onClick={() => switchTab('ai')}
              className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                tab === 'ai' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              <span>AI 模型</span>
              {user.hasPersonalAiKey && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />}
            </button>
            <button
              type="button"
              onClick={() => switchTab('weread')}
              className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                tab === 'weread' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <BookMarked className="w-3.5 h-3.5" />
              <span>微信读书</span>
              {user.hasWereadKey && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />}
            </button>
          </div>
        </div>

        {/* Sticky Feedback Banner (always immediately visible!) */}
        {feedback && (
          <div
            className={`mx-5 sm:mx-6 mt-3 flex items-start gap-2 text-xs rounded-xl px-3.5 py-2.5 border shrink-0 ${
              feedback.type === 'ok'
                ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
                : 'text-red-800 bg-red-50 border-red-200'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            )}
            <span className="flex-1 leading-relaxed">{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="opacity-60 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Scrollable Tab Content */}
        <div className="p-5 sm:p-6 space-y-5 overflow-y-auto flex-1">
          {tab === 'account' && (
            <>
              {/* Balance Card */}
              <div className="rounded-xl bg-gradient-to-br from-amber-50 to-orange-50/50 border border-amber-200/80 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-amber-900/80 font-medium">AI 账户余额</span>
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/80 text-amber-900 border border-amber-200/70">
                    {user.usingPersonalKey ? '当前用个人 Key（不扣余额）' : '按真实 Token 实时扣费'}
                  </span>
                </div>
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl font-semibold text-stone-900 tabular-nums">
                    ¥{(user.balanceCny || 0).toFixed(2)}
                  </span>
                  <span className="text-xs text-stone-500">
                    {user.usingPersonalKey
                      ? `模型：${user.effectiveModel}`
                      : user.serverAiConfigured
                      ? `默认模型：${user.effectiveModel}`
                      : '暂未配置默认模型，请切换到「AI 模型」填入个人 Key'}
                  </span>
                </div>
              </div>

              {/* Redeem Code */}
              <div className="rounded-xl border border-stone-200 p-4 space-y-2.5">
                <label className="flex items-center gap-1.5 text-xs font-medium text-stone-800">
                  <Ticket className="w-3.5 h-3.5 text-amber-700" />
                  兑换充值码
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={redeemCode}
                    onChange={(e) => setRedeemCode(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleRedeem()}
                    placeholder="输入充值码，如 READ-5Y-XXXX"
                    className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border border-stone-200 focus:outline-none focus:ring-2 focus:ring-amber-600/25 focus:border-amber-600 font-mono uppercase"
                  />
                  <button
                    type="button"
                    disabled={redeeming || !redeemCode.trim()}
                    onClick={handleRedeem}
                    className="px-4 py-2 text-xs font-medium bg-amber-700 hover:bg-amber-800 disabled:opacity-40 text-white rounded-lg shrink-0 cursor-pointer"
                  >
                    {redeeming ? '兑换中...' : '立即兑换'}
                  </button>
                </div>
              </div>

              {/* Profile */}
              <div className="space-y-3 pt-1">
                <div>
                  <label className="block text-xs font-medium text-stone-500 mb-1">登录用户名</label>
                  <input
                    type="text"
                    disabled
                    value={user.username}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 bg-stone-50 text-stone-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">显示昵称</label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="输入你想显示的称呼"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:ring-2 focus:ring-amber-600/25 focus:border-amber-600"
                  />
                </div>
                <div className="pt-1">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-stone-700">AI 对我的印象（跨书记忆）</label>
                    {readingProfile.trim() && (
                      <button
                        type="button"
                        onClick={() => setReadingProfile('')}
                        className="text-[11px] text-stone-400 hover:text-red-600 cursor-pointer"
                      >
                        清空
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={4}
                    value={readingProfile}
                    onChange={(e) => setReadingProfile(e.target.value)}
                    placeholder="随着你审阅章节和保存精选讨论，AI 会悄悄在这里沉淀你的阅读偏好、关注母题和舒服的对话方式；你也可以直接手写告诉它（例如：讨厌爹味说教，喜欢结合现实案例聊）"
                    className="w-full px-3 py-2 text-xs leading-relaxed rounded-lg border border-stone-200 focus:outline-none focus:ring-2 focus:ring-amber-600/25 focus:border-amber-600 resize-y"
                  />
                </div>
              </div>
            </>
          )}

          {tab === 'ai' && (
            <>
              <div className="rounded-xl bg-stone-50 border border-stone-200/80 p-3.5 text-xs text-stone-600 leading-relaxed space-y-1">
                <p className="font-medium text-stone-800">
                  当前状态：
                  {user.hasPersonalAiKey ? (
                    <span className="text-emerald-700">已绑定个人 API Key（不扣平台余额）</span>
                  ) : (
                    <span className="text-amber-800">使用平台默认 DeepSeek 额度</span>
                  )}
                </p>
                <p>接入自己的 OpenAI 兼容 API Key 后可无限畅聊，费用由模型官方直接结算。</p>
              </div>

              {/* Quick Presets */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-stone-600">快捷预设</span>
                <div className="flex flex-wrap gap-2">
                  {AI_PRESETS.map((p) => {
                    const active = aiBaseUrl.trim() === p.baseUrl && aiModel.trim() === p.model;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setAiBaseUrl(p.baseUrl);
                          setAiModel(p.model);
                          setFeedback(null);
                        }}
                        className={`px-3 py-1.5 text-xs rounded-lg border transition cursor-pointer ${
                          active
                            ? 'border-amber-600 bg-amber-50 text-amber-900 font-medium'
                            : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    API Key {user.hasPersonalAiKey && <span className="text-emerald-700 font-normal">（已保存，留空不变）</span>}
                  </label>
                  <div className="relative">
                    <input
                      type={showAiKey ? 'text' : 'password'}
                      autoComplete="off"
                      value={aiApiKey}
                      onChange={(e) => setAiApiKey(e.target.value)}
                      placeholder={user.hasPersonalAiKey ? '已安全保存，输入新密钥可覆盖' : '粘贴你的 sk-... 密钥'}
                      className="w-full pl-3 pr-9 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:ring-2 focus:ring-amber-600/25 focus:border-amber-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAiKey((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 cursor-pointer"
                    >
                      {showAiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">Base URL（OpenAI 兼容接口）</label>
                  <input
                    type="text"
                    value={aiBaseUrl}
                    onChange={(e) => setAiBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:ring-2 focus:ring-amber-600/25 focus:border-amber-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">模型名称</label>
                  <input
                    type="text"
                    value={aiModel}
                    onChange={(e) => setAiModel(e.target.value)}
                    placeholder="deepseek-chat / gpt-4o-mini"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:ring-2 focus:ring-amber-600/25 focus:border-amber-600"
                  />
                </div>
              </div>
            </>
          )}

          {tab === 'weread' && (
            <>
              <div className="rounded-xl bg-sky-50/70 border border-sky-200/80 p-3.5 text-xs text-sky-950 leading-relaxed space-y-1">
                <p className="font-medium">
                  当前状态：
                  {user.hasWereadKey ? (
                    <span className="text-emerald-700">已绑定个人微信读书 Key</span>
                  ) : (
                    <span className="text-stone-600">未绑定（仍可免费查看全书热门划线与书友想法）</span>
                  )}
                </p>
                <p className="text-sky-900/80">
                  绑定个人 Key 后，可在书架一键同步你在微信读书里的<strong>个人划线与想法</strong>，直接融合显示在电子书正文中。
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-stone-700">
                  微信读书 API Key
                </label>
                <div className="relative">
                  <input
                    type={showWereadKey ? 'text' : 'password'}
                    autoComplete="off"
                    value={wereadApiKey}
                    onChange={(e) => setWereadApiKey(e.target.value)}
                    placeholder={user.hasWereadKey ? '已绑定，输入新 wrk-... 密钥可覆盖' : '粘贴 wrk- 开头的个人密钥'}
                    className="w-full pl-3 pr-9 py-2 text-sm rounded-lg border border-stone-200 focus:outline-none focus:ring-2 focus:ring-amber-600/25 focus:border-amber-600 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowWereadKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 cursor-pointer"
                  >
                    {showWereadKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="rounded-xl bg-stone-50 border border-stone-200/70 p-3.5 text-xs text-stone-600 space-y-1.5 leading-relaxed">
                <p className="font-medium text-stone-800">如何获取微信读书 API Key？</p>
                <ol className="list-decimal list-inside space-y-1 text-[11px] text-stone-500">
                  <li>打开手机「微信读书」App → 进入底部「我」</li>
                  <li>点击右上角「设置」→ 找到「微信读书 Skill / API Key」</li>
                  <li>生成并复制以 <code className="bg-white border border-stone-200 px-1 rounded text-amber-800">wrk-</code> 开头的密钥粘贴到上方即可</li>
                </ol>
              </div>
            </>
          )}
        </div>

        {/* Fixed Footer Actions */}
        <div className="px-5 sm:px-6 py-3.5 border-t border-stone-100 bg-white flex items-center justify-between gap-2 shrink-0">
          <div>
            {tab === 'ai' && user.hasPersonalAiKey && (
              <button
                type="button"
                disabled={saving}
                onClick={() => save({ clearPersonalKey: true })}
                className="inline-flex items-center gap-1 text-xs text-stone-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                清除个人 AI Key
              </button>
            )}
            {tab === 'weread' && user.hasWereadKey && (
              <button
                type="button"
                disabled={saving}
                onClick={() => save({ clearWereadKey: true })}
                className="inline-flex items-center gap-1 text-xs text-stone-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                解绑微信读书
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs sm:text-sm text-stone-600 hover:bg-stone-100 rounded-lg cursor-pointer"
            >
              关闭
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => save()}
              className="px-4 py-2 text-xs sm:text-sm font-medium bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
            >
              {saving
                ? '保存中...'
                : tab === 'account'
                ? '保存昵称'
                : tab === 'ai'
                ? '保存 AI 配置'
                : '保存微信读书 Key'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
