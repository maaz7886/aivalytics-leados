// src/components/OfferCardModal.tsx
import React, { useEffect, useRef, useState } from 'react';
import { X, Download } from 'lucide-react';
import type { Lead } from '../types';
import { Button } from './ui/Button';
import { AI_PM_PROGRAM_FEE } from '../utils/offeringTemplates';
import { drawOfferCard, offerCardDetails, DEFAULT_BATCH, SEATS_PER_BATCH, printableSeats, startDateHasPassed, offerPrice, OFFER_PRICES, AI_PM_BOOKING_AMOUNT, type OfferBatch, type OfferCardDetails } from '../utils/offerCard';

const FIELDS: Array<{ key: keyof OfferCardDetails; label: string }> = [
  { key: 'name', label: 'Name' },
  { key: 'role', label: 'Role today' },
  { key: 'experience', label: 'Experience' },
  { key: 'city', label: 'City' },
  { key: 'goal', label: 'Goal' }
];

// Start date and seats are kept in this browser, so they are typed once, not for every lead
const BATCH_KEY = 'leados_offer_batch';

const savedBatch = (): OfferBatch => {
  try {
    return { ...DEFAULT_BATCH, ...JSON.parse(localStorage.getItem(BATCH_KEY) || '{}') };
  } catch {
    return DEFAULT_BATCH;
  }
};

export const OfferCardModal: React.FC<{ lead: Lead; onClose: () => void }> = ({ lead, onClose }) => {
  const [details, setDetails] = useState(() => offerCardDetails(lead));
  const [batch, setBatch] = useState(savedBatch);
  // Not saved: each lead starts at the full fee, so one person's discount never carries to the next
  const [priceText, setPriceText] = useState(String(AI_PM_PROGRAM_FEE));
  const offer = offerPrice(priceText);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const changeBatch = (change: Partial<OfferBatch>) => {
    const next = { ...batch, ...change };
    setBatch(next);
    try {
      localStorage.setItem(BATCH_KEY, JSON.stringify(next));
    } catch {
      // Storage is blocked: the values still apply to this card
    }
  };

  useEffect(() => {
    if (canvasRef.current) drawOfferCard(canvasRef.current, details, batch, offerPrice(priceText));
  }, [details, batch, priceText]);

  const download = () => {
    const link = document.createElement('a');
    link.download = `AIValytics-${(details.name || 'offer').replace(/[^\p{L}\p{N}]+/gu, '-')}.png`;
    link.href = canvasRef.current?.toDataURL('image/png') || '';
    link.click();
  };

  return (
    <div role="dialog" aria-label="Offer card" className="fixed inset-0 z-[60] bg-[#1F1F1D]/70 flex items-center justify-center p-4">
      <div className="bg-white text-[#1F1F1D] rounded-[10px] w-full max-w-3xl max-h-[92vh] overflow-y-auto p-4 grid gap-4 md:grid-cols-[1fr_300px]">
        <div className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Offer card</h3>
            <button type="button" aria-label="Close offer card" onClick={onClose} className="p-1 rounded hover:bg-[#F3F4F6]">
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[#6B6B66]">Check the details with what they told you. Blank ones are left off the card.</p>
          {FIELDS.map((f) => (
            <label key={f.key} className="block space-y-1">
              <span className="text-[11px] font-semibold">{f.label}</span>
              <input
                type="text"
                value={details[f.key]}
                onChange={(e) => setDetails((prev) => ({ ...prev, [f.key]: e.target.value }))}
                className="w-full h-8 px-2 border border-[#E6E6E3] rounded"
              />
            </label>
          ))}
          <div className="grid grid-cols-2 gap-2 border-t border-[#E6E6E3] pt-2.5">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-[#B42318]">Session starts</span>
              <input
                type="text"
                value={batch.startDate}
                onChange={(e) => changeBatch({ startDate: e.target.value })}
                className="w-full h-8 px-2 border border-[#E6E6E3] rounded"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-[#B42318]">Seats available (of {SEATS_PER_BATCH})</span>
              <input
                type="number"
                min={0}
                max={SEATS_PER_BATCH}
                value={batch.seatsLeft}
                onChange={(e) => changeBatch({ seatsLeft: e.target.value })}
                className="w-full h-8 px-2 border border-[#E6E6E3] rounded"
              />
            </label>
          </div>
          {startDateHasPassed(batch.startDate) && (
            <p role="alert" className="text-[11px] text-[#B42318]">That start date has passed. Change it before sending.</p>
          )}
          {batch.seatsLeft.trim() && !printableSeats(batch.seatsLeft) && (
            <p role="alert" className="text-[11px] text-[#B42318]">
              Seats must be 1 to {SEATS_PER_BATCH}. They are left off the card until then.
            </p>
          )}
          <div className="space-y-1.5 border-t border-[#E6E6E3] pt-2.5">
            <span className="text-[11px] font-semibold">Price offered</span>
            <div className="grid grid-cols-3 gap-2">
              {OFFER_PRICES.map((amount) => (
                <button
                  key={amount}
                  type="button"
                  aria-pressed={offer?.price === amount}
                  onClick={() => setPriceText(String(amount))}
                  className={`h-8 border rounded font-semibold ${offer?.price === amount ? 'bg-[#0F1F18] text-white border-[#0F1F18]' : 'border-[#E6E6E3] hover:bg-[#F3F4F6]'}`}
                >
                  ₹{amount.toLocaleString('en-IN')}
                </button>
              ))}
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] text-[#6B6B66]">Or type a custom price (₹)</span>
              <input
                type="text"
                inputMode="numeric"
                value={priceText}
                onChange={(e) => setPriceText(e.target.value)}
                className="w-full h-8 px-2 border border-[#E6E6E3] rounded"
              />
            </label>
            {offer ? (
              <p className="text-[11px] text-[#6B6B66]">
                {offer.saving > 0
                  ? `${offer.percentOff}% off · saves ₹${offer.saving.toLocaleString('en-IN')}`
                  : 'Full price, no discount.'}
              </p>
            ) : (
              <p role="alert" className="text-[11px] text-[#B42318]">
                Enter a price from ₹{AI_PM_BOOKING_AMOUNT.toLocaleString('en-IN')} to ₹{AI_PM_PROGRAM_FEE.toLocaleString('en-IN')}.
              </p>
            )}
          </div>
          <Button type="button" variant="primary" onClick={download} disabled={!offer} className="w-full">
            <Download className="w-4 h-4 mr-1.5" />
            Download image
          </Button>
          <p className="text-[11px] text-[#6B6B66]">Then attach it in the lead's WhatsApp chat.</p>
        </div>
        <canvas ref={canvasRef} aria-label="Card preview" className="w-full max-w-[300px] mx-auto rounded-[8px]" />
      </div>
    </div>
  );
};
