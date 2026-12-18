import { useRef, useState } from 'react';

/** Textarea with @mention autocomplete. Calls onSubmit(text, mentionIds). */
export default function MentionInput({ members, placeholder, onSubmit, autoFocus, disabled }) {
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState([]);
  const [query, setQuery] = useState(null);
  const [hi, setHi] = useState(0);
  const ref = useRef(null);
  const handle = (m) => m.name.replace(/\s+/g, '');
  const matches = query === null ? [] : members.filter((m) => m.name.toLowerCase().includes(query.toLowerCase()) || m.email.toLowerCase().startsWith(query.toLowerCase())).slice(0, 6);

  const onChange = (e) => {
    const v = e.target.value;
    setText(v);
    const upto = v.slice(0, e.target.selectionStart);
    const m = upto.match(/@([\p{L}\p{N}._-]*)$/u);
    setQuery(m ? m[1] : null);
    setHi(0);
  };
  const pick = (m) => {
    const el = ref.current;
    const pos = el.selectionStart;
    const before = text.slice(0, pos).replace(/@([\p{L}\p{N}._-]*)$/u, `@${handle(m)} `);
    const next = before + text.slice(pos);
    setText(next);
    setMentions((x) => [...new Set([...x, m.id])]);
    setQuery(null);
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = before.length; });
  };
  const submit = () => {
    if (!text.trim()) return;
    const ids = mentions.filter((id) => text.includes(`@${handle(members.find((m) => m.id === id) || { name: '' })}`));
    onSubmit(text.trim(), ids);
    setText('');
    setMentions([]);
  };
  const onKey = (e) => {
    if (matches.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setHi((hi + 1) % matches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setHi((hi - 1 + matches.length) % matches.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(matches[hi]); return; }
      if (e.key === 'Escape') { setQuery(null); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  };
  return (
    <div className="mention-input">
      <textarea ref={ref} value={text} onChange={onChange} onKeyDown={onKey} placeholder={placeholder} autoFocus={autoFocus} disabled={disabled} rows={2} />
      {matches.length > 0 && (
        <div className="mention-pop">
          {matches.map((m, i) => (
            <button key={m.id} className={i === hi ? 'hi' : ''} onMouseDown={(e) => { e.preventDefault(); pick(m); }}>
              <span className="avatar xs" style={{ background: m.color || '#64748b' }}>{m.name[0]}</span> {m.name} <span className="muted small">{m.role}</span>
            </button>
          ))}
        </div>
      )}
      <button className="primary sm" onClick={submit} disabled={disabled || !text.trim()}>Send</button>
    </div>
  );
}
