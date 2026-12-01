'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { supabase } from '../lib/supabase';
import { Avatar, Icon, RoomAvatar, TopBar } from './ui';

const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const PIECE_NAME = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const FILES = 'abcdefgh';
const CHESS_ROOM = { name: 'Chess', is_chess: true };
const TIMES = [null, 60, 300, 600, 900, 1800, 3600];
const PROMO_ORDER = ['q', 'n', 'r', 'b'];

const tcLabel = (s) => (s ? `${s / 60} min` : 'No timer');

function safeChess(fen) {
  try {
    return new Chess(fen);
  } catch {
    return new Chess();
  }
}

const sideToMove = (g) => (g.fen || '').split(' ')[1];
const byRecent = (a, b) => new Date(b.updated_at) - new Date(a.updated_at);

function fmtClock(ms) {
  if (ms == null) return null;
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

function record(st) {
  if (!st) return 'No games yet';
  const total = st.wins + st.losses + st.draws;
  if (!total) return 'No games yet';
  return `${st.wins}W ${st.losses}L ${st.draws}D, ${Math.round((st.wins / total) * 100)}% wins`;
}

/* ---------- The board ---------- */

function Board({
  boardRef,
  chess,
  flipped,
  selected,
  targets,
  lastFrom,
  lastTo,
  checkSquare,
  dragFrom,
  handlers,
  onKeySquare,
}) {
  const rows = chess.board();
  const order = flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const targetSet = new Set(targets.map((t) => t.to));
  return (
    <div className="board" ref={boardRef} role="group" aria-label="Chess board" {...handlers}>
      {order.flatMap((r) =>
        order.map((f) => {
          const sq = FILES[f] + (8 - r);
          const cell = rows[r][f];
          const bottomRow = r === (flipped ? 0 : 7);
          const leftCol = f === (flipped ? 7 : 0);
          return (
            <button
              key={sq}
              type="button"
              className={`sq ${(r + f) % 2 ? 'dark' : 'light'}`}
              // Mouse and touch are handled by the board; this is for keyboard users.
              onClick={(e) => e.detail === 0 && onKeySquare(sq)}
              aria-label={
                cell ? `${sq}, ${cell.color === 'w' ? 'white' : 'black'} ${PIECE_NAME[cell.type]}` : `${sq}, empty`
              }
            >
              {(sq === lastFrom || sq === lastTo) && <span className="ov last" />}
              {selected === sq && <span className="ov sel" />}
              {sq === checkSquare && <span className="ov check" />}
              {cell && (
                <span className={`pc ${cell.color}${dragFrom === sq ? ' lifted' : ''}`}>
                  {GLYPH[cell.type]}
                  {'\uFE0E'}
                </span>
              )}
              {targetSet.has(sq) && <span className={cell ? 'hint ring' : 'hint'} />}
              {bottomRow && <i className="coord file">{FILES[f]}</i>}
              {leftCol && <i className="coord rank">{8 - r}</i>}
            </button>
          );
        })
      )}
    </div>
  );
}

function PlayerBar({ name, id, toMove, online, label, rec, clock, low }) {
  return (
    <div className={toMove ? 'pbar turn' : 'pbar'}>
      <span className="avwrap">
        <Avatar name={name} size={32} />
        {id && <span className={online.has(id) ? 'pdot on' : 'pdot'} />}
      </span>
      <div className="pname">
        <strong>{name}</strong>
        <span className="muted small">
          {label} · {rec}
        </span>
      </div>
      {clock && <span className={`clock${toMove ? ' running' : ''}${low ? ' low' : ''}`}>{clock}</span>}
    </div>
  );
}

/* ---------- Chat for one game (players and spectators) ---------- */

function GameChat({ gameId, user, names }) {
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('chess_chat')
      .select('id, user_id, content, created_at')
      .eq('game_id', gameId)
      .order('id', { ascending: false })
      .limit(60);
    setMsgs((data ?? []).reverse());
  }, [gameId]);

  useEffect(() => {
    load();
    const channel = supabase
      .channel(`chess-chat-${gameId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'chess_chat', filter: `game_id=eq.${gameId}` },
        (payload) =>
          setMsgs((prev) => (prev.some((m) => m.id === payload.new.id) ? prev : [...prev, payload.new].slice(-80)))
      )
      .subscribe();
    const t = setInterval(load, 6000); // backup for the live connection
    return () => {
      supabase.removeChannel(channel);
      clearInterval(t);
    };
  }, [gameId, load]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs.length]);

  async function send(e) {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError('');
    const { error } = await supabase.rpc('chess_say', { gid: gameId, body });
    setBusy(false);
    if (error) {
      setError(error.message);
      return;
    }
    setText('');
    load();
  }

  return (
    <section className="gchat" aria-label="Game chat">
      <h3>Game chat</h3>
      <ul className="gchat-list" ref={listRef}>
        {msgs.length === 0 && <li className="muted small">No messages yet. Say hi to your opponent.</li>}
        {msgs.map((m) => (
          <li key={m.id} className="gmsg">
            <strong>{m.user_id === user.id ? 'You' : names[m.user_id] ?? 'Someone'}</strong> {m.content}
          </li>
        ))}
      </ul>
      {error && <p className="error small" role="alert">{error}</p>}
      <form className="gchat-form" onSubmit={send}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Message everyone watching this game"
          maxLength={300}
          aria-label="Game chat message"
        />
        <button className="primary small-btn" disabled={!text.trim() || busy}>
          Send
        </button>
      </form>
    </section>
  );
}

/* ---------- One game ---------- */

function GameView({ game, names, user, online, stats, offset, onJoin, onCancel, onSync }) {
  const [pending, setPending] = useState(null);
  const [selected, setSelected] = useState(null);
  const [promo, setPromo] = useState(null);
  const [error, setError] = useState('');
  const [flip, setFlip] = useState(false);
  const [drag, setDrag] = useState(null);
  const [, force] = useState(0);
  const movesRef = useRef(null);
  const boardRef = useRef(null);
  const dragRef = useRef(null);
  const claimedRef = useRef(false);
  const checkRef = useRef(null);

  // A fresh position from the server replaces our guess.
  useEffect(() => {
    setPending(null);
    setSelected(null);
    setPromo(null);
    claimedRef.current = false;
  }, [game.fen, game.status]);

  const fen = pending?.fen ?? game.fen;
  const chess = useMemo(() => safeChess(fen), [fen]);
  const turn = chess.turn();
  const myColor = game.white_id === user.id ? 'w' : game.black_id === user.id ? 'b' : null;
  const over = game.status === 'finished' || !!pending?.finished;
  const live = game.status === 'active' && !over;
  const myTurn = live && myColor === turn && !pending;
  const flipped = (myColor === 'b') !== flip;
  const moveCount = (game.moves ?? []).length;

  const targets = useMemo(
    () => (selected && myTurn ? chess.moves({ square: selected, verbose: true }) : []),
    [selected, myTurn, chess]
  );

  const checkSquare = useMemo(() => {
    if (!chess.inCheck()) return null;
    const rows = chess.board();
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const c = rows[r][f];
        if (c && c.type === 'k' && c.color === chess.turn()) return FILES[f] + (8 - r);
      }
    }
    return null;
  }, [chess]);

  const nm = (id) => (id ? names[id] ?? 'Someone' : 'Open seat');
  const whiteName = nm(game.white_id);
  const blackName = nm(game.black_id);

  const lastFrom = pending ? pending.from : game.last_from;
  const lastTo = pending ? pending.to : game.last_to;
  const sans = pending ? [...(game.moves ?? []), pending.san] : game.moves ?? [];

  useEffect(() => {
    const el = movesRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [sans.length]);

  /* ----- Clocks ----- */

  const nowMs = Date.now() + offset;
  const remaining = (color) => {
    if (!game.time_control) return null;
    const base = color === 'w' ? game.white_ms : game.black_ms;
    if (base == null) return null;
    if (pending && color === myColor && pending.myMs != null) return pending.myMs;
    const running = live && !pending && game.clock_at && moveCount > 0 && turn === color;
    return running ? base - (nowMs - new Date(game.clock_at).getTime()) : base;
  };

  // If the side to move is out of time, ask the server to end the game.
  checkRef.current = () => {
    if (!live || pending || !game.time_control || !game.clock_at || moveCount === 0) return;
    if (remaining(turn) <= 0 && !claimedRef.current) {
      claimedRef.current = true;
      supabase.rpc('chess_claim_timeout', { gid: game.id }).then(() => {
        onSync();
        setTimeout(() => {
          claimedRef.current = false;
        }, 3000);
      });
    }
  };
  useEffect(() => {
    if (!game.time_control || !live) return;
    const t = setInterval(() => {
      checkRef.current();
      force((n) => n + 1);
    }, 250);
    return () => clearInterval(t);
  }, [game.time_control, live]);

  let status;
  if (game.status === 'open') status = `Waiting for an opponent… (${tcLabel(game.time_control)})`;
  else if (game.status === 'cancelled') status = 'This challenge was cancelled.';
  else if (over) {
    const res = pending?.finished ? pending.result : game.result;
    const why = pending?.finished ? pending.reason : game.reason;
    status = res === 'draw' ? `Draw (${why})` : `${res === 'white' ? whiteName : blackName} wins (${why})`;
  } else if (myColor) {
    status = myTurn ? 'Your move' : `Waiting for ${turn === 'w' ? whiteName : blackName}…`;
  } else {
    status = `Watching. ${turn === 'w' ? whiteName : blackName} to move.`;
  }

  async function play(from, to, promotion) {
    setSelected(null);
    setPromo(null);
    setError('');
    const c = safeChess(fen);
    let mv;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    let result = null;
    let reason = null;
    const finished = c.isGameOver();
    if (finished) {
      if (c.isCheckmate()) {
        result = myColor === 'w' ? 'white' : 'black';
        reason = 'checkmate';
      } else {
        result = 'draw';
        reason = c.isStalemate()
          ? 'stalemate'
          : c.isInsufficientMaterial()
            ? 'insufficient material'
            : 'fifty-move rule';
      }
    }
    const newFen = c.fen();
    const myMs = game.time_control ? remaining(myColor) : null;
    setPending({ fen: newFen, from, to, san: mv.san, finished, result, reason, myMs });
    const { error } = await supabase.rpc('chess_move', {
      gid: game.id,
      new_fen: newFen,
      move_san: mv.san,
      from_sq: from,
      to_sq: to,
      is_over: finished,
      game_result: result,
      game_reason: reason,
    });
    if (error) setError(error.message);
    // Always re-read the game, so the board matches the server even if the live connection lags.
    await onSync();
    if (error) setPending(null);
  }

  function chooseMove(from, to, hit) {
    if (hit.promotion) setPromo({ from, to });
    else play(from, to);
  }

  // Which square is under a finger or cursor.
  function squareAt(clientX, clientY) {
    const el = boardRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const col = Math.floor(((clientX - r.left) / r.width) * 8);
    const row = Math.floor(((clientY - r.top) / r.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const f = flipped ? 7 - col : col;
    const rankIndex = flipped ? 7 - row : row;
    return FILES[f] + (8 - rankIndex);
  }

  // Tap a piece, then a square. Also used by the keyboard.
  function tap(sq) {
    if (!myTurn || promo) return;
    const hit = targets.find((m) => m.to === sq);
    if (hit) {
      chooseMove(selected, sq, hit);
      return;
    }
    const piece = chess.get(sq);
    if (piece && piece.color === myColor) setSelected(selected === sq ? null : sq);
    else setSelected(null);
  }

  const handlers = {
    onPointerDown(e) {
      if (!myTurn || promo || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const sq = squareAt(e.clientX, e.clientY);
      if (!sq) return;
      const hit = selected ? targets.find((m) => m.to === sq) : null;
      if (hit) {
        e.preventDefault();
        chooseMove(selected, sq, hit);
        return;
      }
      const piece = chess.get(sq);
      if (piece && piece.color === myColor) {
        e.preventDefault();
        dragRef.current = {
          id: e.pointerId,
          from: sq,
          x: e.clientX,
          y: e.clientY,
          moved: false,
          wasSelected: selected === sq,
        };
        setSelected(sq);
        try {
          boardRef.current?.setPointerCapture(e.pointerId);
        } catch {}
      } else {
        setSelected(null);
      }
    },
    onPointerMove(e) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.id) return;
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
      d.moved = true;
      const size = boardRef.current ? boardRef.current.getBoundingClientRect().width / 8 : 48;
      setDrag({ x: e.clientX, y: e.clientY, from: d.from, size });
    },
    onPointerUp(e) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.id) return;
      dragRef.current = null;
      setDrag(null);
      try {
        boardRef.current?.releasePointerCapture(e.pointerId);
      } catch {}
      if (d.moved) {
        const sq = squareAt(e.clientX, e.clientY);
        const hit = sq && chess.moves({ square: d.from, verbose: true }).find((m) => m.to === sq);
        if (hit) chooseMove(d.from, sq, hit);
        // Dropped somewhere illegal: the piece stays selected.
      } else if (d.wasSelected) {
        setSelected(null);
      }
    },
    onPointerCancel() {
      dragRef.current = null;
      setDrag(null);
    },
    onContextMenu(e) {
      e.preventDefault();
    },
  };

  // Escape closes the promotion popup.
  useEffect(() => {
    if (!promo) return;
    const onKey = (e) => e.key === 'Escape' && setPromo(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [promo]);

  async function resign() {
    if (!window.confirm('Resign this game?')) return;
    const { error } = await supabase.rpc('chess_resign', { gid: game.id });
    if (error) setError(error.message);
    onSync();
  }

  const pairs = [];
  for (let i = 0; i < sans.length; i += 2) pairs.push([i / 2 + 1, sans[i], sans[i + 1]]);

  const seat = (color) =>
    color === 'w'
      ? { name: whiteName, id: game.white_id, color: 'w', label: 'White' }
      : { name: blackName, id: game.black_id, color: 'b', label: 'Black' };
  const top = seat(flipped ? 'w' : 'b');
  const bottom = seat(flipped ? 'b' : 'w');
  const barProps = (s) => {
    const ms = remaining(s.color);
    return {
      ...s,
      online,
      rec: record(stats_for(s.id)),
      toMove: live && turn === s.color,
      clock: fmtClock(ms),
      low: live && ms != null && ms < 20000,
    };
  };
  function stats_for(id) {
    return id ? stats[id] : null;
  }

  const isCreator = game.creator_id === user.id;
  const ghostPiece = drag ? chess.get(drag.from) : null;

  // Chess.com-style promotion popup: a column of pieces over the file of the pawn.
  let promoStyle = null;
  let promoFromTop = true;
  if (promo) {
    const col = FILES.indexOf(promo.to[0]);
    const rankIndex = 8 - Number(promo.to[1]);
    const visualCol = flipped ? 7 - col : col;
    const visualRow = flipped ? 7 - rankIndex : rankIndex;
    promoFromTop = visualRow < 4;
    promoStyle = { left: `${visualCol * 12.5}%` };
  }

  return (
    <div className="gamewrap">
      <PlayerBar {...barProps(top)} />

      <div className="boardwrap">
        <Board
          boardRef={boardRef}
          chess={chess}
          flipped={flipped}
          selected={selected}
          targets={targets}
          lastFrom={lastFrom}
          lastTo={lastTo}
          checkSquare={checkSquare}
          dragFrom={drag?.from ?? null}
          handlers={handlers}
          onKeySquare={tap}
        />
        {promo && (
          <>
            <button className="promo-scrim" aria-label="Cancel promotion" onClick={() => setPromo(null)} />
            <div
              className={`promo-col ${promoFromTop ? 'top' : 'bottom'}`}
              style={promoStyle}
              role="group"
              aria-label="Promote the pawn to"
            >
              {PROMO_ORDER.map((p) => (
                <button key={p} type="button" onClick={() => play(promo.from, promo.to, p)}>
                  <span className={`pc ${myColor}`}>
                    {GLYPH[p]}
                    {'\uFE0E'}
                  </span>
                  <span className="sr">{PIECE_NAME[p]}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <PlayerBar {...barProps(bottom)} />

      {drag && ghostPiece && (
        <span
          className={`pc ghost ${ghostPiece.color}`}
          style={{ left: drag.x, top: drag.y, fontSize: drag.size * 0.82 }}
          aria-hidden="true"
        >
          {GLYPH[ghostPiece.type]}
          {'\uFE0E'}
        </span>
      )}

      <p className="statusline" role="status">
        {status}
      </p>
      {error && <p className="error" role="alert">{error}</p>}

      <div className="gamebtns">
        <button className="outline small-btn" onClick={() => setFlip((f) => !f)}>
          Flip board
        </button>
        <button className="outline small-btn" onClick={() => onSync()}>
          Refresh
        </button>
        {game.status === 'open' && !isCreator && (
          <button className="primary small-btn" onClick={() => onJoin(game.id)}>
            Play this game
          </button>
        )}
        {game.status === 'open' && isCreator && (
          <button className="outline small-btn" onClick={() => onCancel(game.id)}>
            Cancel challenge
          </button>
        )}
        {live && myColor && (
          <button className="outline small-btn danger" onClick={resign}>
            <Icon name="flag" size={16} />
            Resign
          </button>
        )}
      </div>

      <ol className="movelist" ref={movesRef} aria-label="Moves">
        {pairs.length === 0 && <li className="muted small">No moves yet.</li>}
        {pairs.map(([n, w, b]) => (
          <li key={n}>
            <b>{n}.</b> {w} {b ?? ''}
          </li>
        ))}
      </ol>

      <GameChat gameId={game.id} user={user} names={names} />
    </div>
  );
}

/* ---------- Lobby ---------- */

function GameRow({ g, names, user, online, onOpen, onJoin, onCancel }) {
  const nm = (id) => (id ? names[id] ?? 'Someone' : 'Open seat');
  const mine = g.white_id === user.id || g.black_id === user.id;
  const myTurn = g.status === 'active' && mine && sideToMove(g) === (g.white_id === user.id ? 'w' : 'b');

  if (g.status === 'open') {
    const creatorName = nm(g.creator_id);
    const side = g.white_id === g.creator_id ? 'White' : 'Black';
    return (
      <li className="grow">
        <span className="avwrap">
          <Avatar name={creatorName} size={36} />
          <span className={online.has(g.creator_id) ? 'pdot on' : 'pdot'} />
        </span>
        <div className="grow-main static">
          <strong>{g.creator_id === user.id ? 'Your challenge' : creatorName}</strong>
          <span className="muted small">
            Plays {side}. {tcLabel(g.time_control)}. Anyone can join.
          </span>
        </div>
        {g.creator_id === user.id ? (
          <button className="outline small-btn" onClick={() => onCancel(g.id)}>
            Cancel
          </button>
        ) : (
          <button className="primary small-btn" onClick={() => onJoin(g.id)}>
            Play
          </button>
        )}
      </li>
    );
  }

  let summary = 'In progress';
  if (g.status === 'finished') {
    summary =
      g.result === 'draw'
        ? `Draw (${g.reason})`
        : `${g.result === 'white' ? nm(g.white_id) : nm(g.black_id)} won (${g.reason})`;
  } else if (g.status === 'active') {
    summary = `${(g.moves ?? []).length} moves, ${tcLabel(g.time_control)}`;
  }

  return (
    <li className="grow">
      <button className="grow-main" onClick={() => onOpen(g.id)}>
        <strong>
          {nm(g.white_id)} vs {nm(g.black_id)}
        </strong>
        <span className="muted small">{summary}</span>
      </button>
      {myTurn && <span className="tag">Your move</span>}
    </li>
  );
}

export default function ChessRoom({ user, online, dot, onMenu, onSettings, viewRef, focusId, onFocusDone }) {
  const [games, setGames] = useState([]);
  const [names, setNames] = useState({});
  const [stats, setStats] = useState({});
  const [offset, setOffset] = useState(0);
  const [openId, setOpenId] = useState(null);
  const [choosing, setChoosing] = useState(false);
  const [seconds, setSeconds] = useState(null);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);

  const loadGames = useCallback(async () => {
    const { data, error } = await supabase
      .from('chess_games')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(60);
    if (error) setError(error.message);
    else setGames(data ?? []);
    setLoaded(true);
  }, []);

  const refreshGame = useCallback(async (id) => {
    const { data } = await supabase.from('chess_games').select('*').eq('id', id).maybeSingle();
    if (data) setGames((prev) => [data, ...prev.filter((g) => g.id !== data.id)].sort(byRecent));
  }, []);

  const loadNames = useCallback(async () => {
    const { data } = await supabase.from('profiles').select('id, username');
    setNames(Object.fromEntries((data ?? []).map((p) => [p.id, p.username])));
  }, []);

  const loadStats = useCallback(async () => {
    const { data } = await supabase.from('chess_stats').select('*');
    setStats(Object.fromEntries((data ?? []).map((s) => [s.user_id, s])));
  }, []);

  useEffect(() => {
    loadGames();
    loadNames();
    loadStats();
    // How far the server's clock is from this device's clock, for fair timers.
    const t0 = Date.now();
    supabase.rpc('server_time').then(({ data }) => {
      if (data) setOffset(new Date(data).getTime() - (t0 + Date.now()) / 2);
    });
    const channel = supabase
      .channel('chess-games')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chess_games' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          setGames((prev) => prev.filter((g) => g.id !== payload.old.id));
          return;
        }
        const row = payload.new;
        setGames((prev) => [row, ...prev.filter((g) => g.id !== row.id)].sort(byRecent));
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadGames, loadNames, loadStats]);

  // Refresh the win rates when a game finishes.
  const finishedCount = games.filter((g) => g.status === 'finished').length;
  useEffect(() => {
    loadStats();
  }, [finishedCount, loadStats]);

  // Tell the rest of the app which game is on screen (so it does not notify about it).
  useEffect(() => {
    if (viewRef) viewRef.current = openId;
    return () => {
      if (viewRef) viewRef.current = null;
    };
  }, [openId, viewRef]);

  // Opened from a notification.
  useEffect(() => {
    if (focusId) {
      setOpenId(focusId);
      onFocusDone?.();
    }
  }, [focusId, onFocusDone]);

  // While a game is open, check it every few seconds as a backup for the live connection.
  useEffect(() => {
    if (!openId) return;
    const t = setInterval(() => refreshGame(openId), 4000);
    return () => clearInterval(t);
  }, [openId, refreshGame]);

  // Coming back to the tab (common on iPad): catch up straight away.
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) return;
      loadGames();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [loadGames]);

  // Someone new showed up in a game: fetch the names again.
  useEffect(() => {
    const unknown = games.some((g) => [g.white_id, g.black_id, g.creator_id].some((id) => id && !names[id]));
    if (unknown) loadNames();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [games.length]);

  async function create(color) {
    setChoosing(false);
    setError('');
    const { data, error } = await supabase.rpc('chess_create', { color, seconds });
    if (error) {
      setError(error.message);
      return;
    }
    await loadGames();
    setOpenId(data);
  }

  async function join(id) {
    setError('');
    const { error } = await supabase.rpc('chess_join', { gid: id });
    if (error) {
      setError(error.message);
      loadGames();
      return;
    }
    await loadGames();
    setOpenId(id);
  }

  async function cancel(id) {
    setError('');
    const { error } = await supabase.rpc('chess_cancel', { gid: id });
    if (error) setError(error.message);
    else if (openId === id) setOpenId(null);
    loadGames();
  }

  const mine = (g) => g.white_id === user.id || g.black_id === user.id;
  const openGames = games.filter((g) => g.status === 'open');
  const yours = games.filter((g) => g.status === 'active' && mine(g));
  const others = games.filter((g) => g.status === 'active' && !mine(g));
  const done = games.filter((g) => g.status === 'finished').slice(0, 8);
  const openGame = openId ? games.find((g) => g.id === openId) : null;

  const board = useMemo(
    () =>
      Object.values(stats)
        .map((s) => ({ ...s, total: s.wins + s.losses + s.draws }))
        .filter((s) => s.total > 0)
        .sort((a, b) => b.wins / b.total - a.wins / a.total || b.total - a.total)
        .slice(0, 10),
    [stats]
  );

  const rowProps = { names, user, online, onOpen: setOpenId, onJoin: join, onCancel: cancel };

  return (
    <div className="room-view chess">
      <TopBar
        onMenu={onMenu}
        onSettings={onSettings}
        dot={dot}
        avatar={<RoomAvatar room={CHESS_ROOM} size={36} />}
        title="Chess"
        subtitle={`${openGames.length} open challenge${openGames.length === 1 ? '' : 's'}`}
      >
        {openId && (
          <button className="iconbtn" onClick={() => setOpenId(null)} aria-label="Back to the lobby">
            <Icon name="arrowLeft" />
          </button>
        )}
      </TopBar>

      <div className="chess-body">
        {error && <p className="error bar" role="alert">{error}</p>}

        {openId ? (
          openGame ? (
            <GameView
              key={openGame.id}
              game={openGame}
              names={names}
              user={user}
              online={online}
              stats={stats}
              offset={offset}
              onJoin={join}
              onCancel={cancel}
              onSync={() => refreshGame(openGame.id)}
            />
          ) : (
            <p className="empty">{loaded ? 'That game is gone.' : 'Loading game…'}</p>
          )
        ) : (
          <>
            <div className="lobby-actions">
              {!choosing ? (
                <button className="primary" onClick={() => setChoosing(true)}>
                  New game
                </button>
              ) : (
                <div className="newgame">
                  <strong>Time per player</strong>
                  <div className="timechips" role="group" aria-label="Time per player">
                    {TIMES.map((t) => (
                      <button key={String(t)} type="button" aria-pressed={seconds === t} onClick={() => setSeconds(t)}>
                        {tcLabel(t)}
                      </button>
                    ))}
                  </div>
                  <div className="choose" role="group" aria-label="Play as">
                    <span>Play as</span>
                    <button className="outline small-btn" onClick={() => create('white')}>
                      White
                    </button>
                    <button className="outline small-btn" onClick={() => create('black')}>
                      Black
                    </button>
                    <button className="outline small-btn" onClick={() => create('random')}>
                      Random
                    </button>
                    <button className="link" onClick={() => setChoosing(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              <p className="hint-text">
                Start a game and anyone in the chat can accept it. Your record: {record(stats[user.id])}.
              </p>
            </div>

            {!loaded && <p className="empty">Loading…</p>}

            <section className="sect">
              <h3>Open challenges</h3>
              <ul className="glist">
                {openGames.length === 0 && <li className="muted small">No open challenges right now.</li>}
                {openGames.map((g) => (
                  <GameRow key={g.id} g={g} {...rowProps} />
                ))}
              </ul>
            </section>

            {yours.length > 0 && (
              <section className="sect">
                <h3>Your games</h3>
                <ul className="glist">
                  {yours.map((g) => (
                    <GameRow key={g.id} g={g} {...rowProps} />
                  ))}
                </ul>
              </section>
            )}

            {others.length > 0 && (
              <section className="sect">
                <h3>Watch a game</h3>
                <ul className="glist">
                  {others.map((g) => (
                    <GameRow key={g.id} g={g} {...rowProps} />
                  ))}
                </ul>
              </section>
            )}

            {board.length > 0 && (
              <section className="sect">
                <h3>Leaderboard</h3>
                <ol className="lb">
                  {board.map((s, i) => (
                    <li key={s.user_id}>
                      <span className="rank">{i + 1}</span>
                      <Avatar name={names[s.user_id] ?? '?'} size={28} />
                      <span className="lb-name">{names[s.user_id] ?? 'Someone'}</span>
                      <span className="muted small">
                        {s.wins}W {s.losses}L {s.draws}D
                      </span>
                      <span className="pct">{Math.round((s.wins / s.total) * 100)}%</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {done.length > 0 && (
              <section className="sect">
                <h3>Recently finished</h3>
                <ul className="glist">
                  {done.map((g) => (
                    <GameRow key={g.id} g={g} {...rowProps} />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
