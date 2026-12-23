import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { getMode, type ModeInfo } from "./api.js";

/** null while GET /api/health is still being asked. */
const ModeContext = createContext<ModeInfo | null>(null);

export function ModeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ModeInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getMode().then((info) => {
      if (!cancelled) setMode(info);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return <ModeContext.Provider value={mode}>{children}</ModeContext.Provider>;
}

export function useMode(): ModeInfo | null {
  return useContext(ModeContext);
}
