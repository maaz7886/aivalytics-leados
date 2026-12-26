// src/pages/Today.tsx
import { Navigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import Dashboard from './Dashboard';
import SalespersonWorkspace from './SalespersonWorkspace';
import { FollowUpsDue } from '../components/FollowUpsDue';

export default function Today() {
  const { currentUser } = useApp();

  if (!currentUser) {
    return <Navigate to="/auth/signin?redirect=/today" replace />;
  }

  // If logged in as Salesperson, render their dedicated Calling Mode Workspace
  if (currentUser.role === 'Salesperson') {
    return (
      <div className="space-y-4">
        <FollowUpsDue />
        <SalespersonWorkspace />
      </div>
    );
  }

  // If Admin, render executive Dashboard with Exceptions Center
  if (currentUser.role === 'Admin') {
    return (
      <div className="space-y-4">
        <FollowUpsDue />
        <Dashboard />
      </div>
    );
  }

  return <Navigate to="/auth/signin" replace />;
}
