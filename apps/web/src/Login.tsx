import { useEffect, useState } from 'react';
import { api, errorText, getDevice } from './api';
import { enrollPasskey, signInPasskey, supportsPasskeys } from './passkeys';
import { InstallApp } from './ui/InstallApp';

export function Login({ onDone }: { onDone: () => void }) {
  const device = getDevice();
  const [mode, setMode] = useState<'pin' | 'password'>('pin');
  const [code, setCode] = useState(''), [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(null);
  const [supported, setSupported] = useState(false);
  const [offer, setOffer] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => { if (!device) void supportsPasskeys().then(setSupported); }, [Boolean(device)]);
  const passkeyAction = async (action: 'login' | 'enroll' | 'revoke') => {
    setBusy(true); setError(null); setNotice('');
    try {
      if (action === 'login') { await signInPasskey(); onDone(); }
      if (action === 'enroll') { await enrollPasskey(); onDone(); }
      if (action === 'revoke') { await api('POST','/auth/passkeys/revoke-all',{}); setNotice('All saved Stockwise passkeys have been revoked.'); }
    } catch (e) {
      setNotice(e instanceof DOMException && ['NotAllowedError','AbortError'].includes(e.name)
        ? 'Device verification cancelled or unavailable. You can still use your usual sign-in.'
        : errorText(e));
    } finally { setBusy(false); }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      if (mode === 'pin') await api('POST', '/auth/staff-login', { employeeCode: code.trim().toUpperCase(), pin: secret, ...(device ? { deviceId: device.deviceId, deviceSecret: device.deviceSecret } : {}) });
      else await api('POST', '/auth/login', { employeeCode: code.trim().toUpperCase(), password: secret });
      setSecret(''); if (supported && !device) setOffer(true); else onDone();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  if (offer) return <div className="login"><main className="box stack">
    <h1>Enable quick sign-in?</h1>
    <p>On your personal phone, use your fingerprint, face or screen lock instead of your Stockwise password or passcode next time.</p>
    <p className="muted small">Do not enable this on a shared hotel phone. Your device may sync the passkey to your personal password manager.</p>
    {notice && <div className="banner" role="status">{notice}</div>}
    <button className="btn primary lg block" disabled={busy} onClick={() => passkeyAction('enroll')}>Enable on my personal device</button>
    <button className="btn block" disabled={busy} onClick={onDone}>Continue without changes</button>
    <button className="btn block" disabled={busy} onClick={() => { if (window.confirm('Revoke every Stockwise passkey for this account?')) void passkeyAction('revoke'); }}>Revoke all my passkeys</button>
  </main></div>;
  return (
    <div className="login">
      <main className="box">
        <div className="mark"><img src="/icons/icon-192.png" alt="" width="52" height="52" /><div><h1>Stockwise</h1><p>Hotel amenities, counted right.</p></div></div>
        <div className="seg" role="group" aria-label="Sign-in type">
          <button aria-pressed={mode === 'pin'} onClick={() => setMode('pin')} type="button">Staff</button>
          <button aria-pressed={mode === 'password'} onClick={() => setMode('password')} type="button">Manager / Owner</button>
        </div>
        {(
          <form className="stack" onSubmit={submit}>
            <label className="field">{mode === 'pin' ? 'Your code' : 'Employee code'}<input autoComplete="username" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
            <label className="field">{mode === 'pin' ? 'Passcode' : 'Password'}
              <input type="password" inputMode={mode === 'pin' ? 'numeric' : undefined} autoComplete={mode === 'pin' ? 'off' : 'current-password'} value={secret} onChange={(e) => setSecret(e.target.value)} required />
            </label>
            {error ? <div className="banner bad" role="alert">{errorText(error)}</div> : null}
            <button className="btn primary lg block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          </form>
        )}
        {supported && !device && <div className="stack">
          <button className="btn lg block" type="button" disabled={busy} onClick={() => passkeyAction('login')}>Sign in with fingerprint / face / screen lock</button>
          {notice && <div className="banner" role="status">{notice}</div>}
        </div>}
        <InstallApp />
      </main>
    </div>
  );
}
