import React, { useEffect, useId, useRef, useState } from 'react';
import { Building2, Bus, Fuel, Hospital, Landmark, LocateFixed, MapPin, Search, Train, Utensils } from 'lucide-react';
import { iboxApi } from '../services/iboxApi.js';

const KIND_ICONS = {
  bus_station: Bus,
  bus_stop: Bus,
  station: Train,
  halt: Train,
  fuel: Fuel,
  hospital: Hospital,
  clinic: Hospital,
  restaurant: Utensils,
  cafe: Utensils,
  fast_food: Utensils,
  attraction: Landmark,
  place_of_worship: Landmark,
  college: Building2,
  university: Building2,
  school: Building2,
  office: Building2,
};

/** The typed part in bold, like a search box: "Ukka" in "Ukkadam Bus Stand". */
function Highlight({ text, query }) {
  const i = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (!query.trim() || i < 0) return text;
  const end = i + query.trim().length;
  return (
    <>
      {text.slice(0, i)}
      <strong>{text.slice(i, end)}</strong>
      {text.slice(end)}
    </>
  );
}

/**
 * A place field with live suggestions as you type, nearest to `near` first.
 * Picking one hands back its exact coordinates via onPick, so the route goes to that
 * very spot instead of a best guess for the typed words.
 */
export default function PlaceInput({ value, onChange, onPick, onFocus, near, placeholder, ariaLabel, myLocation, autoFocus }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(-1);
  const typed = useRef(false); // only search for what the driver typed, not a picked label
  const listId = useId();

  useEffect(() => {
    if (!typed.current) return undefined;
    const q = value.trim();
    if (q.length < 2 || q === myLocation) {
      setItems([]);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      const found = await iboxApi.suggestPlaces(q, { near, signal: controller.signal });
      if (controller.signal.aborted) return;
      setItems(found);
      setActive(-1);
      setLoading(false);
    }, 400); // wait for a pause in typing (Nominatim, the fallback, allows ~1 request a second)
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [value, near?.[0], near?.[1]]);

  // "Use my location" sits first in the start field's list
  const rows = [
    ...(myLocation && value !== myLocation ? [{ myLocation: true, name: myLocation, detail: 'Where your phone is now' }] : []),
    ...items,
  ];

  function pick(row) {
    typed.current = false;
    setOpen(false);
    setItems([]);
    if (row.myLocation) {
      onChange(myLocation);
      onPick?.(null);
      return;
    }
    const label = row.area ? `${row.name}, ${row.area}` : row.name;
    onChange(label);
    onPick?.({ label, latLng: row.latLng });
  }

  function onKeyDown(e) {
    if (!open || !rows.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % rows.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a <= 0 ? rows.length - 1 : a - 1));
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      pick(rows[active]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  const showList = open && (rows.length > 0 || (loading && value.trim().length >= 2));
  const noMatch = open && !loading && typed.current && value.trim().length >= 2 && value !== myLocation && !items.length;

  return (
    <div className="place-input">
      <input
        className="input"
        value={value}
        onChange={(e) => {
          typed.current = true;
          onChange(e.target.value);
          onPick?.(null);
          setOpen(true);
        }}
        onFocus={() => {
          setOpen(true);
          onFocus?.();
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        autoFocus={autoFocus}
        enterKeyHint="search"
      />
      {(showList || noMatch) && (
        <ul className="place-suggest" id={listId} role="listbox">
          {rows.map((row, i) => {
            const Icon = row.myLocation ? LocateFixed : KIND_ICONS[row.kind] || MapPin;
            return (
              <li
                key={row.myLocation ? 'me' : `${row.name}-${row.latLng.join(',')}`}
                role="option"
                aria-selected={i === active}
                className={`${i === active ? 'active' : ''} ${row.myLocation ? 'me' : ''}`}
                // mousedown, so the pick lands before the field's blur closes the list
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(row);
                }}
              >
                <span className="place-suggest-icon">
                  <Icon size={16} />
                </span>
                <span className="place-suggest-text">
                  <span className="place-suggest-name">
                    {row.myLocation ? row.name : <Highlight text={row.name} query={value} />}
                  </span>
                  {row.detail && <span className="place-suggest-detail">{row.detail}</span>}
                </span>
              </li>
            );
          })}
          {loading && !items.length && (
            <li className="place-suggest-status" aria-live="polite">
              <Search size={14} /> Searching…
            </li>
          )}
          {noMatch && !rows.length && (
            <li className="place-suggest-status">No places found. Try a nearby landmark or the town name.</li>
          )}
        </ul>
      )}
    </div>
  );
}
