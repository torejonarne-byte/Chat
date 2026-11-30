'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { Icon } from './ui';

const SLOW = [
  { v: 0, l: 'Off' },
  { v: 2, l: '2 seconds' },
  { v: 5, l: '5 seconds' },
  { v: 10, l: '10 seconds' },
  { v: 30, l: '30 seconds' },
  { v: 60, l: '1 minute' },
  { v: 300, l: '5 minutes' },
];
const TIMEOUTS = [
  { v: 5, l: '5 minutes' },
  { v: 60, l: '1 hour' },
  { v: 1440, l: '1 day' },
  { v: 10080, l: '1 week' },
];
const slowLabel = (s) => SLOW.find((x) => x.v === s)?.l ?? `${s} seconds`;
const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });

function TimeoutSelect({ label, onPick }) {
  return (
    <select className="asel" value="" aria-label={label} onChange={(e) => onPick(Number(e.target.value))}>
      <option value="" disabled>
        Timeout…
      </option>
      {TIMEOUTS.map((t) => (
        <option key={t.v} value={t.v}>
          {t.l}
        </option>
      ))}
    </select>
  );
}

export default function AdminPanel({ me, online, onClose }) {
  const [tab, setTab] = useState('chats');
  const [roomId, setRoomId] = useState(null);

  return (
    <div className="admin-wrap" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="admin" role="dialog" aria-modal="true" aria-labelledby="admin-title">
        <header className="admin-head">
          {roomId ? (
            <button className="iconbtn" onClick={() => setRoomId(null)} aria-label="Back to all chats">
              <Icon name="arrowLeft" />
            </button>
          ) : (
            <span className="admin-badge">
              <Icon name="shield" />
            </span>
          )}
          <h2 id="admin-title">Dev panel</h2>
          <button className="iconbtn" onClick={onClose} aria-label="Close dev panel">
            <Icon name="close" />
          </button>
        </header>

        {!roomId && (
          <div className="admin-tabs" role="group" aria-label="Sections">
            <button aria-pressed={tab === 'chats'} onClick={() => setTab('chats')}>
              All chats
            </button>
            <button aria-pressed={tab === 'users'} onClick={() => setTab('users')}>
              Users
            </button>
          </div>
        )}

        <div className="admin-body">
          {roomId ? (
            <RoomInspector id={roomId} me={me} online={online} />
          ) : tab === 'chats' ? (
            <ChatsTab onOpen={setRoomId} />
          ) : (
            <UsersTab me={me} online={online} />
          )}
        </div>
      </div>
    </div>
  );
}

