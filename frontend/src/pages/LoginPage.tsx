import React, { useState } from 'react';
import { api } from '../services/api';
import type { AuthSessionState } from '../types/engine';

interface LoginPageProps {
  readonly onAuthenticated: (session: AuthSessionState) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onAuthenticated }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const session = await api.login(username.trim(), password);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-wrapper">
      <div className="login-frame">
        <div className="login-editorial">
          <div>
            <div className="editorial-label">Quantitative Execution Desk</div>
            <h1 className="brand-title" style={{ fontSize: 30, marginTop: 6 }}>
              SENTINELMM
            </h1>
            <div className="brand-sub" style={{ marginTop: 6 }}>
              ADVERSARIAL MARKET-MAKING ENGINE
            </div>
            <div
              style={{
                width: 44,
                height: 1,
                background: 'var(--accent-champagne)',
                margin: '18px 0',
              }}
            />
            <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, lineHeight: 1.65 }}>
              Deterministic microstructure simulator, toxicity-aware quoting engine,
              atomic pre-trade Risk Guardian, and Sentinel Shield security boundary.
            </p>
          </div>

          <div
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 14,
              fontSize: 11,
              color: 'var(--text-secondary)',
            }}
          >
            <div className="editorial-label" style={{ marginBottom: 6 }}>
              Sentinel Shield Controls
            </div>
            <div className="tabular">
              Argon2id · HttpOnly SameSite=Strict · CSRF · RBAC
            </div>
          </div>
        </div>

        <div className="login-card">
          <div className="editorial-label">Operator Authentication</div>
          <h2 className="page-title" style={{ fontSize: 22, marginBottom: 14 }}>
            Establish Session
          </h2>

          {error !== null && (
            <div className="alert-banner" style={{ marginBottom: 14 }}>
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="stack">
            <div className="form-field">
              <label className="editorial-label" htmlFor="login-username">
                Username
              </label>
              <input
                id="login-username"
                className="input"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
            </div>

            <div className="form-field">
              <label className="editorial-label" htmlFor="login-password">
                Password
              </label>
              <input
                id="login-password"
                className="input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', padding: '10px 14px', marginTop: 6 }}
              disabled={loading}
            >
              {loading ? 'Verifying Credentials...' : 'Authenticate Session'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
