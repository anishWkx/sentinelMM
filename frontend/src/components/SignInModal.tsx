import React, { useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import type { AuthSessionState } from '../types/engine';

interface SignInModalProps {
  readonly open: boolean;
  readonly reason: string;
  readonly onClose: () => void;
  readonly onAuthenticated: (session: AuthSessionState) => void;
}

export const SignInModal: React.FC<SignInModalProps> = ({
  open,
  reason,
  onClose,
  onAuthenticated,
}) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const usernameRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setError(null);
      setLoading(false);
      return;
    }
    usernameRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const session = await api.login(username.trim(), password);
      setUsername('');
      setPassword('');
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="signin-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="modal-dialog">
        <div className="modal-header">
          <div>
            <div className="editorial-label">Authentication Required</div>
            <h2 id="signin-modal-title" className="page-title" style={{ fontSize: 23, marginTop: 4 }}>
              Sign In to SentinelMM
            </h2>
          </div>
          <button
            type="button"
            className="btn modal-close"
            onClick={onClose}
            aria-label="Close sign-in dialog"
          >
            Close
          </button>
        </div>

        <p className="modal-reason">{reason}</p>

        {error !== null && (
          <div className="alert-banner" style={{ marginBottom: 14 }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="stack">
          <div className="form-field">
            <label className="editorial-label" htmlFor="modal-login-username">
              Username
            </label>
            <input
              ref={usernameRef}
              id="modal-login-username"
              className="input"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>

          <div className="form-field">
            <label className="editorial-label" htmlFor="modal-login-password">
              Password
            </label>
            <input
              id="modal-login-password"
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose} disabled={loading}>
              Continue Read-Only
            </button>
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? 'Verifying Credentials...' : 'Sign In'}
            </button>
          </div>
        </form>

        <div className="modal-footer tabular">
          Argon2id · HttpOnly SameSite=Strict · CSRF · RBAC
        </div>
      </div>
    </div>
  );
};
