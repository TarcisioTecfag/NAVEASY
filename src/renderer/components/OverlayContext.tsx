import React, { createContext, useContext } from 'react';

export type OverlayChangeFn = (overlayId: string, open: boolean) => void;

const OverlayContext = createContext<OverlayChangeFn | null>(null);

export const OverlayProvider: React.FC<{
  onOverlayChange: OverlayChangeFn;
  children: React.ReactNode;
}> = ({ onOverlayChange, children }) => (
  <OverlayContext.Provider value={onOverlayChange}>
    {children}
  </OverlayContext.Provider>
);

export function useOverlayContext(): OverlayChangeFn | null {
  return useContext(OverlayContext);
}
