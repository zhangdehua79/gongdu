import { useEffect, useState } from 'react';
import { apiFetch, getToken, setToken } from './api';
import { AuthScreen } from './components/AuthScreen';
import { Bookshelf } from './components/Bookshelf';
import { Workbench } from './components/Workbench';
import { UploadBookModal, type UploadMode } from './components/UploadBookModal';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import type { User, BookSummary } from './types';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [inviteRequired, setInviteRequired] = useState(false);
  const [inviteBonusCny, setInviteBonusCny] = useState(1);
  const [user, setUser] = useState<User | null>(null);
  const [books, setBooks] = useState<BookSummary[]>([]);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [showUpload, setShowUpload] = useState(false);
  const [uploadMode, setUploadMode] = useState<UploadMode>('file');
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('account');

  async function refreshBooks() {
    const res = await apiFetch<{ books: BookSummary[] }>('/api/books');
    setBooks(res.books);
    return res.books;
  }

  async function refreshUser() {
    try {
      const me = await apiFetch<{ user: User }>('/api/auth/me');
      setUser(me.user);
      return me.user;
    } catch {
      return null;
    }
  }

  function openSettings(tab: SettingsTab = 'account') {
    setSettingsTab(tab);
    setShowSettings(true);
  }

  function openUpload(mode: UploadMode = 'file') {
    setUploadMode(mode);
    setShowUpload(true);
  }

  useEffect(() => {
    (async () => {
      try {
        const health = await apiFetch<{ inviteRequired: boolean; inviteBonusCny?: number }>('/api/health');
        setInviteRequired(health.inviteRequired);
        if (typeof health.inviteBonusCny === 'number' && health.inviteBonusCny > 0) {
          setInviteBonusCny(health.inviteBonusCny);
        }
        if (getToken()) {
          const me = await apiFetch<{ user: User }>('/api/auth/me');
          setUser(me.user);
          await refreshBooks();
        }
      } catch {
        setToken('');
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  if (booting) {
    return (
      <div className="h-[100dvh] flex items-center justify-center bg-[#faf8f5] text-sm text-stone-500">
        正在进入书房...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        inviteRequired={inviteRequired}
        inviteBonusCny={inviteBonusCny}
        onAuthed={async (authedUser) => {
          setUser(authedUser);
          await refreshBooks();
        }}
      />
    );
  }

  const handleLogout = () => {
    setToken('');
    setUser(null);
    setBooks([]);
    setSelectedBookId(null);
  };

  return (
    <>
      {selectedBookId ? (
        <Workbench
          user={user}
          books={books}
          initialBookId={selectedBookId}
          onBackToShelf={async () => {
            setSelectedBookId(null);
            await Promise.all([refreshBooks(), refreshUser()]);
          }}
          onRefreshBooks={async () => {
            const list = await refreshBooks();
            if (!list.some((b) => b.id === selectedBookId)) {
              setSelectedBookId(null);
            }
          }}
          onRefreshUser={refreshUser}
          onOpenUpload={() => openUpload('file')}
          onOpenSettings={(tab) => openSettings(tab)}
          onLogout={handleLogout}
        />
      ) : (
        <Bookshelf
          user={user}
          books={books}
          onSelectBook={(id) => setSelectedBookId(id)}
          onRefreshBooks={async () => {
            await refreshBooks();
          }}
          onOpenUpload={(mode) => openUpload(mode)}
          onOpenSettings={(tab) => openSettings(tab)}
          onLogout={handleLogout}
        />
      )}

      {showUpload && (
        <UploadBookModal
          hasWereadKey={Boolean(user.hasWereadKey)}
          initialMode={uploadMode}
          onClose={() => setShowUpload(false)}
          onOpenSettings={(tab) => openSettings(tab)}
          onUploaded={async (newBook) => {
            setShowUpload(false);
            await refreshBooks();
            setSelectedBookId(newBook.id);
          }}
        />
      )}

      {showSettings && (
        <SettingsModal
          user={user}
          initialTab={settingsTab}
          onClose={() => setShowSettings(false)}
          onUpdated={(u) => setUser(u)}
        />
      )}
    </>
  );
}
