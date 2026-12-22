import fs from 'node:fs';
import path from 'node:path';

function readFrontend(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), 'frontend', 'src', relPath), 'utf8');
}

describe('Public Read-Only Demo Mode Frontend Invariants', () => {
  test('App boots directly into public guest workstation without redirecting to LoginPage and transitions cleanly on login/logout', () => {
    const appSrc = readFrontend('App.tsx');

    // Never gates workstation behind LoginPage redirect
    expect(appSrc).not.toContain('<LoginPage');
    expect(appSrc).toContain('api\n      .me()');
    expect(appSrc).toContain("session !== null\n      ? 'authenticated'\n      : 'guest'");
    expect(appSrc).toContain('<SignInModal');
    expect(appSrc).toContain('GUEST_POLL_INTERVAL_MS');

    // Login transitions into authenticated mode and refreshes full overview
    expect(appSrc).toContain('const handleAuthenticated = (nextSession: AuthSessionState) => {');
    expect(appSrc).toContain('setSession(nextSession);');
    expect(appSrc).toContain('setSignInReason(null);');

    // Logout clears session, drops privileged state, and returns to guest workstation
    expect(appSrc).toContain('const handleLogout = async () => {');
    expect(appSrc).toContain('setSession(null);');
    expect(appSrc).toContain('setEngineState(null);');
    expect(appSrc).toContain('void refreshOverview();');
  });

  test('AppShell displays PUBLIC DEMO · READ ONLY indicator and Sign In prompt without exposing fake user/role or credentials', () => {
    const shellSrc = readFrontend('layouts/AppShell.tsx');
    expect(shellSrc).toContain('PUBLIC DEMO · READ ONLY');
    expect(shellSrc).toContain('Public Guest / Read-Only');
    expect(shellSrc).toContain('Sign In');
    expect(shellSrc).toContain('onRequireSignIn');
    // Must not render hardcoded demo credentials
    expect(shellSrc.toLowerCase()).not.toContain('demo123');
    expect(shellSrc.toLowerCase()).not.toContain('password');
  });

  test('SignInModal exposes accessible dialog without displaying hardcoded demo credentials', () => {
    const modalSrc = readFrontend('components/SignInModal.tsx');
    expect(modalSrc).toContain('role="dialog"');
    expect(modalSrc).toContain('aria-modal="true"');
    expect(modalSrc).toContain('api.login(username.trim(), password)');
    expect(modalSrc).toContain("e.key === 'Escape'");
    expect(modalSrc).not.toContain('admin /');
    expect(modalSrc).not.toContain('operator /');
    expect(modalSrc).not.toContain('viewer /');
    expect(modalSrc).not.toContain('AdminPassword');
    expect(modalSrc).not.toContain('ViewerPassword');
  });

  test('Protected interactive pages guard actions with sign-in prompt and avoid fetching protected endpoints as guest', () => {
    const replaySrc = readFrontend('pages/EventReplayPage.tsx');
    expect(replaySrc).toContain('if (!isAuthenticated)');
    expect(replaySrc).toContain('onRequireSignIn');

    const securitySrc = readFrontend('pages/SecurityIntegrityPage.tsx');
    expect(securitySrc).toContain('if (!canReadSecurity)');
    expect(securitySrc).toContain('onRequireSignIn');

    for (const page of [
      'pages/InventoryRiskPage.tsx',
      'pages/AdversarialLabPage.tsx',
      'pages/BacktestingPage.tsx',
      'pages/SystemConfigPage.tsx',
    ]) {
      const src = readFrontend(page);
      expect(src).toContain('isGuest');
      expect(src).toContain('onRequireSignIn');
    }
  });

  test('useEngineSocket isolates guest handshake mode from authenticated credentials', () => {
    const socketSrc = readFrontend('hooks/useEngineSocket.ts');
    expect(socketSrc).toContain("withCredentials: mode === 'authenticated'");
    expect(socketSrc).toContain("mode === 'guest' ? { auth: { mode: 'guest' } } : {}");
  });
});
