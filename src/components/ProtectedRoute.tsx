// src/components/ProtectedRoute.tsx
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useApp } from "../context/AppContext";

export default function ProtectedRoute() {
  const { currentUser, authReady } = useApp();
  const location = useLocation();

  if (!authReady) return null;
  if (!currentUser || !currentUser.email) {
    const redirectParam = location.pathname !== '/'
      ? `?redirect=${encodeURIComponent(location.pathname + location.search)}`
      : '';
    return <Navigate to={`/auth/signin${redirectParam}`} replace />;
  }

  return <Outlet />;
}
