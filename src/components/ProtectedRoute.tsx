// src/components/ProtectedRoute.tsx
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useApp, canManageLeads } from "../context/AppContext";

interface ProtectedRouteProps {
  requireAdmin?: boolean;
  requireLeadManager?: boolean;
}

export default function ProtectedRoute({
  requireAdmin = false,
  requireLeadManager = false
}: ProtectedRouteProps) {
  const { currentUser, authReady } = useApp();
  const location = useLocation();

  if (!authReady) return null;
  if (!currentUser || !currentUser.email) {
    const redirectParam = location.pathname !== '/'
      ? `?redirect=${encodeURIComponent(location.pathname + location.search)}`
      : '';
    return <Navigate to={`/auth/signin${redirectParam}`} replace />;
  }

  if (requireAdmin && currentUser.role !== 'Admin') {
    return <Navigate to="/today" replace />;
  }

  if (requireLeadManager && !canManageLeads(currentUser)) {
    return <Navigate to="/today" replace />;
  }

  return <Outlet />;
}
