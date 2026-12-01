'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { supabase } from '../lib/supabase';
import { Avatar, Icon, RoomAvatar, TopBar } from './ui';

const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const PIECE_NAME = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const FILES = 'abcdefgh';
const CHESS_ROOM = { name: 'Chess', is_chess: true };

function safeChess(fen) {
  try {
    return new Chess(fen);
  } catch {
    return new Chess();
  }
}

const sideToMove = (g) => (g.fen || '').split(' ')[1];
const byRecent = (a, b) => new Date(b.updated_at) - new Date(a.updated_at);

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

function PlayerBar({ name, id, toMove, online, label }) {
  return (
    <div className={toMove ? 'pbar turn' : 'pbar'}>
      <span className="avwrap">
        <Avatar name={name} size={32} />
        {id && <span className={online.has(id) ? 'pdot on' : 'pdot'} />}
      </span>
      <div className="pname">
        <strong>{name}</strong>
        <span className="muted small">{label}</span>
      </div>
      {toMove && <span className="tag">To move</span>}
    </div>
  );
}

/* ---------- One game ---------- */

function GameView({ game, names, user, online, onJoin, onCancel, onSync }) {
  const [pending, setPending] = useState(null);
  const [selected, setSelected] = useState(null);
  const [promo, setPromo] = useState(null);
  const [error, setError] = useState('');
  const [flip, setFlip] = useState(false);
  const [drag, setDrag] = useState(null);
  const movesRef = useRef(null);
  const boardRef = useRef(null);
  const dragRef = useRef(null);

  // A fresh position from the server replaces our guess.
  useEffect(() => {
    setPending(null);
    setSelected(null);
    setPromo(null);
  }, [game.fen, game.status]);

  const fen = pending?.fen ?? game.fen;
  const chess = useMemo(() => safeChess(fen), [fen]);
  const turn = chess.turn();
  const myColor = game.white_id === user.id ? 'w' : game.black_id === user.id ? 'b' : null;
  const over = game.status === 'finished' || !!pending?.finished;
  const live = game.status === 'active' && !over;
  const myTurn = live && myColor === turn && !pending;
  const flipped = (myColor === 'b') !== flip;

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

  let status;
  if (game.status === 'open') status = 'Waiting for an opponent…';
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
    setPending({ fen: newFen, from, to, san: mv.san, finished, result, reason });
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
    if (!myTurn) return;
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
      if (!myTurn || (e.pointerType === 'mouse' && e.button !== 0)) return;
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

  async function resign() {
    if (!window.confirm('Resign this game?')) return;
    const { error } = await supabase.rpc('chess_resign', { gid: game.id });
    if (error) setError(error.message);
    onSync();
  }

  const pairs = [];
  for (let i = 0; i < sans.length; i += 2) pairs.push([i / 2 + 1, sans[i], sans[i + 1]]);

  const topIsWhite = flipped;
  const top = topIsWhite
    ? { name: whiteName, id: game.white_id, color: 'w', label: 'White' }
    : { name: blackName, id: game.black_id, color: 'b', label: 'Black' };
  const bottom = topIsWhite
    ? { name: blackName, id: game.black_id, color: 'b', label: 'Black' }
    : { name: whiteName, id: game.white_id, color: 'w', label: 'White' };
  const isCreator = game.creator_id === user.id;
  const ghostPiece = drag ? chess.get(drag.from) : null;

  return (
    <div className="gamewrap">
      <PlayerBar {...top} online={online} toMove={live && turn === top.color} />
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
      <PlayerBar {...bottom} online={online} toMove={live && turn === bottom.color} />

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

      {promo && (
        <div className="promo" role="group" aria-label="Promote the pawn to">
          {['q', 'r', 'b', 'n'].map((p) => (
            <button key={p} type="button" onClick={() => play(promo.from, promo.to, p)}>
              <span className={`pc ${myColor}`}>
                {GLYPH[p]}
                {'\uFE0E'}
              </span>
              <span className="sr">{PIECE_NAME[p]}</span>
            </button>
          ))}
          <button type="button" className="outline small-btn" onClick={() => setPromo(null)}>
            Cancel
          </button>
        </div>
      )}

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
          <span className="muted small">Wants to play as {side}. Anyone can join.</span>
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
    summary = `${(g.moves ?? []).length} moves`;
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

export default function ChessRoom({ user, online, dot, onMenu, onSettings }) {
  const [games, setGames] = useState([]);
  const [names, setNames] = useState({});
  const [openId, setOpenId] = useState(null);
  const [choosing, setChoosing] = useState(false);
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

  useEffect(() => {
    loadGames();
    loadNames();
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
  }, [loadGames, loadNames]);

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
    const { data, error } = await supabase.rpc('chess_create', { color });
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
              )}
              <p className="hint-text">
                Start a game and anyone in the chat can accept it. There is no clock, so you can play whenever.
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
