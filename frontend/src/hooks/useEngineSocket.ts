import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { EngineStatePayload } from '../types/engine';

export type ConnectionStatus = 'CONNECTED' | 'CONNECTING' | 'DISCONNECTED';
export type SocketAuthMode = 'disabled' | 'guest' | 'authenticated';

export function useEngineSocket(mode: SocketAuthMode) {
  const [engineState, setEngineState] = useState<EngineStatePayload | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('DISCONNECTED');
  const [socketError, setSocketError] = useState<string | null>(null);

  useEffect(() => {
    if (mode === 'disabled') {
      setConnectionStatus('DISCONNECTED');
      setSocketError(null);
      return;
    }

    setConnectionStatus('CONNECTING');
    setSocketError(null);
    const socket: Socket = io({
      withCredentials: mode === 'authenticated',
      ...(mode === 'guest' ? { auth: { mode: 'guest' } } : {}),
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
    });

    socket.on('connect', () => {
      setConnectionStatus('CONNECTED');
      setSocketError(null);
    });

    socket.on('disconnect', () => {
      setConnectionStatus('DISCONNECTED');
    });

    socket.on('connect_error', (err) => {
      setConnectionStatus('DISCONNECTED');
      if (mode === 'authenticated') {
        setSocketError(err.message);
      }
    });

    socket.on('engine:state', (payload: EngineStatePayload) => {
      setEngineState(payload);
    });

    return () => {
      socket.disconnect();
    };
  }, [mode]);

  return { engineState, setEngineState, connectionStatus, socketError };
}
