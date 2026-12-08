const TOKEN_KEY = 'book_learning_token';

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token: string) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error((data as { error?: string }).error || `请求失败 (${resp.status})`);
  }
  return data as T;
}

export async function apiStream<T>(
  path: string,
  body: Record<string, unknown>,
  onDelta: (delta: string) => void
): Promise<T> {
  const token = getToken();
  const resp = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok || !resp.body) {
    const data = await resp.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `流式请求失败 (${resp.status})`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let donePayload: T | null = null;
  let streamError: string | null = null;

  const processBlock = (block: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const rawLine of block.split('\n')) {
      const line = rawLine.trimEnd();
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    try {
      const parsed = JSON.parse(rawData);
      if (eventName === 'delta' && typeof parsed.delta === 'string') {
        onDelta(parsed.delta);
      } else if (eventName === 'done') {
        donePayload = parsed as T;
      } else if (eventName === 'error') {
        streamError = parsed.error || 'AI 处理失败';
      }
    } catch {
      // ignore malformed chunk
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() || '';
    for (const b of blocks) {
      if (b.trim()) processBlock(b);
    }
  }
  if (buffer.trim()) processBlock(buffer);

  if (streamError) throw new Error(streamError);
  if (!donePayload) throw new Error('流式响应提前中断，请重试');
  return donePayload;
}

export async function downloadBookMarkdown(bookId: string, filename: string) {
  const token = getToken();
  const resp = await fetch(`/api/books/${bookId}/export`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!resp.ok) throw new Error('导出失败');
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}_学习档案.md`;
  a.click();
  URL.revokeObjectURL(url);
}
