import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { View } from "../shared/model";

export interface PieceArrival {
  id: string;
  started: number;
}

export function useTableFeedback(view: View, syncKey: number) {
  const [piece, setPiece] = useState<PieceArrival>();
  const [landed, setLanded] = useState<{ id: string; syncKey: number }>();
  const previous = useRef({ view, syncKey });
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = { view, syncKey };
    if (prior.syncKey !== syncKey || prior.view.gameId !== view.gameId) {
      setPiece(undefined);
      setLanded(undefined);
      return;
    }
    const id = view.event?.pieceId;
    if (!document.hidden && id && (prior.view.roads[id] !== view.roads[id] ||
        prior.view.buildings[id]?.kind !== view.buildings[id]?.kind)) {
      setPiece({ id, started: performance.now() });
    }
  }, [view, syncKey]);
  useEffect(() => {
    if (!piece) return;
    const timer = window.setTimeout(() => setPiece(undefined), 500);
    return () => clearTimeout(timer);
  }, [piece]);
  useEffect(() => {
    if (!landed) return;
    const timer = window.setTimeout(() => setLanded(undefined), 1500);
    return () => clearTimeout(timer);
  }, [landed]);
  const production = landed && landed.syncKey === syncKey && landed.id === view.roll?.id ? view.roll.production : undefined;
  return { piece, production, onLanded: (id: string) => setLanded({ id, syncKey }) };
}
