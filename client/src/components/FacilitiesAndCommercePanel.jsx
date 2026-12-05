import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Fuel,
  PackageCheck,
  ParkingSquare,
  QrCode,
  Receipt,
} from 'lucide-react';
import { VEHICLE_TYPES } from '@shared/lockedData.js';

// A typical (~70%) load for the vehicle class, so the demo opens on a sensible figure
function defaultLoadKg(vehicleType) {
  const meta = VEHICLE_TYPES[vehicleType] || VEHICLE_TYPES.truck;
  return Math.round((meta.maxLoadKg * 0.7) / 10) * 10;
}

export default function FacilitiesAndCommercePanel({
  facilities = [],
  paymentsData,
  primaryVehicle,
  onPayBill,
  onDeductToll,
  onGenerateLoadBill,
}) {
  const [filterCat, setFilterCat] = useState('all');
  const [selectedBillForQr, setSelectedBillForQr] = useState(null);
  const [cargoName, setCargoName] = useState('Solar Inverters & Battery Pack');
  const [weightKg, setWeightKg] = useState(() => defaultLoadKg(primaryVehicle?.vehicleType));
  const [distanceKm, setDistanceKm] = useState(24);
  const [loadResult, setLoadResult] = useState(null);

  const bills = paymentsData?.bills || [];
  const totalPending = paymentsData?.totalPendingInr || 0;

  const filteredFacilities = facilities.filter((f) =>
    filterCat === 'all' ? true : f.category === filterCat
  );

  const vehicleMeta = VEHICLE_TYPES[primaryVehicle?.vehicleType || 'truck'];

  // Re-seed the load when the driver switches vehicle class (car 500 kg vs truck 8000 kg)
  useEffect(() => {
    setWeightKg(defaultLoadKg(vehicleMeta.id));
  }, [vehicleMeta.id]);
  const previewLoadPct = Math.round((Number(weightKg) / vehicleMeta.maxLoadKg) * 100);
  const previewOverloaded =
    (vehicleMeta.id === 'truck' || vehicleMeta.id === 'bus') && previewLoadPct > 100;

  async function handleCreateWaybill(e) {
    e.preventDefault();
    const res = await onGenerateLoadBill({
      cargoName,
      weightKg: Number(weightKg),
      distanceKm: Number(distanceKm),
    });
    setLoadResult(res);
  }

  return (
    <div className="list-stack" style={{ gap: 16 }}>
      {/* Module 10: Parking & Fuel / EV / CNG */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ParkingSquare size={18} />
            Parking, Fuel, EV &amp; CNG Stations
          </h2>
          <div className="row-wrap">
            {['all', 'parking', 'fuel', 'ev'].map((cat) => (
              <button
                key={cat}
                type="button"
                className={`btn btn-sm ${filterCat === cat ? 'btn-primary' : ''}`}
                onClick={() => setFilterCat(cat)}
              >
                {cat.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div className="grid-equal">
          {filteredFacilities.map((f) => (
            <div key={f.id} className="signal-card">
              <div className="row-wrap">
                {f.category === 'parking' ? (
                  <ParkingSquare size={20} color="#60a5fa" />
                ) : (
                  <Fuel size={20} color="#34d399" />
                )}
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{f.name}</div>
                  <div className="muted">
                    {f.subType ? `${f.subType} • ` : ''}
                    {f.timings} • {f.rate}
                  </div>
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <span className={`pill ${f.availableSlots > 5 ? 'green' : 'amber'}`}>
                  {f.availableSlots}/{f.totalSlots} Free
                </span>
                <div className="muted" style={{ marginTop: 3 }}>
                  {f.distanceM} m
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid-equal">
        {/* Module 11: Payments & Toll */}
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <CreditCard size={18} />
              Payments, QR &amp; Smart Toll
            </h2>
            <div className="row-wrap">
              <span className={`pill ${totalPending > 0 ? 'amber' : 'green'}`}>
                Pending: ₹{totalPending}
              </span>
              <button type="button" className="btn btn-sm btn-primary" onClick={onDeductToll}>
                Simulate Toll Pass (₹45)
              </button>
            </div>
          </div>

          {selectedBillForQr && (
            <div className="banner amber" style={{ alignItems: 'center' }}>
              <div className="row-wrap">
                <div className="qr-box">
                  {/* Simulated deterministic QR SVG pattern */}
                  <svg viewBox="0 0 100 100" width="110" height="110" aria-label="Mock Payment QR">
                    <rect width="100" height="100" fill="#fff" />
                    <rect x="6" y="6" width="26" height="26" fill="#0f172a" />
                    <rect x="12" y="12" width="14" height="14" fill="#fff" />
                    <rect x="16" y="16" width="6" height="6" fill="#0f172a" />
                    <rect x="68" y="6" width="26" height="26" fill="#0f172a" />
                    <rect x="74" y="12" width="14" height="14" fill="#fff" />
                    <rect x="78" y="16" width="6" height="6" fill="#0f172a" />
                    <rect x="6" y="68" width="26" height="26" fill="#0f172a" />
                    <rect x="12" y="74" width="14" height="14" fill="#fff" />
                    <rect x="16" y="78" width="6" height="6" fill="#0f172a" />
                    <rect x="42" y="14" width="8" height="8" fill="#0f172a" />
                    <rect x="42" y="34" width="16" height="16" fill="#0f172a" />
                    <rect x="64" y="42" width="10" height="24" fill="#0f172a" />
                    <rect x="40" y="64" width="20" height="10" fill="#0f172a" />
                    <rect x="70" y="74" width="22" height="18" fill="#0f172a" />
                  </svg>
                </div>
                <div>
                  <div style={{ fontWeight: 800 }}>Mock QR Payment: {selectedBillForQr.title}</div>
                  <div className="muted" style={{ color: '#fef3c7', margin: '4px 0 8px' }}>
                    Amount: <strong>₹{selectedBillForQr.amountInr}</strong> (Simulated UPI — no real
                    bank gateway)
                  </div>
                  <div className="row-wrap">
                    <button
                      type="button"
                      className="btn btn-sm btn-success"
                      onClick={async () => {
                        await onPayBill(selectedBillForQr.id);
                        setSelectedBillForQr(null);
                      }}
                    >
                      <CheckCircle2 size={14} />
                      Confirm Simulated QR Paid
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setSelectedBillForQr(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="list-stack" style={{ maxHeight: 280, overflowY: 'auto' }}>
            {bills.map((b) => (
              <div key={b.id} className="signal-card">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>
                    {b.title}{' '}
                    <span className="muted" style={{ fontWeight: 400 }}>
                      ({b.category})
                    </span>
                  </div>
                  <div className="muted">
                    {b.details} • {b.timestamp}
                  </div>
                </div>
                <div className="row-wrap">
                  <strong>₹{b.amountInr}</strong>
                  {b.status === 'paid' ? (
                    <span className="pill green">PAID</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => setSelectedBillForQr(b)}
                    >
                      <QrCode size={13} />
                      Pay QR
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Module 12: Loading & Transport */}
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <PackageCheck size={18} />
              Loading &amp; Transport Billing
            </h2>
            <span className={`pill ${previewOverloaded ? 'red' : 'green'}`}>
              {previewLoadPct}% Capacity
            </span>
          </div>

          <p className="muted" style={{ marginTop: 0 }}>
            Active vehicle class: <strong>{vehicleMeta.label}</strong> (Max Rated Load:{' '}
            {vehicleMeta.maxLoadKg} kg). Exceeding 100% triggers an overload warning and penalty
            waybill.
          </p>

          <form onSubmit={handleCreateWaybill} className="list-stack">
            <div>
              <label className="field-label">Cargo / Manifest Description</label>
              <input
                className="input"
                value={cargoName}
                onChange={(e) => setCargoName(e.target.value)}
              />
            </div>

            <div className="grid-equal" style={{ gap: 10 }}>
              <div>
                <label className="field-label">Load Weight (kg)</label>
                <input
                  type="number"
                  className="input"
                  value={weightKg}
                  onChange={(e) => setWeightKg(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Route Distance (km)</label>
                <input
                  type="number"
                  className="input"
                  value={distanceKm}
                  onChange={(e) => setDistanceKm(e.target.value)}
                />
              </div>
            </div>

            {previewOverloaded && (
              <div className="banner red" style={{ marginBottom: 0 }}>
                <span>
                  OVERLOAD WARNING: {weightKg} kg is {previewLoadPct}% of {vehicleMeta.maxLoadKg} kg
                  safe capacity!
                </span>
              </div>
            )}

            <button type="submit" className="btn btn-primary">
              <Receipt size={15} />
              Generate Transport Waybill &amp; Update Sensor
            </button>
          </form>

          {loadResult?.bill && (
            <div
              className={`banner ${loadResult.overloaded ? 'red' : 'green'}`}
              style={{ marginTop: 12, marginBottom: 0 }}
            >
              <div>
                <div style={{ fontWeight: 700 }}>
                  Waybill {loadResult.bill.id} Created — ₹{loadResult.bill.amountInr}
                </div>
                <div className="muted" style={{ color: '#f1f5f9' }}>
                  {loadResult.bill.details}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
