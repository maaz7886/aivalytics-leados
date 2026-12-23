// src/pages/auth/SignUp.tsx
import { Link } from "react-router-dom";

export default function SignUp() {
  return (
    <div className="flex items-center justify-center min-h-screen bg-[#F7F7F5] px-4">
      <div className="w-full max-w-md p-8 space-y-5 bg-white rounded-xl border border-[#E6E6E3] shadow-sm text-center">
        <div className="inline-flex items-center justify-center px-3 py-1 rounded-full bg-[#EEF0FD] text-[#3B4BDB] text-xs font-semibold">
          Invite-Only Workspace
        </div>
        <h1 className="text-xl font-semibold text-[#1F1F1D]">
          AIValytics LeadOS Access Required
        </h1>
        <p className="text-sm text-[#6B6B66] leading-relaxed">
          Public self-registration is disabled. Accounts are provisioned by an AIValytics Admin via the authorized access roster.
        </p>
        <div className="pt-2">
          <Link
            to="/auth/signin"
            className="inline-flex items-center justify-center w-full px-4 py-2.5 text-sm font-semibold text-white bg-[#3B4BDB] rounded-lg hover:bg-[#2F3DB8] transition-colors"
          >
            Go to Sign In
          </Link>
        </div>
      </div>
    </div>
  );
}
