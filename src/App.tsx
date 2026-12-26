// src/App.tsx
import React, { Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import AppLayout from "./layout/AppLayout";
import ProtectedRoute from "./components/ProtectedRoute";
import { useApp } from "./context/AppContext";

const Today = React.lazy(() => import("./pages/Today"));
const Dashboard = React.lazy(() => import("./pages/Dashboard"));
const AllLeads = React.lazy(() => import("./pages/AllLeads"));
const LeadInbox = React.lazy(() => import("./pages/LeadInbox"));
const SalesTeam = React.lazy(() => import("./pages/SalesTeam"));
const SalespersonWorkspace = React.lazy(() => import("./pages/SalespersonWorkspace"));
const RepActivity = React.lazy(() => import("./pages/RepActivity"));
const Payouts = React.lazy(() => import("./pages/Payouts"));
const Mentors = React.lazy(() => import("./pages/Mentors"));
const Users = React.lazy(() => import("./pages/Users"));
const Integrations = React.lazy(() => import("./pages/Integrations"));
const Analytics = React.lazy(() => import("./pages/Analytics"));
const Programs = React.lazy(() => import("./pages/Programs"));
const AiPmProgram = React.lazy(() => import("./pages/programs/AiPmProgram"));
const AiGtmProgram = React.lazy(() => import("./pages/programs/AiGtmProgram"));
const AiFellowshipProgram = React.lazy(() => import("./pages/programs/AiFellowshipProgram"));
const ImportCenter = React.lazy(() => import("./pages/ImportCenter"));
const ImportHistory = React.lazy(() => import("./pages/ImportHistory"));
const Nurture = React.lazy(() => import("./pages/Nurture"));
const FollowUpCalendar = React.lazy(() => import("./pages/FollowUpCalendar"));
const WhatsAppInbox = React.lazy(() => import("./pages/WhatsAppInbox"));
const Settings = React.lazy(() => import("./pages/Settings"));
const SignIn = React.lazy(() => import("./pages/auth/SignIn"));
const SignUp = React.lazy(() => import("./pages/auth/SignUp"));

function RouteLoader() {
  return (
    <div className="flex items-center justify-center h-64 text-xs text-[#6B6B66]">
      Loading workspace...
    </div>
  );
}

function PipelineRedirect() {
  const { currentUser } = useApp();
  if (currentUser?.role === 'Salesperson') {
    return <Navigate to="/today?tab=kanban" replace />;
  }
  return <Navigate to="/leads?mode=kanban" replace />;
}

function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<RouteLoader />}>
        <Routes>
          {/* Public auth routes */}
          <Route path="/auth/signin" element={<SignIn />} />
          <Route path="/auth/signup" element={<SignUp />} />

          {/* Authenticated shared routes */}
          <Route element={<ProtectedRoute />}>
            <Route element={<AppLayout />}>
              <Route path="/" element={<Navigate to="/today" replace />} />
              <Route path="/today" element={<Today />} />
              <Route path="/pipeline" element={<PipelineRedirect />} />
              <Route path="/team/:repId" element={<SalespersonWorkspace />} />
              <Route path="/workspace/:repId" element={<SalespersonWorkspace />} />
              <Route path="/programs" element={<Programs />} />
              <Route path="/programs/ai-pm" element={<AiPmProgram />} />
              <Route path="/programs/ai-gtm" element={<AiGtmProgram />} />
              <Route path="/programs/ai-fellowship" element={<AiFellowshipProgram />} />
              <Route path="/calendar" element={<FollowUpCalendar />} />
              <Route path="/nurture" element={<Nurture />} />
              <Route path="/whatsapp" element={<WhatsAppInbox />} />
              <Route path="/tasks" element={<Navigate to="/today" replace />} />
              <Route path="/my-day" element={<Navigate to="/today" replace />} />

              {/* Lead management routes (Admin & Lead Manager) */}
              <Route element={<ProtectedRoute requireLeadManager />}>
                <Route path="/inbox" element={<LeadInbox />} />
                <Route path="/leads" element={<AllLeads />} />
              </Route>

              {/* Admin-only operations & system configuration */}
              <Route element={<ProtectedRoute requireAdmin />}>
                <Route path="/import" element={<ImportCenter />} />
                <Route path="/import-history" element={<ImportHistory />} />
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/team" element={<SalesTeam />} />
                <Route path="/rep-activity" element={<RepActivity />} />
                <Route path="/payouts" element={<Payouts />} />
                <Route path="/reports" element={<Analytics />} />
                <Route path="/reports/revenue" element={<Analytics />} />
                <Route path="/reports/lost-reasons" element={<Analytics />} />
                <Route path="/analytics" element={<Analytics />} />
                <Route path="/settings/mentors" element={<Mentors />} />
                <Route path="/mentors" element={<Mentors />} />
                <Route path="/integrations" element={<Integrations />} />
                <Route path="/settings/users" element={<Users />} />
                <Route path="/users" element={<Users />} />
                <Route path="/settings" element={<Settings />} />
              </Route>
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/today" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
