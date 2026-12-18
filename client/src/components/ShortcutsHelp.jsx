const ROWS = [
  ['V', 'Select'], ['H / hold Space', 'Pan'], ['S', 'Sticky note'], ['R / O', 'Rectangle / Ellipse'], ['T', 'Text'], ['C', 'Connector (drag shape → shape)'],
  ['F', 'Frame'], ['P', 'Pencil (freehand)'], ['E', 'Eraser (ink)'], ['Double-click', 'New sticky / edit text'], ['Enter', 'Edit selected'],
  ['Del / Backspace', 'Delete'], ['⌘/Ctrl + Z', 'Undo (yours + your AI ops)'], ['⌘/Ctrl + Shift + Z', 'Redo'], ['⌘/Ctrl + D', 'Duplicate'],
  ['⌘/Ctrl + C / V', 'Copy / paste'], ['⌘/Ctrl + A', 'Select all'], ['Arrows (+Shift)', 'Nudge 1px (10px)'], ['Shift + 1 / 2', 'Fit board / selection'],
  ['⌘/Ctrl + wheel, pinch', 'Zoom'], ['Wheel / trackpad', 'Pan'], ['Shift + drag corner', 'Keep aspect ratio'], ['?', 'This help'],
];
export default function ShortcutsHelp({ onClose }) {
  return (
    <div className="modal-back" onPointerDown={onClose}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="row between"><b>Keyboard shortcuts</b><button className="link" onClick={onClose}>Close</button></div>
        <div className="shortcuts">
          {ROWS.map(([k, d]) => <div key={k} className="sc-row"><kbd>{k}</kbd><span>{d}</span></div>)}
        </div>
      </div>
    </div>
  );
}
