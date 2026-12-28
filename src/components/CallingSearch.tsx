// src/components/CallingSearch.tsx
import React, { useState } from 'react';
import { Search } from 'lucide-react';
import type { Lead } from '../types';
import { searchLeads } from '../utils/leadSearch';

/** Jump to any lead without leaving Calling Mode. */
export const CallingSearch: React.FC<{ leads: Lead[]; onPick: (lead: Lead) => void }> = ({ leads, onPick }) => {
  const [query, setQuery] = useState('');
  const matches = searchLeads(leads, query);

  const pick = (lead: Lead) => {
    setQuery('');
    onPick(lead);
  };

  return (
    <div className="relative w-full sm:w-64">
      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#A9B3C7]" />
      <input
        type="search"
        aria-label="Search leads"
        placeholder="Search name or phone"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && matches[0]) pick(matches[0]);
          if (e.key === 'Escape') setQuery('');
        }}
        className="w-full h-9 pl-8 pr-2 rounded-lg bg-[#171E2F] border border-[#2A3450] text-sm text-[#F2F4F8] placeholder-[#A9B3C7] outline-none focus:border-[#5BD6A0]"
      />
      {query.trim() && (
        <ul className="absolute z-10 mt-1 w-full max-h-72 overflow-y-auto rounded-lg bg-[#171E2F] border border-[#2A3450] shadow-xl">
          {matches.length === 0 && <li className="px-3 py-2 text-xs text-[#A9B3C7]">No lead found.</li>}
          {matches.map((lead) => (
            <li key={lead.id}>
              <button type="button" onClick={() => pick(lead)} className="w-full text-left px-3 py-2 hover:bg-[#2A3450] cursor-pointer">
                <span className="block text-sm font-semibold truncate">{lead.fullName}</span>
                <span className="block text-xs text-[#A9B3C7] tabular-nums">{lead.phone}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
