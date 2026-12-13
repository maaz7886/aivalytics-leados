// src/components/ui/SidePanel.tsx
import React, { useEffect } from 'react';

interface SidePanelProps {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  width?: number; // optional fixed max width in px; defaults to 50% of screen on desktop
}

export const SidePanel: React.FC<SidePanelProps> = ({
  isOpen,
  onClose,
  children,
  width
}) => {
  // Esc key closes panel
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <>
      {/* Mobile only backdrop for full-screen feel; desktop has NO backdrop so grid is visible & interactive */}
      <div
        className="md:hidden fixed inset-0 z-40 bg-black/20"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Side Panel Drawer */}
      <aside
        role="dialog"
        aria-modal="true"
        style={width ? { maxWidth: width } : undefined}
        className={`fixed top-0 right-0 z-50 h-full w-full ${
          width ? 'md:w-full' : 'md:w-1/2 md:min-w-[540px] md:max-w-[960px]'
        } bg-white border-l border-[#E6E6E3] shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200`}
      >
        {children}
      </aside>
    </>
  );
};

