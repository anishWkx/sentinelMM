import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { EngineStatePayload } from '../types/engine';

export type ConnectionStatus = 'CONNECTED' | 'CONNECTING' | 'DISCONNECTED';

export function useEngineSocket(enabled: boolean) {
  const [engineState, setEngineState] = useState<EngineStatePayload | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('DISCONNECTED');
  const [socketError, setSocketError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      setEngineState(null);
      setConnectionStatus('DISCONNECTED');
      return;
    }

    setConnectionStatus('CONNECTING');
    const socket: Socket = io({
      withCredentials: true,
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
      setSocketError(err.message);
    });

    socket.on('engine:state', (payload: EngineStatePayload) => {
      setEngineState(payload);
    });

    return () => {
      socket.disconnect();
    };
  }, [enabled]);

  return { engineState, setEngineState, connectionStatus, socketError };
}