function ChatsTab({ onOpen }) {
  const [rooms, setRooms] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    supabase
      .from('rooms')
      .select('id, name, is_general, slowmode_seconds, room_members(count)')
      .order('name')
      .then(({ data, error }) => {
        if (error) setError(error.message);
        else setRooms(data);
      });
  }, []);

  if (error) return <p className="error bar">{error}</p>;
  if (!rooms) return <p className="empty">Loading…</p>;
  return (
    <ul className="alist">
      {rooms.map((r) => (
        <li key={r.id}>
          <button className="arow clickable" onClick={() => onOpen(r.id)}>
            <span className="atitle">{r.name}</span>
            <span className="muted small">
              {r.room_members?.[0]?.count ?? 0} members
              {r.slowmode_seconds > 0 ? `, slowmode ${slowLabel(r.slowmode_seconds)}` : ''}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function UsersTab({ me, online }) {
  const [users, setUsers] = useState(null);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    const [p, t] = await Promise.all([
      supabase.from('profiles').select('id, username').order('username'),
      supabase.from('user_timeouts').select('user_id, until'),
    ]);
    const active = new Map(
      (t.data ?? []).filter((x) => new Date(x.until) > new Date()).map((x) => [x.user_id, x.until])
    );
    setUsers((p.data ?? []).map((u) => ({ ...u, until: active.get(u.id) })));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function timeout(uid, minutes) {
    const { error } = await supabase.rpc('admin_timeout', { uid, minutes });
    setNote(error ? `Failed: ${error.message}` : minutes > 0 ? 'Timeout applied.' : 'Timeout cleared.');
    if (!error) load();
  }

  if (!users) return <p className="empty">Loading…</p>;
  return (
    <>
      {note && <p className="notice bar" role="status">{note}</p>}
      <ul className="alist">
        {users.map((u) => (
          <li key={u.id} className="arow">
            <span className={online.has(u.id) ? 'pdot inline on' : 'pdot inline'} />
            <div className="atitle">
              <strong>{u.username}</strong>
              {u.until && <span className="muted small"> timed out until {when(u.until)}</span>}
            </div>
            {u.id === me ? (
              <span className="muted small">You</span>
            ) : (
              <>
                <TimeoutSelect label={`Timeout ${u.username}`} onPick={(m) => timeout(u.id, m)} />
                {u.until && (
                  <button className="outline small-btn" onClick={() => timeout(u.id, 0)}>
                    Clear
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function RoomInspector({ id, me, online }) {
  const [room, setRoom] = useState(null);
  const [members, setMembers] = useState([]);
  const [messages, setMessages] = useState([]);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    const [r, m, msgs] = await Promise.all([
      supabase.from('rooms').select('id, name, is_general, slowmode_seconds').eq('id', id).single(),
      supabase.from('room_members').select('user_id, profiles(username)').eq('room_id', id),
      supabase
        .from('messages')
        .select('id, content, created_at, user_id, attachment_url, attachment_name, attachment_kind, profiles(username)')
        .eq('room_id', id)
        .order('id', { ascending: false })
        .limit(100),
    ]);
    setRoom(r.data);
    setMembers(m.data ?? []);
    setMessages((msgs.data ?? []).reverse());
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  async function run(promise, okText) {
    const { error } = await promise;
    setNote(error ? `Failed: ${error.message}` : okText);
    if (!error) load();
  }

  const setSlow = (v) => run(supabase.rpc('admin_slowmode', { rid: id, secs: Number(v) }), 'Slowmode updated.');
  const timeout = (uid, minutes) => run(supabase.rpc('admin_timeout', { uid, minutes }), 'Timeout applied.');
  const kick = (uid, name) => {
    if (window.confirm(`Remove ${name} from ${room.name}?`)) {
      run(supabase.rpc('admin_kick', { rid: id, uid }), `${name} was removed.`);
    }
  };
  const removeMsg = (mid) => {
    if (window.confirm('Delete this message for everyone?')) {
      run(supabase.rpc('admin_delete_message', { mid }), 'Message deleted.');
    }
  };

  if (!room) return <p className="empty">Loading…</p>;

  return (
    <>
      <section className="asection">
        <h3>{room.name}</h3>
        <p className="muted small">You can see every message here, including private chats.</p>
        {note && <p className="notice" role="status">{note}</p>}
        <label>
          Slowmode
          <select className="asel" value={room.slowmode_seconds} onChange={(e) => setSlow(e.target.value)}>
            {SLOW.map((s) => (
              <option key={s.v} value={s.v}>
                {s.l}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="asection">
        <h3>Members ({members.length})</h3>
        <ul className="alist">
          {members.map((m) => {
            const name = m.profiles?.username ?? 'unknown';
            return (
              <li key={m.user_id} className="arow">
                <span className={online.has(m.user_id) ? 'pdot inline on' : 'pdot inline'} />
                <span className="atitle">{name}</span>
                {m.user_id === me ? (
                  <span className="muted small">You</span>
                ) : (
                  <>
                    <TimeoutSelect label={`Timeout ${name}`} onPick={(mins) => timeout(m.user_id, mins)} />
                    <button className="outline small-btn danger" onClick={() => kick(m.user_id, name)}>
                      Kick
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="asection">
        <h3>Recent messages</h3>
        {messages.length === 0 && <p className="muted small">No messages yet.</p>}
        <ol className="amsgs">
          {messages.map((x) => (
            <li key={x.id} className="amsg">
              <div>
                <strong>{x.profiles?.username ?? 'unknown'}</strong>{' '}
                <span className="muted small">{when(x.created_at)}</span>
                {x.content && <p>{x.content}</p>}
                {x.attachment_url && (
                  <a href={x.attachment_url} target="_blank" rel="noreferrer">
                    {x.attachment_kind === 'gif' ? 'GIF' : x.attachment_name || 'Attachment'}
                  </a>
                )}
              </div>
              <button className="iconbtn" onClick={() => removeMsg(x.id)} aria-label="Delete message">
                <Icon name="trash" size={18} />
              </button>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
