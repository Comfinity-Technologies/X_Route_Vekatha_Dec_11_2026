import React, { useEffect, useRef, useState } from 'react';
import { Camera, Eye, Flag, MessageCircle, Navigation, Search, Send, Trash2, X } from 'lucide-react';
import Avatar from './Avatar.jsx';
import { formatAway } from './EmergencyAlertBanner.jsx';
import { photoFileToChatImage } from '../utils/photo.js';

const KINDS = [
  { id: 'update', label: 'Road update', placeholder: 'What’s happening on the road? e.g. Market road flooded' },
  { id: 'lookingfor', label: 'Looking for', placeholder: 'What are you looking for? e.g. Lost black backpack' },
];

function ago(sec) {
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  return `${Math.floor(sec / 3600)} hr ago`;
}

// "Aarav Rao (KA-01-VG-1001)" → "Aarav Rao"
function nameOnly(from) {
  return String(from || 'Driver').replace(/\s*\(.*\)\s*$/, '');
}

function ChatMessage({ m, moving, busy, onSeen, onDirections, onReport, onDelete, onOpenImage }) {
  const kindPill =
    m.kind === 'lookingfor' ? (
      <span className="pill amber chat-kind">
        <Search size={11} /> Looking for
      </span>
    ) : m.kind === 'seen' ? (
      <span className="pill green chat-kind">
        <Eye size={11} /> Seen it
      </span>
    ) : null;

  return (
    <div className={`chat-msg${m.mine ? ' mine' : ''}${m.replyTo?.mine ? ' for-me' : ''}`}>
      {!m.mine && <Avatar name={nameOnly(m.from)} size={32} />}
      <div className="chat-bubble">
        <div className="chat-head">
          <strong>{m.mine ? 'You' : nameOnly(m.from)}</strong>
          {kindPill}
        </div>
        {m.replyTo && (
          <div className="chat-reply">
            {m.replyTo.mine ? 'Saw what you’re looking for: ' : `Re ${nameOnly(m.replyTo.from)}: `}“{m.replyTo.text}”
          </div>
        )}
        {m.text && <div className="chat-text">{m.text}</div>}
        {m.hasImage && (
          <button type="button" className="chat-photo" onClick={() => onOpenImage(m.id)} aria-label="Open photo">
            <img src={`/api/chat/${encodeURIComponent(m.id)}/image`} alt={m.text || 'Shared photo'} loading="lazy" />
          </button>
        )}
        <div className="chat-meta">
          {!m.mine && m.distanceKm != null && <>{formatAway(m.distanceKm)} • </>}
          {ago(m.ageSec)}
          {m.kind === 'lookingfor' && m.seenCount > 0 && <> • seen by {m.seenCount}</>}
        </div>
        <div className="chat-actions">
          {m.kind === 'lookingfor' && !m.mine && (
            <button type="button" className="chat-act strong" disabled={busy || m.seenByMe} onClick={() => onSeen(m)}>
              <Eye size={13} />
              {m.seenByMe ? 'You said you saw it' : 'I’ve seen this'}
            </button>
          )}
          {!m.mine && (
            <button type="button" className="chat-act" disabled={busy} onClick={() => onDirections(m)}>
              <Navigation size={13} />
              Directions
            </button>
          )}
          {!m.mine && !moving && (
            <button type="button" className="chat-act" disabled={m.reportedByMe} onClick={() => onReport(m)}>
              <Flag size={13} />
              {m.reportedByMe ? 'Reported' : 'Report'}
            </button>
          )}
          {m.mine && (
            <button type="button" className="chat-act" onClick={() => onDelete(m)}>
              <Trash2 size={13} />
              Delete
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Nearby chat: drivers within 30 km share what they see on the road, with photos, and ask
 * "has anyone seen this?". While the vehicle moves you can read, listen and tap
 * "I've seen this", but typing and photos wait until you stop.
 */
export default function ChatPanel({
  chat,
  moving,
  passenger = false, // typing while moving, as a passenger
  onPassenger,
  onSend,
  onReport,
  onDelete,
  onDirections,
  onClose,
  onContinue,
}) {
  const messages = chat?.messages || [];
  const [kind, setKind] = useState('update');
  const [text, setText] = useState('');
  const [image, setImage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const [bigImage, setBigImage] = useState(null);
  const listRef = useRef(null);
  const fileRef = useRef(null);
  const lastCountRef = useRef(0);

  // Keep the newest message in view as they arrive
  useEffect(() => {
    if (messages.length !== lastCountRef.current && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
    lastCountRef.current = messages.length;
  }, [messages.length]);

  async function run(fn, okText) {
    setBusy(true);
    setNote(null);
    try {
      const res = await fn();
      if (res?.ok === false) setNote({ level: 'red', text: res.message || 'Not sent.' });
      else if (okText) setNote({ level: 'green', text: okText });
      return res;
    } catch {
      setNote({ level: 'red', text: 'Chat needs the internet connection.' });
      return { ok: false };
    } finally {
      setBusy(false);
    }
  }

  async function pickPhoto(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setImage(await photoFileToChatImage(file));
    } catch (err) {
      setNote({ level: 'red', text: err.message });
    }
  }

  async function send(e) {
    e.preventDefault();
    if (moving || (!text.trim() && !image)) return;
    const res = await run(() => onSend({ kind, text: text.trim(), image }));
    if (res?.ok !== false) {
      setText('');
      setImage(null);
      setKind('update');
    }
  }

  const placeholder = KINDS.find((k) => k.id === kind).placeholder;

  return (
    <div className={`chat-panel${onClose ? ' sheet' : ''}`}>
      <div className="chat-top">
        <div>
          <div className="chat-title">
            <MessageCircle size={19} />
            Nearby chat
          </div>
          <div className="muted">Drivers within {chat?.radiusKm || 30} km • messages fade after a few hours</div>
        </div>
        {onContinue ? (
          // Over navigation: back to the drive, which never stopped
          <button type="button" className="btn-continue" onClick={onContinue}>
            <Navigation size={16} />
            Continue
          </button>
        ) : (
          onClose && (
            <button type="button" className="round-btn" onClick={onClose} aria-label="Close chat">
              <X size={18} />
            </button>
          )
        )}
      </div>

      <div className="chat-list" ref={listRef}>
        {chat?.offline && <div className="banner amber">Chat needs the internet connection.</div>}
        {!chat?.offline && messages.length === 0 && (
          <div className="chat-empty">
            <MessageCircle size={30} />
            <div>No messages within 30 km yet.</div>
            <div className="muted">Share what you see on the road, or ask if anyone has seen something.</div>
          </div>
        )}
        {messages.map((m) => (
          <ChatMessage
            key={m.id}
            m={m}
            moving={moving}
            busy={busy}
            onSeen={(msg) => run(() => onSend({ kind: 'seen', replyTo: msg.id }), `Thanks — ${nameOnly(msg.from)} was told where you saw it.`)}
            onDirections={(msg) => run(() => onDirections(msg))}
            onReport={(msg) => {
              if (window.confirm('Report this message as abusive, spam or wrong?')) run(() => onReport(msg.id), 'Reported. Thank you.');
            }}
            onDelete={(msg) => {
              if (window.confirm('Delete your message?')) run(() => onDelete(msg.id));
            }}
            onOpenImage={setBigImage}
          />
        ))}
      </div>

      {note && <div className={`chat-note ${note.level}`}>{note.text}</div>}

      {passenger && (
        <div className="chat-passenger">
          <span>Passenger mode: the driver must not type.</span>
          <button type="button" className="btn-link" onClick={() => onPassenger?.(false)}>
            I’m driving
          </button>
        </div>
      )}

      {moving ? (
        <div className="chat-moving">
          <div>Pull over to type or send a photo. New messages are read out while you drive.</div>
          {onPassenger && (
            <button type="button" className="btn-passenger" onClick={() => onPassenger(true)}>
              I’m a passenger
            </button>
          )}
        </div>
      ) : (
        <form className="chat-compose" onSubmit={send}>
          <div className="segmented chat-kinds">
            {KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                className={`seg-btn ${kind === k.id ? 'active' : ''}`}
                onClick={() => setKind(k.id)}
              >
                {k.label}
              </button>
            ))}
          </div>
          {image && (
            <div className="chat-preview">
              <img src={image} alt="Photo to send" />
              <button type="button" className="round-btn" onClick={() => setImage(null)} aria-label="Remove photo">
                <X size={14} />
              </button>
            </div>
          )}
          <div className="chat-input-row">
            <button type="button" className="round-btn" onClick={() => fileRef.current?.click()} aria-label="Add a photo">
              <Camera size={18} />
            </button>
            <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={pickPhoto} />
            <input
              className="input"
              value={text}
              maxLength={280}
              placeholder={placeholder}
              onChange={(e) => setText(e.target.value)}
              aria-label="Message"
            />
            <button
              type="submit"
              className="round-btn send"
              disabled={busy || (!text.trim() && !image)}
              aria-label="Send"
            >
              <Send size={18} />
            </button>
          </div>
        </form>
      )}

      {bigImage && (
        <div className="chat-lightbox" onClick={() => setBigImage(null)} role="dialog" aria-label="Photo">
          <img src={`/api/chat/${encodeURIComponent(bigImage)}/image`} alt="Shared photo" />
        </div>
      )}
    </div>
  );
}
