import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Camera,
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
import { photoFileToDataUrl } from '../utils/photo.js';
import Avatar from './Avatar.jsx';

const DEMO_LICENCE = 'KA01-2021-0098412';

function FieldHint({ ok, children }) {
  return (
    <div className={`field-hint ${ok ? 'ok' : 'bad'}`}>
      {ok ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
      {children}
    </div>
  );
}

/** Round photo with a camera button; on phones it offers the front camera. */
function PhotoPicker({ name, photo, onChange, onError, busy, children = null, actions = null }) {
  async function handleFile(e) {
    const file = e.target.files?.[0];
    e.target.value = ''; // picking the same file again still fires
    if (!file) return;
    try {
      onChange(await photoFileToDataUrl(file));
    } catch (err) {
      onError(err.message);
    }
  }
  return (
    <div className="photo-picker">
      <Avatar name={name} photo={photo} size={children ? 64 : 76} />
      <div className="photo-picker-body">
        {children}
        <div className="photo-picker-actions">
          <label className={`btn btn-sm ${busy ? 'disabled' : ''}`}>
            <Camera size={14} />
            {photo ? 'Change photo' : children ? 'Add photo' : 'Add profile photo'}
            <input type="file" accept="image/*" capture="user" hidden disabled={busy} onChange={handleFile} />
          </label>
          {photo && (
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => onChange('')}>
              Remove
            </button>
          )}
          {actions}
        </div>
      </div>
    </div>
  );
}

export default function AuthOnboarding({ user, onLogin, onRegister, onVerify, onUpdatePhoto, onEnterDemo }) {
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
    photo: '',
  });
  const [photoSaving, setPhotoSaving] = useState(false);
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
  // Checked as the driver types, so a typo shows before they press the button
  const passwordShort = form.password.length > 0 && form.password.length < 6;
  const passwordsMatch = form.password === form.confirmPassword;
  const registerBlocked = mode === 'register' && (passwordShort || !passwordsMatch);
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

  async function savePhoto(photo) {
    setPhotoSaving(true);
    setVerifyMsg(null);
    const res = await onUpdatePhoto(photo);
    setPhotoSaving(false);
    if (res?.ok === false) setVerifyMsg({ level: 'red', text: res.message || 'Could not save the photo.' });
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
          <img src="/logo.png" alt="Exroute Vegatha" />
        </div>
        <span className="pill sim" style={{ marginBottom: 10 }}>
          <Lock size={12} /> For licensed drivers
        </span>
        <h1 style={{ margin: '8px 0 8px', fontSize: 40 }}>
          Welcome to Exroute Vegatha
        </h1>
        <p className="muted" style={{ margin: 0 }}>
          {step === 1
            ? 'Sign in, or create an account with your driving licence.'
            : 'One quick check that it is really you, and you are ready to drive.'}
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
          <span className={`pill ${canProceed ? 'green' : ''}`}>3. Start driving</span>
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
              Try a demo account
            </button>
          </div>

          {authError && (
            <div className="banner red">
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleStep1Submit} className="list-stack" style={{ gap: 14 }}>
            {mode === 'register' && (
              <PhotoPicker
                name={form.name}
                photo={form.photo}
                onChange={(photo) => setForm((f) => ({ ...f, photo }))}
                onError={setAuthError}
              />
            )}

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
                <FieldHint ok={licenceCheck.valid}>
                  {licenceCheck.valid ? 'Licence format looks valid.' : licenceCheck.reason}
                </FieldHint>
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
                {mode === 'register' && passwordShort && (
                  <FieldHint ok={false}>At least 6 characters ({form.password.length}/6).</FieldHint>
                )}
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
                  {form.confirmPassword && (
                    <FieldHint ok={passwordsMatch}>
                      {passwordsMatch ? 'Passwords match.' : 'Passwords do not match.'}
                    </FieldHint>
                  )}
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
                    <label className="field-label">Emergency Contact Name</label>
                    <input className="input" required autoComplete="off" {...field('emergencyContactName')} />
                  </div>
                  <div>
                    <label className="field-label">Emergency Contact Mobile</label>
                    <input
                      className="input"
                      required
                      type="tel"
                      autoComplete="off"
                      placeholder="91234 56789"
                      {...field('emergencyContactPhone')}
                    />
                  </div>
                </div>
                <div className="muted" style={{ marginTop: -4 }}>
                  We alert this person when you press SOS.
                </div>
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', padding: '12px 16px' }}
              disabled={!licenceCheck.valid || registerBlocked || submitting}
            >
              {mode === 'login' ? 'Log In & Verify' : 'Create Account & Verify'}
              <ArrowRight size={16} />
            </button>
          </form>
        </div>
      ) : (
        <div className="card fade-in">
          <PhotoPicker
            name={user.name}
            photo={user.photo}
            busy={photoSaving}
            onChange={savePhoto}
            onError={(text) => setVerifyMsg({ level: 'red', text })}
            actions={
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setStep(1)}>
                <ArrowLeft size={14} /> Edit licence
              </button>
            }
          >
            <div className="id-name">{user.name}</div>
            <div className="id-licence">
              Licence <span>{user.licenceNo}</span>
            </div>
          </PhotoPicker>

          <div className="verify-head">
            <div className="verify-title">
              <ShieldCheck size={18} color="#e3262b" />
              Verify driver identity
            </div>
            <div className="muted">Choose any one check below to continue.</div>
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
                  <div className="muted">Code sent to your phone (demo: 1234)</div>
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
                  <div className="muted">Pair with your vehicle's box</div>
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
                  Start driving →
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
