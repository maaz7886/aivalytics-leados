// The open leads whose follow-ups this user should see: their own, or everyone's for an admin.
import { useApp } from '../context/AppContext';
import { isJourneyExited } from './leadJourney';

export function useFollowUpLeads() {
  const { allLeads, currentUser } = useApp();
  return (allLeads || []).filter(
    (l) => !isJourneyExited(l) && (currentUser?.role === 'Admin' || l.assignedSalesperson === currentUser?.name)
  );
}
