// Finds leads by part of a name, phone number or email.
export function searchLeads<T extends { fullName?: string; phone?: string; email?: string }>(
  leads: T[],
  query: string,
  limit = 8
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  // Phones are compared by digits only, so spaces and +91 formatting do not matter
  const digits = /^[\d\s+()-]+$/.test(q) ? q.replace(/\D/g, '') : '';
  return leads
    .filter(
      (l) =>
        l.fullName?.toLowerCase().includes(q) ||
        l.email?.toLowerCase().includes(q) ||
        (digits && (l.phone || '').replace(/\D/g, '').includes(digits))
    )
    .slice(0, limit);
}
