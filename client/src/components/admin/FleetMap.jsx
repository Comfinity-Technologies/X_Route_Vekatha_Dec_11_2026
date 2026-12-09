import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const STREET_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
const ATTRIBUTION = 'Tiles &copy; Esri';
const LEVEL_HEX = { green: '#1e9e4a', amber: '#f29900', red: '#d93025' };

// Driver names and SOS text come from users, so they must not be read as HTML
function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Every car on the app as a dot coloured by its safety, SOS cars as red badges. */
export default function FleetMap({ cars, emergencies, selectedId, onSelect }) {
  const boxRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const fittedRef = useRef(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    const map = L.map(boxRef.current, { zoomControl: true }).setView([11.0, 77.0], 7);
    L.tileLayer(STREET_URL, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => map.remove();
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    const sosCars = new Set(emergencies.map((e) => e.carId));
    const points = [];
    cars.forEach((c) => {
      if (!c.latLng) return;
      points.push(c.latLng);
      const sos = sosCars.has(c.carId);
      const level = c.vehicle?.safety?.overallLevel || 'green';
      const html = sos
        ? '<div class="fleet-pin sos">SOS</div>'
        : `<div class="fleet-pin${c.carId === selectedId ? ' selected' : ''}${c.online ? '' : ' away'}" style="--c:${LEVEL_HEX[level]}"></div>`;
      L.marker(c.latLng, {
        icon: L.divIcon({ className: 'lf-marker', html, iconSize: [0, 0] }),
        zIndexOffset: sos ? 1000 : c.carId === selectedId ? 500 : 0,
      })
        .bindTooltip(`${escapeHtml(c.driver?.name || 'Driver')} • ${c.vehicle?.speedKmh ?? 0} km/h`)
        .on('click', () => onSelectRef.current(c.carId))
        .addTo(layer);
    });
    // Frame everyone the first time there is someone to show
    if (!fittedRef.current && points.length) {
      fittedRef.current = true;
      if (points.length === 1) map.setView(points[0], 12);
      else map.fitBounds(points, { padding: [30, 30], maxZoom: 13 });
    }
  }, [cars, emergencies, selectedId]);

  return <div ref={boxRef} className="fleet-map" />;
}
