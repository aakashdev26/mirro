import { useEffect, useState } from 'react';

/** Re-render the calling component (only) when the engine emits `evt`. */
export function useEngineEvent(engine, evt) {
  const [tick, setTick] = useState(0);
  useEffect(() => engine?.subscribe(evt, () => setTick((t) => t + 1)), [engine, evt]);
  return tick;
}

/** Current camera; re-renders the caller (not the whole page) while panning/zooming. */
export function useCamera(engine) {
  const [cam, setCam] = useState(() => (engine ? { ...engine.cam } : { x: 0, y: 0, zoom: 1 }));
  useEffect(() => {
    if (!engine) return undefined;
    setCam({ ...engine.cam });
    return engine.subscribe('camera', (c) => setCam({ ...c }));
  }, [engine]);
  return cam;
}
