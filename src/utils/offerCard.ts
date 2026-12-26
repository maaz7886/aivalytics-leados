// src/utils/offerCard.ts
// The personal offer card a caller sends on WhatsApp, drawn in the website's colours.
import type { Lead } from '../types';
import { AI_PM_PROGRAM_FEE } from './offeringTemplates.ts';

export interface OfferCardDetails {
  name: string;
  role: string;
  experience: string;
  city: string;
  goal: string;
}

/** The batch being sold: the same for every lead, and changed as seats fill. */
export interface OfferBatch {
  startDate: string;
  seatsLeft: string;
}

export const SEATS_PER_BATCH = 30;
export const AI_PM_BOOKING_AMOUNT = 8999;
export const DEFAULT_BATCH: OfferBatch = { startDate: '9 January 2027', seatsLeft: '15' };

/** The prices a caller can offer in one click; any other amount can be typed. */
export const OFFER_PRICES = [AI_PM_PROGRAM_FEE, 49999, 34999];

export interface OfferPrice {
  price: number;
  saving: number;
  percentOff: number;
}

/** A printable price: whole rupees from the booking amount up to the full fee, otherwise nothing. */
export function offerPrice(value: string): OfferPrice | null {
  const price = Number(value.replace(/[₹,\s]/g, ''));
  if (!Number.isInteger(price) || price < AI_PM_BOOKING_AMOUNT || price > AI_PM_PROGRAM_FEE) return null;
  const saving = AI_PM_PROGRAM_FEE - price;
  // Rounded down, so the card never claims a bigger discount than it gives
  return { price, saving, percentOff: Math.floor((saving * 100) / AI_PM_PROGRAM_FEE) };
}

