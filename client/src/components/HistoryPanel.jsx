import { useEffect, useState } from 'react';
import { api, timeAgo } from '../api.js';
import { renderToCanvas } from '../board/export.js';

export default function HistoryPanel({ boardId, canEditBoard, toast }) {
  const [versions, setVersions] = useState([]);
  const [name, setName] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => api(`/boards/${boardId}/versions`).then((d) => setVersions(d.versions)).catch((e) => toast(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [boardId]);

  const save = async () => {
    setBusy(true);
    try { await api(`/boards/${boardId}/versions`, { method: 'POST', body: { name: name || undefined } }); setName(''); load(); toast('Version saved'); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const show = async (v) => {
    const d = await api(`/boards/${boardId}/versions/${v.id}/objects`);
    const map = new Map(d.objects.map((o) => [o.id, o]));
    const sorted = d.objects.sort((a, b) => a.z - b.z);
    setPreview({ v, url: renderToCanvas(sorted, (id) => map.get(id), 1200).toDataURL(), count: d.objects.length });
  };
  const restore = async (v) => {
    if (!confirm(`Restore "${v.name}"? Current state is saved as a version first, and everyone sees the change live.`)) return;
    setBusy(true);
    try { const r = await api(`/boards/${boardId}/versions/${v.id}/restore`, { method: 'POST' }); toast(`Restored (${r.objectCount} objects)`); load(); setPreview(null); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="panel-body">
      {canEditBoard && (
        <div className="row gap">
          <input placeholder="Version name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="primary sm" onClick={save} disabled={busy}>Save</button>
        </div>
      )}
      <div className="muted small">Auto-saves are created as the board is compacted (at most every 10 min of activity).</div>
      {preview && (
        <div className="preview">
          <img src={preview.url} alt="version preview" />
          <div className="row between"><span className="small">{preview.v.name} · {preview.count} objects</span><button className="link" onClick={() => setPreview(null)}>close</button></div>
        </div>
      )}
      {versions.map((v) => (
        <div key={v.id} className="version">
          <div>
            <b>{v.name}</b> {v.auto && <span className="tag">auto</span>}
            <div className="muted small">{timeAgo(v.createdAt)} · {v.createdByName} · {v.objectCount} objects</div>
          </div>
          <div className="row gap">
            <button className="ghost sm" onClick={() => show(v)}>Preview</button>
            {canEditBoard && <button className="secondary sm" disabled={busy} onClick={() => restore(v)}>Restore</button>}
          </div>
        </div>
      ))}
      {versions.length === 0 && <div className="muted pad">No versions yet.</div>}
    </div>
  );
}
