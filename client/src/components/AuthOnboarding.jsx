import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  Fingerprint,
  Lock,
  QrCode,
  ScanFace,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { VEHICLE_TYPES } from '@shared/lockedData.js';
import { validateLicenceNo } from '@shared/simulation.js';
import { DEMO_PASSWORD } from '@shared/auth.js';

const DEMO_LICENCE = 'KA01-2021-0098412';

export default function AuthOnboarding({ user, onLogin, onRegister, onVerify, onEnterDemo }) {
  const [mode, setMode] = useState('login'); // 'login' | 'register'
  const [step, setStep] = useState(user?.authenticated ? 2 : 1);
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    vehicleType: 'car',
    vehiclePlate: '',
    licenceNo: '',
    password: '',
    confirmPassword: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [otpCode, setOtpCode] = useState('1234');
  const [authError, setAuthError] = useState('');
  const [verifyMsg, setVerifyMsg] = useState(null);
  const [scanning, setScanning] = useState('');

  useEffect(() => {
    if (!user?.authenticated && step === 2) {
      setStep(1);
    }
  }, [user?.authenticated, step]);

  const licenceCheck = validateLicenceNo(form.licenceNo);
  const field = (key) => ({
    value: form[key],
    onChange: (e) => setForm({ ...form, [key]: e.target.value }),
  });
  const isAuthenticated = Boolean(user?.authenticated);
  const isVerified = Boolean(user?.verified);
  const canProceed = isAuthenticated && isVerified;
  const methods = user?.verificationMethods || {};

  async function handleStep1Submit(e) {
    e.preventDefault();
    setAuthError('');
    setSubmitting(true);
    const res =
      mode === 'register'
        ? await onRegister(form)
        : await onLogin({ licenceNo: form.licenceNo, password: form.password });
    setSubmitting(false);
    if (!res?.ok) {
      setAuthError(res?.message || 'Please check your Driving Licence details.');
      return;
    }
    setForm((f) => ({ ...f, password: '', confirmPassword: '' }));
    setStep(2);
  }

  function switchMode(next) {
    setMode(next);
    setAuthError('');
    setForm((f) => ({ ...f, password: '', confirmPassword: '' }));
  }

  function useDemoAccount() {
    setMode('login');
    setAuthError('');
    setForm((f) => ({ ...f, licenceNo: DEMO_LICENCE, password: DEMO_PASSWORD }));
  }

  async function runMockVerify(method) {
    setScanning(method);
    setVerifyMsg(null);
    setTimeout(async () => {
      const res = await onVerify(method, method === 'otp' ? otpCode : undefined);
      setScanning('');
      if (res?.ok) {
        setVerifyMsg({
          level: 'green',
          text: `${method.toUpperCase()} verified! You are ready to enter the cockpit.`,
        });
      } else {
        setVerifyMsg({
          level: 'red',
          text: res?.message || 'Verification failed.',
        });
      }
    }, 300);
  }

  return (
    <div className="auth-shell fade-in">
      <div style={{ textAlign: 'center', marginBottom: 20 }}>
        <div className="auth-logo">
          <img src="/logo-dark.png" alt="Exroute Vegatha" />
        </div>
        <span className="pill sim" style={{ marginBottom: 10 }}>
          <Lock size={12} /> Licensed Driver Portal
        </span>
        <h1 style={{ margin: '8px 0 8px', fontSize: 40 }}>
          Welcome to Exroute Vegatha iBox
        </h1>
        <p className="muted" style={{ margin: 0 }}>
          {step === 1
            ? 'Sign in or create an account with your Driving Licence to begin.'
            : 'Complete quick driver verification to unlock navigation, signals & safety controls.'}
        </p>

        {/* Smooth 2-Step Indicator */}
        <div className="row-wrap" style={{ justifyContent: 'center', marginTop: 14 }}>
          <span className={`pill ${step === 1 ? 'sim' : 'green'}`}>
            1. Licence {isAuthenticated ? '✓' : ''}
          </span>
          <span className="muted">→</span>
          <span className={`pill ${step === 2 ? (isVerified ? 'green' : 'sim') : ''}`}>
            2. Verify {isVerified ? '✓' : ''}
          </span>
          <span className="muted">→</span>
          <span className={`pill ${canProceed ? 'green' : ''}`}>3. Enter Cockpit</span>
        </div>
      </div>

      {step === 1 ? (
        <div className="card fade-in">
          <div className="card-header">
            <div className="segmented">
              <button
                type="button"
                className={`seg-btn ${mode === 'login' ? 'active' : ''}`}
                onClick={() => switchMode('login')}
              >
                Login
              </button>
              <button
                type="button"
                className={`seg-btn ${mode === 'register' ? 'active' : ''}`}
                onClick={() => switchMode('register')}
              >
                Sign Up
              </button>
            </div>
            <button type="button" className="btn btn-sm" onClick={useDemoAccount}>
              Use Demo Account
            </button>
          </div>

          {authError && (
            <div className="banner red">
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleStep1Submit} className="list-stack" style={{ gap: 14 }}>
            {mode === 'register' && (
              <div className="grid-equal fade-in" style={{ gap: 12 }}>
                <div>
                  <label className="field-label">Full Name (as on licence)</label>
                  <input className="input" required autoComplete="name" {...field('name')} />
                </div>
                <div>
                  <label className="field-label">Mobile Number</label>
                  <input
                    className="input"
                    required
                    type="tel"
                    autoComplete="tel"
                    placeholder="98765 43210"
                    {...field('phone')}
                  />
                </div>
              </div>
            )}

            <div>
              <label className="field-label">Driving Licence Number</label>
              <input
                className="input"
                required
                autoComplete="username"
                placeholder="e.g. TN38-2022-0041205"
                {...field('licenceNo')}
              />
              {form.licenceNo && (
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 12,
                    color: licenceCheck.valid ? '#86efac' : '#fca5a5',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  {licenceCheck.valid ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                  {licenceCheck.valid ? 'Licence format looks valid.' : licenceCheck.reason}
                </div>
              )}
            </div>

            <div className={mode === 'register' ? 'grid-equal' : ''} style={{ gap: 12 }}>
              <div>
                <label className="field-label">Password</label>
                <input
                  className="input"
                  required
                  type="password"
                  minLength={6}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  {...field('password')}
                />
              </div>
              {mode === 'register' && (
                <div>
                  <label className="field-label">Confirm Password</label>
                  <input
                    className="input"
                    required
                    type="password"
                    minLength={6}
                    autoComplete="new-password"
                    {...field('confirmPassword')}
                  />
                </div>
              )}
            </div>

            {mode === 'register' && (
              <div className="list-stack fade-in" style={{ gap: 12 }}>
                <div className="grid-equal" style={{ gap: 12 }}>
                  <div>
                    <label className="field-label">Vehicle Type</label>
                    <select className="select" {...field('vehicleType')}>
                      {Object.values(VEHICLE_TYPES).map((vt) => (
                        <option key={vt.id} value={vt.id}>
                          {vt.label} ({vt.speedLimitKmh} km/h limit)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="field-label">Vehicle Number Plate</label>
                    <input
                      className="input"
                      required
                      placeholder="KL-09-AB-1234"
                      {...field('vehiclePlate')}
                    />
                  </div>
                </div>
                <div>
                  <label className="field-label">Email (optional)</label>
                  <input className="input" type="email" autoComplete="email" {...field('email')} />
                </div>
                <div className="grid-equal" style={{ gap: 12 }}>
                  <div>
                    <label className="field-label">Emergency Contact Name (optional)</label>
                    <input className="input" {...field('emergencyContactName')} />
                  </div>
                  <div>
                    <label className="field-label">Emergency Contact Mobile (optional)</label>
                    <input className="input" type="tel" {...field('emergencyContactPhone')} />
                  </div>
                </div>
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', padding: '12px 16px' }}
              disabled={!licenceCheck.valid || submitting}
            >
              {mode === 'login' ? 'Log In & Verify' : 'Create Account & Verify'}
              <ArrowRight size={16} />
            </button>
          </form>
        </div>
      ) : (
        <div className="card fade-in">
          <div className="card-header">
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>
                <ShieldCheck
                  size={17}
                  color="#e3262b"
                  style={{ verticalAlign: 'middle', marginRight: 6 }}
                />
                Verify Driver Identity
              </div>
              <div className="muted" style={{ marginTop: 2 }}>
                Signed in as <strong>{user.name}</strong> • Licence{' '}
                <strong>{user.licenceNo}</strong>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setStep(1)}>
              <ArrowLeft size={14} /> Edit Licence
            </button>
          </div>

          {verifyMsg && (
            <div className={`banner ${verifyMsg.level}`}>
              <span>{verifyMsg.text}</span>
            </div>
          )}

          <div className="grid-equal" style={{ gap: 12 }}>
            {/* OTP */}
            <div className={`verify-tile ${methods.otp ? 'done' : ''}`}>
              <div className="row-wrap">
                <Smartphone size={18} color="#e3262b" />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>Quick OTP</div>
                  <div className="muted">Demo code: 1234</div>
                </div>
              </div>
              <div className="row-wrap" style={{ width: '100%' }}>
                <input
                  className="input"
                  style={{ width: 82 }}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  aria-label="OTP code"
                />
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  style={{ flex: 1 }}
                  onClick={() => runMockVerify('otp')}
                  disabled={scanning === 'otp'}
                >
                  {scanning === 'otp' ? 'Checking...' : methods.otp ? 'Verified ✓' : 'Verify OTP'}
                </button>
              </div>
            </div>

            {/* Fingerprint */}
            <div className={`verify-tile ${methods.fingerprint ? 'done' : ''}`}>
              <div className="row-wrap">
                <Fingerprint size={18} color="#34d399" />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>Fingerprint</div>
                  <div className="muted">Mock console touch</div>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: '100%' }}
                onClick={() => runMockVerify('fingerprint')}
                disabled={scanning === 'fingerprint'}
              >
                {scanning === 'fingerprint'
                  ? 'Scanning...'
                  : methods.fingerprint
                    ? 'Fingerprint OK ✓'
                    : 'Scan Fingerprint'}
              </button>
            </div>

            {/* Face */}
            <div className={`verify-tile ${methods.face ? 'done' : ''}`}>
              <div className="row-wrap">
                <ScanFace size={18} color="#a78bfa" />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>Face ID</div>
                  <div className="muted">Mock cabin check</div>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: '100%' }}
                onClick={() => runMockVerify('face')}
                disabled={scanning === 'face'}
              >
                {scanning === 'face' ? 'Matching...' : methods.face ? 'Face Matched ✓' : 'Scan Face'}
              </button>
            </div>

            {/* QR */}
            <div className={`verify-tile ${methods.qr ? 'done' : ''}`}>
              <div className="row-wrap">
                <QrCode size={18} color="#fbbf24" />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>QR Box Pair</div>
                  <div className="muted">Link phone to iBox</div>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: '100%' }}
                onClick={() => runMockVerify('qr')}
                disabled={scanning === 'qr'}
              >
                {scanning === 'qr' ? 'Pairing...' : methods.qr ? 'QR Paired ✓' : 'Pair via QR'}
              </button>
            </div>
          </div>

          <div style={{ marginTop: 16 }}>
            <button
              type="button"
              className={`btn ${canProceed ? 'btn-success' : ''}`}
              style={{ width: '100%', padding: '13px 18px', fontSize: 14 }}
              disabled={!canProceed}
              onClick={onEnterDemo}
            >
              {canProceed ? (
                <>
                  <BadgeCheck size={17} />
                  Enter iBox Map &amp; Dashboard →
                </>
              ) : (
                <>
                  <Lock size={15} />
                  Choose any verification method above to continue
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
