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
  challenge: string;
}

/** Only what the lead record really holds; anything unknown stays blank and is left off the card. */
export function offerCardDetails(lead: Partial<Lead>): OfferCardDetails {
  return {
    name: (lead.fullName || '').trim(),
    role: (lead.currentRole || '').trim(),
    experience: lead.yearsOfExperience ? `${lead.yearsOfExperience} years` : '',
    city: (lead.city || '').trim(),
    goal: (lead.primaryGoal || '').trim(),
    challenge: (lead.mainChallenge || '').trim()
  };
}

const W = 1080;
const H = 1920;
const LEFT = 68;
const INNER = W - LEFT * 2;
const INK = '#0F1F18';
const PAPER = '#F9F7F2';
const MINT = '#7CF2B0';
const SOFT = '#A9C4B6';

export function drawOfferCard(canvas: HTMLCanvasElement, details: OfferCardDetails): void {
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
    ['Your goal', details.goal],
    ['To solve', details.challenge]
  ]
    .filter(([, value]) => value.trim())
    .map(([label, value]) => ({ label, lines: wrap(value.trim(), 28, INNER - 280, 2) }));
  const rowsHeight = rows.reduce((h, r) => h + 28 + r.lines.length * 36, 0);
  const cardHeight = 170 + rowsHeight;
  // Spare height is shared between the sections, so a card with few details is not top-heavy
  const gap = Math.max(36, Math.min(130, (825 - cardHeight) / 3));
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

  const feeY = Math.min(y, 1600);
  box(LEFT, feeY, INNER, 210, 32, MINT);
  text('PROGRAMME FEE', LEFT + 40, feeY + 58, 20, INK, 800);
  text(`₹${AI_PM_PROGRAM_FEE.toLocaleString('en-IN')}`, LEFT + 40, feeY + 138, 78, INK, 800);
  text('In full or in two instalments', LEFT + 40, feeY + 178, 23, INK, 700);
  box(W - LEFT - 240, feeY + 32, 200, 146, 20, INK);
  ['Try the', 'simulation', 'first →'].forEach((line, i) =>
    text(line, W - LEFT - 140, feeY + 76 + i * 37, 26, '#FFFFFF', 800, 'center')
  );

  text('BUILD · LEARN · DEPLOY', LEFT, 1860, 22, SOFT, 700);
  text('WhatsApp 7774978867', W - LEFT, 1860, 22, SOFT, 700, 'right');
}
