// src/components/OfferCardModal.tsx
import React, { useEffect, useRef, useState } from 'react';
import { X, Download } from 'lucide-react';
import type { Lead } from '../types';
import { Button } from './ui/Button';
import { drawOfferCard, offerCardDetails, type OfferCardDetails } from '../utils/offerCard';

const FIELDS: Array<{ key: keyof OfferCardDetails; label: string }> = [
  { key: 'name', label: 'Name' },
  { key: 'role', label: 'Role today' },
  { key: 'experience', label: 'Experience' },
  { key: 'city', label: 'City' },
  { key: 'goal', label: 'Goal' },
  { key: 'challenge', label: 'What they want to solve' }
];

export const OfferCardModal: React.FC<{ lead: Lead; onClose: () => void }> = ({ lead, onClose }) => {
  const [details, setDetails] = useState(() => offerCardDetails(lead));
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (canvasRef.current) drawOfferCard(canvasRef.current, details);
  }, [details]);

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
          <Button type="button" variant="primary" onClick={download} className="w-full">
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
