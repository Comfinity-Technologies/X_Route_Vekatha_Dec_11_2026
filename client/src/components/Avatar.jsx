import React from 'react';
import { User } from 'lucide-react';

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** The driver's profile photo, or their initials on a red disc when there is none. */
export default function Avatar({ name, photo, size = 36, className = '' }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4) };
  return photo ? (
    <img className={`avatar ${className}`} style={style} src={photo} alt={name || 'Driver'} />
  ) : (
    <span className={`avatar avatar-initials ${className}`} style={style} aria-label={name || 'Driver'}>
      {initials(name) || <User size={Math.round(size * 0.55)} />}
    </span>
  );
}
