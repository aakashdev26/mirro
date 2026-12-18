// Small inline SVG icon set (stroke icons, 24x24 grid) — no icon font / extra request.
const P = {
  select: 'M5 3l6.5 17 2.4-7.1L21 10.5z',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V12 M11 11.5V4a1.5 1.5 0 0 1 3 0v7.5 M14 11.5V5.5a1.5 1.5 0 0 1 3 0V13 M17 10a1.5 1.5 0 0 1 3 0v4.5A7.5 7.5 0 0 1 12.5 22h-1a7 7 0 0 1-5.2-2.3L3.3 16.4a1.6 1.6 0 0 1 2.3-2.2L8 16.5',
  sticky: 'M4 4h16v10l-6 6H4z M14 20v-6h6',
  rect: 'M3.5 5.5h17v13h-17z',
  ellipse: 'M21 12c0 3.9-4 7-9 7s-9-3.1-9-7 4-7 9-7 9 3.1 9 7z',
  text: 'M5 7V4.5h14V7 M12 4.5v15 M9 19.5h6',
  connector: 'M5 19L18 6 M10 6h8v8',
  frame: 'M7 3v18 M17 3v18 M3 7h18 M3 17h18',
  pencil: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z M14.5 5.5l3 3',
  eraser: 'M8.5 20.5H20 M4.6 14.6l8.8-8.8a2 2 0 0 1 2.8 0l2.9 2.9a2 2 0 0 1 0 2.8l-7.9 7.9a2 2 0 0 1-1.4.6H8.4a2 2 0 0 1-1.4-.6l-2.4-2.4a2 2 0 0 1 0-2.4z M9.5 9.5l5 5',
  undo: 'M9 14L4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 0 11H12',
  redo: 'M15 14l5-5-5-5 M20 9H9.5a5.5 5.5 0 0 0 0 11H12',
  plus: 'M12 5v14 M5 12h14',
  minus: 'M5 12h14',
  fit: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5',
  sparkles: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
  comment: 'M20.5 12a8.5 8.5 0 0 1-12.3 7.6L3.5 21l1.4-4.7A8.5 8.5 0 1 1 20.5 12z',
  history: 'M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5 M3.5 3.5v5h5 M12 7.5V12l3 2',
  download: 'M12 3.5v11 M7.5 10.5L12 15l4.5-4.5 M4.5 20.5h15',
  bell: 'M6 9a6 6 0 0 1 12 0c0 6.5 2.5 8.5 2.5 8.5h-17S6 15.5 6 9z M10.2 20.5a2 2 0 0 0 3.6 0',
  share: 'M15.5 20v-1.5a4 4 0 0 0-4-4h-5a4 4 0 0 0-4 4V20 M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M19 8v6 M22 11h-6',
  map: 'M3 6.5l6-3 6 3 6-3v14l-6 3-6-3-6 3z M9 3.5v14 M15 6.5v14',
  help: 'M12 21.5a9.5 9.5 0 1 0 0-19 9.5 9.5 0 0 0 0 19z M9.3 9.2a2.8 2.8 0 0 1 5.4.9c0 1.9-2.7 2.6-2.7 2.6 M12 16.8h.01',
  trash: 'M4 6.5h16 M9 6.5V4.5h6v2 M18.5 6.5l-1 13.5h-11l-1-13.5 M10 10.5v6 M14 10.5v6',
  copy: 'M9 9h11v11H9z M5 15H4V4h11v1',
  front: 'M12 19V5 M6 11l6-6 6 6',
  back: 'M12 5v14 M18 13l-6 6-6-6',
  edit: 'M12 20h8.5 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M18.5 11a6.5 6.5 0 0 1-13 0 M12 17.5V21',
  chevron: 'M15 18l-6-6 6-6',
  template: 'M3.5 3.5h17v17h-17z M3.5 9h17 M9 20.5V9',
  x: 'M6 6l12 12 M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  lock: 'M6 11h12v9.5H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3',
};

export default function Icon({ name, size = 18, stroke = 1.8, className, style }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round" className={className} style={style} aria-hidden="true">
      <path d={P[name] || P.help} />
    </svg>
  );
}
