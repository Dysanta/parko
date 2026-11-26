import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import { Base64 } from 'js-base64';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentProps } from 'react';
import { AppState, Platform, TextInput } from 'react-native';
import { registerStorageKey } from './registerEnvironment';

const inactivityLimitMs = 60 * 60 * 1000;

function idleRemaining(lastActivity: number, now: number) {
  return Math.max(0, inactivityLimitMs - Math.max(0, now - lastActivity));
}

function getSessionId(session: Session | null | undefined) {
  if (!session) return null;
  try {
    const claims = JSON.parse(Base64.decode(session.access_token.split('.')[1]));
    return typeof claims.session_id === 'string' ? claims.session_id : session.user.id;
  } catch {
    return session.user.id;
  }
}

type Checkpoint = { sessionId: string; at: number };

function readCheckpoint(value: string | null): Checkpoint | undefined {
  if (!value) return undefined;
  try {
    const record = JSON.parse(value);
    if (typeof record?.sessionId === 'string' && Number.isFinite(record.at)) return record;
  } catch {
    return undefined;
  }
}

export const SessionActivity = createContext<() => void>(() => {});

export function ActivityTextInput({ onChangeText, onSubmitEditing, ...props }: ComponentProps<typeof TextInput>) {
  const activity = useContext(SessionActivity);
  return <TextInput {...props} onChangeText={(text) => {
    activity();
    onChangeText?.(text);
  }} onSubmitEditing={onSubmitEditing ? (event) => {
    activity();
    onSubmitEditing(event);
  } : undefined} />;
}

export function useIdleSession(session: Session | null | undefined, parkingId: string, onIdle: () => void) {
  const sessionId = getSessionId(session);
  const [readyId, setReadyId] = useState<string>();
  const activity = useRef<() => void>(() => {});
  const recordActivity = useCallback(() => activity.current(), []);

  useEffect(() => {
    if (!sessionId) return;
    const key = registerStorageKey(`@stationnement/activity/${parkingId}`);
    const web = Platform.OS === 'web';
    let lastActivity = Date.now();
    let lastWritten = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let initialized = false;
    let nativeWrite = Promise.resolve();

    function readWebCheckpoint() {
      try {
        return readCheckpoint(window.localStorage.getItem(key));
      } catch {
        return undefined;
      }
    }

    function writeCheckpoint(force = false) {
      if (!force && !web && Math.abs(lastActivity - lastWritten) < 1_000) return;
      lastWritten = lastActivity;
      const value = JSON.stringify({ sessionId, at: lastActivity });
      if (web) {
        try { window.localStorage.setItem(key, value); } catch { /* Keep the in-memory timeout. */ }
      } else {
        nativeWrite = nativeWrite.then(() => AsyncStorage.setItem(key, value)).catch(() => {});
      }
    }

    function check() {
      if (!initialized || stopped) return false;
      const latest = web ? readWebCheckpoint() : undefined;
      if (latest && latest.sessionId === sessionId) lastActivity = Math.max(lastActivity, latest.at);
      const now = Date.now();
      if (lastActivity > now) {
        lastActivity = now;
        writeCheckpoint(true);
      }
      clearTimeout(timeout);
      const remaining = idleRemaining(lastActivity, now);
      if (!remaining) {
        stopped = true;
        setReadyId(undefined);
        onIdle();
        return false;
      }
      timeout = setTimeout(check, remaining);
      return true;
    }

    function record() {
      // In a suspended tab or activity, the first interaction must not extend an expired session.
      if (!check()) return;
      lastActivity = Date.now();
      writeCheckpoint();
      check();
    }

    async function start() {
      const saved = web ? readWebCheckpoint() : readCheckpoint(await AsyncStorage.getItem(key).catch(() => null));
      if (stopped) return;
      initialized = true;
      const now = Date.now();
      lastActivity = saved && saved.sessionId === sessionId ? Math.min(saved.at, now) : now;
      if (!check()) return;
      writeCheckpoint(true);
      activity.current = record;
      setReadyId(sessionId ?? undefined);
    }

    const appState = web ? null : AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
      else if (initialized && !stopped) writeCheckpoint(true);
    });
    const events = ['pointerdown', 'keydown', 'input', 'wheel'] as const;
    function sync(event: StorageEvent) {
      if (event.key === key) check();
    }
    function trackPointer() {
      if (Date.now() - lastActivity >= 1_000) record();
    }
    if (web) {
      for (const event of events) window.addEventListener(event, record, { capture: true, passive: true });
      window.addEventListener('focus', check);
      window.addEventListener('storage', sync);
      window.addEventListener('pointermove', trackPointer, { passive: true });
      document.addEventListener('visibilitychange', check);
    }
    void start();
    return () => {
      stopped = true;
      clearTimeout(timeout);
      appState?.remove();
      activity.current = () => {};
      if (web) {
        for (const event of events) window.removeEventListener(event, record, true);
        window.removeEventListener('focus', check);
        window.removeEventListener('storage', sync);
        window.removeEventListener('pointermove', trackPointer);
        document.removeEventListener('visibilitychange', check);
      }
    };
  }, [onIdle, parkingId, sessionId]);

  return { ready: !!sessionId && readyId === sessionId, recordActivity };
}