// Meta form answers arrive as codes such as project_/_program_management
const readable = (value: string) => {
  const text = value.trim();
  if (!text.includes('_')) return text;
  const spaced = text.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** Only what the lead told us; unknown and filled-in default values are left off the card. */
export function offerCardDetails(lead: Partial<Lead>): OfferCardDetails {
  const role = (lead.currentRole || '').trim();
  const goal = (lead.primaryGoal || '').trim();
  // Imports fill these in when the file has nothing, so they are not the lead's own words
  const imported = role === 'Candidate';
  const defaultRole = imported || role === 'Professional';
  const defaultGoal =
    goal === 'Transition into AI Role' || (imported && goal === 'increase_my_earning_potential');
  // The sheet sync writes Bengaluru and 3 years into blank cells. A real one can be typed in the dialog.
  const city = (lead.city || '').trim();
  const years = lead.yearsOfExperience;
  return {
    name: (lead.fullName || '').trim(),
    role: defaultRole ? '' : readable(role),
    experience: years && years !== 3 && !imported ? `${years} years` : '',
    city: city === 'Bengaluru' ? '' : city,
    goal: defaultGoal ? '' : readable(goal)
  };
}

/** Seats that can be printed: a whole number from 1 to the batch size, otherwise nothing. */
export function printableSeats(value: string): string {
  const seats = Number(value.trim());
  return value.trim() && Number.isInteger(seats) && seats >= 1 && seats <= SEATS_PER_BATCH ? String(seats) : '';
}

export function startDateHasPassed(startDate: string, now = new Date()): boolean {
  const start = Date.parse(startDate);
  return !Number.isNaN(start) && start < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

const W = 1080;
const H = 1920;
const LEFT = 68;
const INNER = W - LEFT * 2;
const INK = '#0F1F18';
const PAPER = '#F9F7F2';
const MINT = '#7CF2B0';
const SOFT = '#A9C4B6';

export function drawOfferCard(canvas: HTMLCanvasElement, details: OfferCardDetails, batch: OfferBatch, offer: OfferPrice | null): void {
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  if (!c) return;

  const font = (size: number, weight = 700) => `${weight} ${size}px Inter, Manrope, "Segoe UI", sans-serif`;
  const text = (value: string, x: number, y: number, size: number, color: string, weight = 700, align: CanvasTextAlign = 'left') => {
    c.font = font(size, weight);
    c.fillStyle = color;
    c.textAlign = align;
    c.fillText(value, x, y);
  };
  const box = (x: number, y: number, w: number, h: number, r: number, fill: string) => {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fillStyle = fill;
    c.fill();
  };
  // Shrinks text that would not fit on one line
  const fitted = (value: string, size: number, max: number, weight = 800) => {
    let s = size;
    c.font = font(s, weight);
    while (c.measureText(value).width > max && s > 18) c.font = font((s -= 2), weight);
    return s;
  };
  // Wraps to at most `lines` lines, ending with an ellipsis if there is more
  const wrap = (value: string, size: number, max: number, lines: number) => {
    c.font = font(size, 700);
    const out: string[] = [''];
    for (const word of value.split(/\s+/)) {
      const next = out[out.length - 1] ? `${out[out.length - 1]} ${word}` : word;
      if (c.measureText(next).width <= max || !out[out.length - 1]) out[out.length - 1] = next;
      else out.push(word);
    }
    if (out.length <= lines) return out;
    const kept = out.slice(0, lines);
    let last = `${kept[lines - 1]}…`;
    while (c.measureText(last).width > max && last.length > 1) last = `${last.slice(0, -2)}…`;
    kept[lines - 1] = last;
    return kept;
  };

  c.fillStyle = INK;
  c.fillRect(0, 0, W, H);
  const glow = c.createRadialGradient(0, 150, 0, 0, 150, 900);
  glow.addColorStop(0, '#2A5A41');
  glow.addColorStop(1, 'rgba(15,31,24,0)');
  c.fillStyle = glow;
  c.fillRect(0, 0, W, H);

  text('AIValytics', LEFT, 110, 40, PAPER, 800);
  box(W - LEFT - 300, 68, 300, 54, 27, 'rgba(255,255,255,0.08)');
  text('AI-Native PM Program', W - LEFT - 150, 103, 21, '#CFE8DA', 700, 'center');

  const firstName = details.name.split(/\s+/)[0] || 'Hello';
  text(`${firstName}, this one is yours.`, LEFT, 210, fitted(`${firstName}, this one is yours.`, 34, INNER), MINT, 800);
  text("Don't just study PM.", LEFT, 312, 82, PAPER, 800);
  text('Do the job first.', LEFT, 400, 82, MINT, 800);

  // About the lead
  const rows = [
    ['Role today', details.role],
    ['Experience', details.experience],
    ['City', details.city],
    ['Your goal', details.goal]
  ]
    .filter(([, value]) => value.trim())
    .map(([label, value]) => ({ label, lines: wrap(value.trim(), 28, INNER - 280, 2) }));
  const rowsHeight = rows.reduce((h, r) => h + 28 + r.lines.length * 36, 0);
  const cardHeight = 170 + rowsHeight;
  // Spare height is shared between the sections, so a card with few details is not top-heavy
  const gap = Math.max(24, Math.min(110, (626 - cardHeight) / 3));
  let y = 460;
  box(LEFT, y, INNER, cardHeight, 36, PAPER);
  const fullName = details.name || 'Your name';
  text(fullName, LEFT + 44, y + 82, fitted(fullName, 52, INNER - 88), INK);
  c.fillStyle = '#1F6B47';
  c.fillRect(LEFT + 44, y + 110, 90, 6);
  let rowY = y + 170;
  for (const row of rows) {
    text(row.label, LEFT + 44, rowY, 24, '#5E6E66', 700);
    row.lines.forEach((line, i) => text(line, LEFT + 236, rowY + i * 36, 28, INK, 700));
    rowY += 28 + row.lines.length * 36;
  }
  y += cardHeight + gap;

  // Certification path
  text('Four certifications, one real project', LEFT, y + 28, 32, PAPER, 800);
  const names = [['AI', 'Fundamentals'], ['AI Agents &', 'Orchestration'], ['AI-Native Project', 'Management'], ['AI-Native Product', 'Management']];
  const col = INNER / 4;
  c.fillStyle = '#4A7F66';
  c.fillRect(LEFT + col / 2, y + 90, col * 3, 4);
  names.forEach((lines, i) => {
    const x = LEFT + col * i + col / 2;
    c.beginPath();
    c.arc(x, y + 92, 34, 0, Math.PI * 2);
    c.fillStyle = i === 3 ? MINT : '#172E23';
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = i === 3 ? MINT : '#7FB89C';
    c.stroke();
    text(String(i + 1), x, y + 101, 26, i === 3 ? INK : PAPER, 800, 'center');
    lines.forEach((line, n) => text(line, x, y + 166 + n * 29, 21, PAPER, 700, 'center'));
  });
  y += 205 + gap;

  [['3', 'months, weekends'], ['10', 'hands-on projects'], ['1', "portfolio that's yours"]].forEach(([big, small], i) => {
    const x = LEFT + (INNER / 3) * i + INNER / 6;
    text(big, x, y + 52, 54, '#FFFFFF', 800, 'center');
    text(small, x, y + 90, 22, SOFT, 600, 'center');
  });
  y += 110 + gap;

  // Start date and seats, in red so they stand out
  const startDate = batch.startDate.trim();
  const seats = printableSeats(batch.seatsLeft);
  const columns = [
    startDate && { label: 'NEW BATCH STARTS', value: startDate },
    seats && { label: 'SEATS AVAILABLE', value: `${seats} of ${SEATS_PER_BATCH}` }
  ].filter((column): column is { label: string; value: string } => Boolean(column));
  if (columns.length) {
    box(LEFT, y, INNER, 170, 32, '#D92D20');
    columns.forEach((column, i) => {
      const width = INNER / columns.length;
      const x = LEFT + width * i + width / 2;
      text(column.label, x, y + 58, 22, '#FFE4E1', 800, 'center');
      text(column.value, x, y + 128, fitted(column.value, 58, width - 50), '#FFFFFF', 800, 'center');
    });
    y += 194;
  }

  const money = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;
  box(LEFT, y, INNER, 210, 32, MINT);
  if (offer && offer.saving > 0) {
    text('YOUR OFFER PRICE', LEFT + 40, y + 44, 20, INK, 800);
    const full = money(AI_PM_PROGRAM_FEE);
    text(full, LEFT + 40, y + 84, 32, '#3D5248', 700);
    const fullWidth = c.measureText(full).width;
    c.fillStyle = '#D92D20';
    c.fillRect(LEFT + 36, y + 72, fullWidth + 8, 4);
    if (offer.percentOff > 0) {
      const badge = `${offer.percentOff}% OFF`;
      c.font = font(24, 800);
      const badgeWidth = c.measureText(badge).width + 32;
      box(LEFT + 62 + fullWidth, y + 54, badgeWidth, 40, 20, '#D92D20');
      text(badge, LEFT + 62 + fullWidth + badgeWidth / 2, y + 83, 24, '#FFFFFF', 800, 'center');
    }
    text(money(offer.price), LEFT + 40, y + 160, 78, INK, 800);
    text(`You save ${money(offer.saving)} · two instalments`, LEFT + 40, y + 194, 21, INK, 700);
  } else {
    text('PROGRAMME FEE', LEFT + 40, y + 58, 20, INK, 800);
    if (offer) text(money(offer.price), LEFT + 40, y + 138, 78, INK, 800);
    text('In full or in two instalments', LEFT + 40, y + 178, 23, INK, 700);
  }
  box(W - LEFT - 370, y + 30, 340, 150, 22, INK);
  text('BOOK YOUR SEAT WITH', W - LEFT - 200, y + 76, 20, SOFT, 800, 'center');
  text(money(AI_PM_BOOKING_AMOUNT), W - LEFT - 200, y + 146, 58, '#FFFFFF', 800, 'center');

  text('BUILD · LEARN · DEPLOY', LEFT, 1860, 22, SOFT, 700);
  text('WhatsApp 7774978867', W - LEFT, 1860, 22, SOFT, 700, 'right');
}
