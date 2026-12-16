/**
 * Live updates.
 *
 * Everything social in JACo's used to load once, on mount, and never again: a
 * hype you just gave showed up after a reload, someone else's upload only
 * appeared if you happened to navigate. This subscribes to one append-only
 * table (`jacos_pings`) over Supabase realtime and re-runs the caller's refresh
 * when anything happens.
 *
 * Three layers, because realtime is not guaranteed:
 *   1. a websocket (`postgres_changes` on `jacos_pings`),
 *   2. a cheap poll of the newest `seq` — covers a blocked socket, a sleeping
 *      tab and a project where realtime is not enabled,
 *   3. a refetch on `visibilitychange`/`focus`/`online` so a tab that was in
 *      the background catches up the moment you look at it.
 */

import { SUPABASE_URL, SUPABASE_KEY } from './supabase';

type Listener = (kind: string) => void;

const listeners = new Set<Listener>();
const ROWS = `${SUPABASE_URL}/rest/v1/jacos_pings`;

let started = false;
let socket: WebSocket | null = null;
let socketRetry = 0;
let polling = false;
let lastSeq = 0;
let pollTimer: number | null = null;

function emit(kind: string): void {
  for (const fn of [...listeners]) {
    try {
      fn(kind);
    } catch {
      /* one broken listener must not stop the others */
    }
  }
}

async function newestSeq(): Promise<number> {
  const res = await fetch(`${ROWS}?select=seq&order=seq.desc&limit=1`, {
    headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${SUPABASE_KEY}` },
    cache: 'no-store',
  });
  if (!res.ok) return lastSeq;
  const rows = (await res.json()) as { seq?: number }[];
  const seq = Number(rows?.[0]?.seq ?? 0);
  return Number.isFinite(seq) ? seq : lastSeq;
}

/** One poll: if anything landed since the last look, tell everyone. */
async function pollOnce(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    const seq = await newestSeq();
    if (lastSeq === 0) {
      lastSeq = seq;
      return;
    }
    if (seq > lastSeq) {
      lastSeq = seq;
      emit('any');
    }
  } catch {
    /* offline — the next poll or the focus hook will catch up */
  } finally {
    polling = false;
  }
}

function startPolling(): void {
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(() => void pollOnce(), 20_000);
}

function connectSocket(): void {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  const url = `${SUPABASE_URL.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(SUPABASE_KEY)}&vsn=1.0.0`;
  try {
    socket = new WebSocket(url);
  } catch {
    socket = null;
    return;
  }
  socket.onopen = () => {
    socketRetry = 0;
    socket?.send(
      JSON.stringify({
        topic: 'realtime:jacos-live',
        event: 'phx_join',
        ref: '1',
        payload: {
          config: {
            broadcast: { self: false },
            presence: { key: '' },
            postgres_changes: [{ event: 'INSERT', schema: 'public', table: 'jacos_pings' }],
          },
        },
      }),
    );
  };
  socket.onmessage = (event) => {
    try {
      const msg = JSON.parse(String(event.data)) as { event?: string; payload?: { data?: { kind?: string } } };
      if (msg.event === 'postgres_changes') {
        void pollOnce();
        emit(msg.payload?.data?.kind ?? 'any');
      }
    } catch {
      /* not our frame */
    }
  };
  socket.onclose = () => {
    socket = null;
    // back off, but never give up: the poll keeps working meanwhile
    socketRetry = Math.min(socketRetry + 1, 6);
    window.setTimeout(connectSocket, 2_000 * socketRetry);
  };
  socket.onerror = () => {
    socket?.close();
  };
}

/** Subscribe to "something changed". Returns the unsubscribe. */
export function onLiveChange(fn: Listener): () => void {
  listeners.add(fn);
  if (!started) {
    started = true;
    void pollOnce().then(() => {
      connectSocket();
      startPolling();
      window.addEventListener('focus', () => void pollOnce());
      window.addEventListener('online', () => void pollOnce());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void pollOnce();
      });
    });
  }
  return () => {
    listeners.delete(fn);
  };
}
