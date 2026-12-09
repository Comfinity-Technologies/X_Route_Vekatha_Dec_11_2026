import React from 'react';

/** Google-style compass: red half points north, turning as the map turns. */
export default function CompassNeedle({ bearing = 0, size = 26 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={{ transform: `rotate(${-bearing}deg)`, transition: 'transform 0.2s linear' }}
      aria-hidden="true"
    >
      <path d="M12 2.5 16 12H8z" fill="#ea4335" />
      <path d="M12 21.5 8 12h8z" fill="#dadce0" stroke="#bdc1c6" strokeWidth="0.6" />
    </svg>
  );
}
