import { useState, useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { motion, AnimatePresence } from 'motion/react';

// --- Types ---
interface Player {
  id: string;
  name: string;
  isAlive: boolean;
  isProtected: boolean;
  hand: number[];
  playedCards: number[];
  tokens: number;
  isBot: boolean;
  pendingChancellor?: number[] | null;
}

interface GameState {
  roomId: string;
  status: 'waiting' | 'playing' | 'game_over' | 'waiting_for_next_round';
  players: Player[];
  currentTurnPlayerId: string | null;
  deckCount: number;
  publicCards: number[];
  winner: string | null;
  winReason?: string | null;
  readyPlayers?: string[];
  logs: string[];
  maxPlayers: number;
}

interface ActionInfo {
  playerName: string;
  cardId: number;
  targetName?: string;
  guessCardId?: number;
}

// Initialize socket connection
// In development, it connects to the same host/port.
const socket: Socket = io();

const getCardName = (card: number) => {
  const names: Record<number, string> = {
    9: '九公主',
    8: '楊貴妃',
    7: '唐皇',
    6: '宰相',
    5: '親王',
    4: '貼身宮女',
    3: '兵部尚書',
    2: '欽天監',
    1: '金吾衛',
    0: '宮廷密探'
  };
  return names[card] || '';
};

const handleImageError = (e: React.SyntheticEvent<HTMLImageElement, Event>) => {
  e.currentTarget.style.display = 'none';
  if (e.currentTarget.nextElementSibling) {
    e.currentTarget.nextElementSibling.classList.remove('hidden');
  }
};

export default function App() {
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [playerName, setPlayerName] = useState('');
  const [roomCodeInput, setRoomCodeInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedMaxPlayers, setSelectedMaxPlayers] = useState(4);
  const [privateMsg, setPrivateMsg] = useState<any>(null);
  const [playingCard, setPlayingCard] = useState<number | null>(null);
  const [showTargetModal, setShowTargetModal] = useState(false);
  const [selectedTargetId, setSelectedTargetId] = useState<string>('');
  const [selectedGuess, setSelectedGuess] = useState<number | ''>('');
  const [showIntro, setShowIntro] = useState(true);

  // Animation and interaction states
  const [zoomedCard, setZoomedCard] = useState<number | null>(null);
  const pressTimer = useRef<NodeJS.Timeout | null>(null);
  const hasLongPressed = useRef(false);

  const prevHandRef = useRef<number[]>([]);
  const [drawnCard, setDrawnCard] = useState<number | null>(null);
  const [showDrawnCard, setShowDrawnCard] = useState(false);

  const [chancellorStep, setChancellorStep] = useState<'keep' | 'bottom'>('keep');
  const [chancellorKept, setChancellorKept] = useState<number | null>(null);
  const [chancellorCards, setChancellorCards] = useState<number[]>([]);

  const [actionOverlay, setActionOverlay] = useState<ActionInfo | null>(null);
  const [lastDiscardedCard, setLastDiscardedCard] = useState<number | null>(null);
  const [pendingGameState, setPendingGameState] = useState<GameState | null>(null);

  useEffect(() => {
    if (gameState?.status === 'waiting_for_next_round' || gameState?.status === 'waiting') {
      setLastDiscardedCard(null);
    }
  }, [gameState?.status]);

  useEffect(() => {
    if (!actionOverlay && pendingGameState) {
      setGameState(pendingGameState);
      setPendingGameState(null);
    }
  }, [actionOverlay, pendingGameState]);

  useEffect(() => {
    const me = gameState?.players.find(p => p.id === socket.id);
    if (me?.pendingChancellor && chancellorCards.length === 0) {
      setChancellorCards(me.pendingChancellor);
      setChancellorStep('keep');
      setChancellorKept(null);
    } else if (!me?.pendingChancellor) {
      setChancellorCards([]);
    }
  }, [gameState]);

  useEffect(() => {
    const me = gameState?.players.find(p => p.id === socket.id);
    if (gameState?.status === 'playing' && me) {
      const currentHand = me.hand;
      const prevHand = prevHandRef.current;

      if (currentHand.length > prevHand.length) {
        const newCard = currentHand[currentHand.length - 1];
        setDrawnCard(newCard);
        setShowDrawnCard(true);

        setTimeout(() => {
          setShowDrawnCard(false);
          setDrawnCard(null);
        }, 2000);
      }
      prevHandRef.current = currentHand;
    } else if (gameState?.status !== 'playing') {
      prevHandRef.current = [];
    }
  }, [gameState]);

  useEffect(() => {
    socket.on('room_state_update', (state: GameState) => {
      console.log('Room state updated:', state);
      setPendingGameState(state);
      setErrorMsg('');
    });

    socket.on('action_broadcast', (action: ActionInfo) => {
      setActionOverlay(action);
      setLastDiscardedCard(action.cardId);
      setTimeout(() => {
        setActionOverlay(null);
      }, 2500);
    });

    socket.on('error', (msg: string) => {
      console.error('Server error:', msg);
      setErrorMsg(msg);
    });

    socket.on('private_message', (msg: any) => {
      setPrivateMsg(msg);
      setTimeout(() => setPrivateMsg(null), 5000);
    });

    return () => {
      socket.off('room_state_update');
      socket.off('action_broadcast');
      socket.off('error');
      socket.off('private_message');
    };
  }, []);

  const handleCreateRoom = () => {
    if (!playerName.trim()) {
      setErrorMsg('請輸入您的名號');
      return;
    }
    socket.emit('create_room', playerName);
  };

  const handleJoinRoom = () => {
    if (!playerName.trim()) {
      setErrorMsg('請輸入您的名號');
      return;
    }
    if (!roomCodeInput.trim()) {
      setErrorMsg('請輸入房間代碼');
      return;
    }
    socket.emit('join_room', { roomId: roomCodeInput.toUpperCase(), playerName });
  };

  const handleStartGame = () => {
    if (gameState?.roomId) {
      socket.emit('start_game', { roomId: gameState.roomId, maxPlayers: selectedMaxPlayers });
    }
  };

  const handleChancellorSelect = (cardIndex: number) => {
    const card = chancellorCards[cardIndex];
    if (chancellorStep === 'keep') {
      setChancellorKept(card);
      const remaining = chancellorCards.filter((_, i) => i !== cardIndex);
      if (remaining.length === 1) {
        socket.emit('resolve_chancellor', { roomId: gameState!.roomId, keptCard: card, putBackCards: remaining });
        setChancellorCards([]);
      } else if (remaining.length === 0) {
        socket.emit('resolve_chancellor', { roomId: gameState!.roomId, keptCard: card, putBackCards: [] });
        setChancellorCards([]);
      } else {
        setChancellorStep('bottom');
        setChancellorCards(remaining);
      }
    } else if (chancellorStep === 'bottom') {
      const absoluteBottomCard = card;
      const aboveBottomCard = chancellorCards.find((_, i) => i !== cardIndex)!;
      socket.emit('resolve_chancellor', { roomId: gameState!.roomId, keptCard: chancellorKept, putBackCards: [absoluteBottomCard, aboveBottomCard] });
      setChancellorCards([]);
    }
  };

  // --- UI Components ---
  
  if (gameState) {
    const isHost = gameState.players[0]?.id === socket.id;
    const isMyTurn = gameState.currentTurnPlayerId === socket.id;
    const me = gameState.players.find(p => p.id === socket.id);

    // Room View (Waiting or Playing)
    let validTargets: Player[] = [];
    if (playingCard !== null) {
      const aliveOthers = gameState.players.filter(p => p.id !== socket.id && p.isAlive);
      if (playingCard === 5) {
        validTargets = gameState.players.filter(p => p.isAlive && (!p.isProtected || p.id === socket.id));
      } else {
        validTargets = aliveOthers.filter(p => !p.isProtected);
      }
    }

    return (
      <div className="min-h-screen bg-silk-brocade text-[#f4ebd0] font-kai flex flex-col relative">
        <div className="flex-1 flex flex-col h-full relative">
          
          {/* Play Card Modal */}
          {showTargetModal && playingCard !== null && (
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
              <div className="bg-rice-paper border-4 border-[#d4af37] rounded-2xl p-6 w-full max-w-sm shadow-[0_0_40px_rgba(212,175,55,0.4)] relative overflow-hidden">
                {/* Decorative corners */}
                <div className="absolute top-2 left-2 w-6 h-6 border-t-2 border-l-2 border-[#8b2621]"></div>
                <div className="absolute top-2 right-2 w-6 h-6 border-t-2 border-r-2 border-[#8b2621]"></div>
                <div className="absolute bottom-2 left-2 w-6 h-6 border-b-2 border-l-2 border-[#8b2621]"></div>
                <div className="absolute bottom-2 right-2 w-6 h-6 border-b-2 border-r-2 border-[#8b2621]"></div>

                <h3 className="font-bold text-2xl mb-4 text-[#8b2621] border-b-2 border-[#d4af37]/40 pb-2 flex items-center gap-3">
                  打出卡牌
                  <div className="relative w-12 h-16 rounded border-2 border-[#d4af37] overflow-hidden shadow-md">
                    <img src={`/static/images/card_${playingCard}.webp`} alt={`Card ${playingCard}`} className="w-full h-full object-cover mix-blend-multiply" onError={handleImageError} />
                    <div className="hidden absolute inset-0 bg-[#f4ebd0] flex flex-col items-center justify-center">
                      <span className="text-xl font-bold text-[#8b2621]">{playingCard}</span>
                    </div>
                  </div>
                </h3>
                
                {validTargets.length > 0 ? (
                  <div className="space-y-4 mb-6">
                    <div>
                      <label className="block text-lg font-bold mb-2 text-[#8b2621]">選擇目標：</label>
                      <select 
                        value={selectedTargetId} 
                        onChange={e => setSelectedTargetId(e.target.value)} 
                        className="w-full p-3 border-2 border-[#d4af37] rounded bg-[#fffaf0] text-[#3b2e2a] font-bold outline-none focus:border-[#8b2621] shadow-inner"
                      >
                        <option value="">-- 請選擇 --</option>
                        {validTargets.map(t => (
                          <option key={t.id} value={t.id}>{t.name} {t.id === socket.id ? '(你)' : ''}</option>
                        ))}
                      </select>
                    </div>
                    
                    {playingCard === 1 && (
                      <div>
                        <label className="block text-lg font-bold mb-2 text-[#8b2621]">猜測點數：</label>
                        <select 
                          value={selectedGuess} 
                          onChange={e => setSelectedGuess(Number(e.target.value))} 
                          className="w-full p-3 border-2 border-[#d4af37] rounded bg-[#fffaf0] text-[#3b2e2a] font-bold outline-none focus:border-[#8b2621] shadow-inner"
                        >
                          <option value="">-- 請選擇 --</option>
                          {[2,3,4,5,6,7,8].map(n => <option key={n} value={n}>{n}</option>)}
                        </select>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-[#8b2621] mb-6 font-bold bg-[#f9f6ed] p-3 rounded border border-[#e0d5b5]">
                    {playingCard === 5 ? "其他玩家皆受保護，將指定自己。" : "其他玩家皆受保護，此牌將無效打出。"}
                  </p>
                )}

                <div className="flex gap-3 mt-6">
                  <button 
                    onClick={() => setShowTargetModal(false)} 
                    className="flex-1 bg-transparent border-2 border-[#d4af37] text-[#8b2621] font-bold py-3 rounded hover:bg-[#d4af37]/10 transition-colors text-lg"
                  >
                    取消
                  </button>
                  <button 
                    onClick={() => {
                      let target = selectedTargetId;
                      let guess = selectedGuess;
                      if (validTargets.length === 0) {
                        target = playingCard === 5 ? socket.id : '';
                      }
                      socket.emit('play_card', {
                        roomId: gameState.roomId,
                        cardId: playingCard,
                        targetId: target || undefined,
                        guessCardId: guess ? Number(guess) : undefined
                      });
                      setPlayingCard(null);
                      setShowTargetModal(false);
                    }}
                    disabled={validTargets.length > 0 && (!selectedTargetId || (playingCard === 1 && !selectedGuess))}
                    className="flex-1 bg-lacquerware text-[#d4af37] font-bold py-3 rounded disabled:opacity-50 disabled:cursor-not-allowed hover:bg-[#3a0d0d] transition-colors border-2 border-[#d4af37] shadow-md text-lg"
                  >
                    確定出牌
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Header */}
          <header className="bg-lacquerware text-[#d4af37] p-4 text-center border-b-4 border-[#d4af37] flex justify-between items-center shadow-[0_4px_20px_rgba(0,0,0,0.5)] z-10">
            <img src="/static/images/logo.webp" alt="長安錦書" className="h-8 object-contain drop-shadow-[0_0_5px_rgba(212,175,55,0.8)]" />
            <div className="text-right">
              <p className="text-xs opacity-80 text-[#f4ebd0]">房間代碼</p>
              <p className="font-mono font-bold text-gold-glow">{gameState.roomId}</p>
            </div>
          </header>

          {/* Main Content */}
          <main className="flex-1 flex flex-col w-full max-w-md mx-auto relative overflow-hidden">
            
            {/* Top: Player Avatars */}
            <div className="flex justify-around items-start p-4 z-10">
              {gameState.players.filter(p => p.id !== socket.id).map(p => (
                <div key={p.id} className="flex flex-col items-center gap-1">
                  <div className={`w-14 h-14 rounded-full border-4 ${p.id === gameState.currentTurnPlayerId ? 'border-[#d4af37] shadow-[0_0_15px_rgba(212,175,55,0.8)]' : 'border-[#5c3a21]'} overflow-hidden relative bg-lacquerware flex items-center justify-center`}>
                    <span className="text-xl font-bold text-[#d4af37]">{p.name[0]}</span>
                    {!p.isAlive && <div className="absolute inset-0 bg-black/60 flex items-center justify-center"><span className="text-red-500 font-bold text-xs transform -rotate-45">出局</span></div>}
                    {p.isProtected && <div className="absolute inset-0 border-2 border-green-400 rounded-full animate-pulse"></div>}
                  </div>
                  <div className="bg-rice-paper px-2 py-0.5 rounded-full border border-[#d4af37] text-xs font-bold text-[#8b2621]">
                    玉珮: {p.tokens}
                  </div>
                </div>
              ))}
            </div>

            {/* Center: Shared Action Zone */}
            <div className="flex-1 flex flex-col items-center justify-center relative p-4">
              {/* Lacquerware panel background */}
              <div className="absolute inset-4 bg-lacquerware border-4 border-[#d4af37] rounded-3xl shadow-[inset_0_0_50px_rgba(0,0,0,0.8)] opacity-90"></div>
              
              <div className="relative z-10 flex gap-8 items-center">
                {/* Draw Deck */}
                <div className="flex flex-col items-center gap-2">
                  <button 
                    onClick={() => {
                      if (isMyTurn && !gameState.hasDrawnCard) {
                        socket.emit('request_draw_card', { roomId: gameState.roomId });
                      }
                    }}
                    disabled={!isMyTurn || gameState.hasDrawnCard}
                    className={`w-28 h-40 rounded-xl border-4 border-[#d4af37] shadow-[0_10px_20px_rgba(0,0,0,0.5)] overflow-hidden relative group ${isMyTurn && !gameState.hasDrawnCard ? 'ring-4 ring-[#d4af37] ring-opacity-50 animate-pulse cursor-pointer' : 'cursor-not-allowed opacity-80'}`}
                  >
                    <img src="/static/images/card_back.webp" className="w-full h-full object-cover" alt="卡背" />
                    {isMyTurn && !gameState.hasDrawnCard && <div className="absolute inset-0 bg-[#d4af37]/20 group-hover:bg-transparent transition-colors"></div>}
                  </button>
                  <span className="text-[#d4af37] font-bold bg-black/50 px-3 py-1 rounded-full text-sm border border-[#d4af37]/50">剩餘 {gameState.deckCount} 張</span>
                </div>

                {/* Discard Pile */}
                <div className="flex flex-col items-center gap-2">
                  <button 
                    onClick={() => {
                      if (isMyTurn && gameState.hasDrawnCard && playingCard !== null) {
                        if ([1, 2, 3, 5, 7].includes(playingCard)) {
                           setShowTargetModal(true);
                           setSelectedTargetId('');
                           setSelectedGuess('');
                        } else {
                           socket.emit('play_card', { roomId: gameState.roomId, cardId: playingCard });
                           setPlayingCard(null);
                        }
                      }
                    }}
                    className={`w-28 h-40 rounded-xl border-4 border-dashed ${isMyTurn && gameState.hasDrawnCard && playingCard !== null ? 'border-[#d4af37] bg-[#d4af37]/10 animate-pulse cursor-pointer' : 'border-[#d4af37]/30 bg-black/20'} flex items-center justify-center relative overflow-hidden`}
                  >
                    {lastDiscardedCard !== null ? (
                       <img src={`/static/images/card_${lastDiscardedCard}.webp`} className="absolute inset-0 w-full h-full object-cover mix-blend-multiply opacity-80" alt="Last Discarded" />
                    ) : (
                       <span className="text-[#d4af37] font-bold z-10 drop-shadow-md">棄牌區</span>
                    )}
                    {isMyTurn && gameState.hasDrawnCard && playingCard !== null && (
                      <div className="absolute inset-0 bg-[#d4af37]/20 z-20 pointer-events-none"></div>
                    )}
                  </button>
                </div>
              </div>
              
              {/* Status Banner inside action zone */}
              <div className="relative z-10 mt-8 bg-black/60 border border-[#d4af37]/50 rounded-full px-6 py-2">
                <p className="font-bold text-[#d4af37] text-sm">
                  {gameState.status === 'waiting' ? '等待其他才子佳人加入...' : 
                   gameState.status === 'game_over' ? '遊戲結束' :
                   isMyTurn ? (gameState.hasDrawnCard ? '請選擇手牌並點擊棄牌區出牌' : '請點擊牌堆抽牌') : '等待其他玩家行動...'}
                </p>
              </div>
            </div>
          </main>



          {/* Footer Actions */}
          <footer className="p-4 bg-lacquerware border-t-4 border-[#d4af37] shadow-[0_-4px_20px_rgba(0,0,0,0.5)] z-10">
            {gameState.status === 'waiting' && isHost && (
              <div className="space-y-3">
                <div className="flex items-center justify-between bg-rice-paper p-3 rounded border-2 border-[#d4af37]">
                  <label className="font-bold text-sm text-[#8b2621]">遊戲人數 (含自動補位 AI)</label>
                  <select 
                    value={selectedMaxPlayers} 
                    onChange={e => setSelectedMaxPlayers(Number(e.target.value))}
                    className="p-1 border-2 border-[#d4af37] rounded bg-[#fffaf0] text-[#8b2621] font-bold outline-none"
                  >
                    <option value={2}>2 人局</option>
                    <option value={3}>3 人局</option>
                    <option value={4}>4 人局</option>
                    <option value={5}>5 人局</option>
                  </select>
                </div>
              </div>
            )}
            {gameState.status === 'waiting' && (
              <div className="flex flex-col gap-3 mt-4">
                {isHost && (
                  <button 
                    onClick={handleStartGame}
                    className="w-full bg-[#8b2621] text-[#f4ebd0] py-3 rounded font-bold text-lg shadow-md hover:bg-[#6b1d19] transition-colors border-2 border-[#d4af37]"
                  >
                    立即開始 (不足人數由 AI 補位)
                  </button>
                )}
                {!isHost && (
                  <div className="text-center text-[#d4af37] font-bold py-3 animate-pulse">
                    等待房主開始遊戲...
                  </div>
                )}
                <button
                  onClick={() => {
                    socket.emit('leave_room', { roomId: gameState.roomId });
                    setGameState(null);
                    setShowIntro(true);
                  }}
                  className="w-full bg-transparent border-2 border-[#d4af37] text-[#d4af37] py-3 rounded font-bold text-lg hover:bg-[#3a0d0d] transition-colors"
                >
                  離開房間
                </button>
              </div>
            )}
            {gameState.status === 'playing' && me && me.isAlive && (
              <div className="space-y-2">
                <h3 className="font-bold text-sm text-center text-[#d4af37]">您的手牌</h3>
                <div className="flex justify-center gap-4 relative">
                  {me.hand.map((card, idx) => {
                    if (showDrawnCard && idx === me.hand.length - 1 && card === drawnCard) {
                      return null;
                    }
                    return (
                      <button 
                        key={idx}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          return false;
                        }}
                        style={{ WebkitTouchCallout: 'none' }}
                        onTouchStart={() => {
                          hasLongPressed.current = false;
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                          pressTimer.current = setTimeout(() => {
                            hasLongPressed.current = true;
                            setZoomedCard(card);
                          }, 400);
                        }}
                        onTouchEnd={() => {
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                        }}
                        onTouchCancel={() => {
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                        }}
                        onMouseDown={() => {
                          hasLongPressed.current = false;
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                          pressTimer.current = setTimeout(() => {
                            hasLongPressed.current = true;
                            setZoomedCard(card);
                          }, 400);
                        }}
                        onMouseUp={() => {
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                        }}
                        onMouseLeave={() => {
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                        }}
                        onClick={(e) => {
                          if (hasLongPressed.current) {
                            e.preventDefault();
                            return;
                          }
                          if (isMyTurn && gameState.hasDrawnCard) {
                             setPlayingCard(card);
                          }
                        }}
                        className={`w-24 h-36 rounded-xl border-4 flex items-center justify-center shadow-xl transition-transform overflow-hidden p-0 select-none relative bg-rice-paper
                          ${isMyTurn && gameState.hasDrawnCard ? 'cursor-pointer hover:-translate-y-4' : 'cursor-not-allowed opacity-80'}
                          ${playingCard === card ? 'border-[#8b2621] -translate-y-4 shadow-[0_10px_20px_rgba(139,38,33,0.6)] ring-4 ring-[#8b2621]/50' : 'border-[#d4af37]'}`}
                      >
                        <div className="absolute top-1 left-1 w-4 h-4 border-t-2 border-l-2 border-[#8b2621] rounded-tl-md opacity-70"></div>
                        <div className="absolute top-1 right-1 w-4 h-4 border-t-2 border-r-2 border-[#8b2621] rounded-tr-md opacity-70"></div>
                        <div className="absolute bottom-1 left-1 w-4 h-4 border-b-2 border-l-2 border-[#8b2621] rounded-bl-md opacity-70"></div>
                        <div className="absolute bottom-1 right-1 w-4 h-4 border-b-2 border-r-2 border-[#8b2621] rounded-br-md opacity-70"></div>
                        
                        <img src={`/static/images/card_${card}.webp`} alt={`Card ${card}`} className="w-full h-full object-cover pointer-events-none mix-blend-multiply" onError={handleImageError} />
                        <div className="hidden absolute inset-0 bg-[#f4ebd0] flex-col items-center justify-center pointer-events-none">
                          <span className="text-4xl font-bold text-[#8b2621]">{card}</span>
                          <span className="text-sm font-bold text-[#8b2621]">{getCardName(card)}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </footer>

          {/* Zoomed Card Overlay */}
          <AnimatePresence>
            {zoomedCard !== null && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-8"
                onClick={() => setZoomedCard(null)}
              >
                <motion.div
                  initial={{ scale: 0.8, y: 50 }}
                  animate={{ scale: 1, y: 0 }}
                  exit={{ scale: 0.8, y: 50 }}
                  className="relative w-full max-w-[280px] aspect-[2/3] rounded-2xl shadow-[0_0_50px_rgba(212,175,55,0.4)] border-4 border-[#d4af37] overflow-hidden bg-rice-paper"
                >
                  <div className="absolute top-2 left-2 w-8 h-8 border-t-4 border-l-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute top-2 right-2 w-8 h-8 border-t-4 border-r-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute bottom-2 left-2 w-8 h-8 border-b-4 border-l-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute bottom-2 right-2 w-8 h-8 border-b-4 border-r-4 border-[#8b2621] opacity-80"></div>
                  <img
                    src={`/static/images/card_${zoomedCard}.webp`}
                    alt="Zoomed Card"
                    className="w-full h-full object-cover mix-blend-multiply"
                    onError={handleImageError}
                  />
                  <div className="hidden absolute inset-0 bg-[#f4ebd0] flex flex-col items-center justify-center">
                    <span className="text-6xl font-bold text-[#8b2621]">{zoomedCard}</span>
                    <span className="text-2xl font-bold text-[#8b2621]">{getCardName(zoomedCard!)}</span>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Chancellor Modal */}
          <AnimatePresence>
            {chancellorCards.length > 0 && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/80 backdrop-blur-sm p-4"
              >
                <div className="bg-rice-paper border-4 border-[#d4af37] rounded-2xl p-8 w-full max-w-md text-center shadow-[0_0_40px_rgba(212,175,55,0.4)] relative overflow-hidden">
                  <div className="absolute top-2 left-2 w-6 h-6 border-t-2 border-l-2 border-[#8b2621]"></div>
                  <div className="absolute top-2 right-2 w-6 h-6 border-t-2 border-r-2 border-[#8b2621]"></div>
                  <div className="absolute bottom-2 left-2 w-6 h-6 border-b-2 border-l-2 border-[#8b2621]"></div>
                  <div className="absolute bottom-2 right-2 w-6 h-6 border-b-2 border-r-2 border-[#8b2621]"></div>
                  
                  <h2 className="text-2xl font-bold text-[#8b2621] mb-6 border-b-2 border-[#d4af37]/40 pb-2">
                    {chancellorStep === 'keep' ? '請選擇一張牌保留' : '請選擇要放在最底部的牌'}
                  </h2>
                  <div className="flex justify-center gap-4 flex-wrap">
                    {chancellorCards.map((card, idx) => (
                      <button
                        key={idx}
                        onClick={() => handleChancellorSelect(idx)}
                        className="w-24 h-36 rounded-xl border-4 border-[#d4af37] flex items-center justify-center shadow-lg hover:-translate-y-2 hover:shadow-[0_10px_20px_rgba(212,175,55,0.4)] transition-transform overflow-hidden relative bg-rice-paper"
                      >
                        <img 
                          src={`/static/images/card_${card}.webp`} 
                          alt={getCardName(card)} 
                          className="w-full h-full object-cover mix-blend-multiply"
                          onError={(e) => handleImageError(e)}
                        />
                        <div className="hidden absolute inset-0 bg-[#f4ebd0] flex-col items-center justify-center">
                          <span className="text-3xl font-bold text-[#8b2621]">{card}</span>
                          <span className="text-sm font-bold text-[#8b2621]">{getCardName(card)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Drawn Card Animation */}
          <AnimatePresence>
            {showDrawnCard && drawnCard !== null && (
              <div className="absolute inset-0 z-40 flex items-center justify-center pointer-events-none" style={{ perspective: '1000px' }}>
                <motion.div
                  initial={{ opacity: 0, scale: 0.5, y: 0, x: -60 }}
                  animate={{
                    opacity: [0, 1, 1, 1, 0],
                    scale: [0.5, 1.5, 1.5, 0.8, 0.8],
                    y: [0, -50, -50, 250, 250],
                    x: [-60, 0, 0, 0, 0],
                  }}
                  transition={{
                    duration: 1.5,
                    times: [0, 0.2, 0.5, 0.8, 1],
                    ease: "easeInOut"
                  }}
                  className="relative w-32 h-44"
                >
                  <motion.div
                    initial={{ rotateY: 180 }}
                    animate={{ rotateY: [180, 180, 0, 0, 0] }}
                    transition={{
                      duration: 1.5,
                      times: [0, 0.2, 0.5, 0.8, 1],
                      ease: "easeInOut"
                    }}
                    className="w-full h-full relative"
                    style={{ transformStyle: 'preserve-3d' }}
                  >
                    {/* Front */}
                    <div className="absolute inset-0" style={{ backfaceVisibility: 'hidden' }}>
                      <img src={`/static/images/card_${drawnCard}.webp`} className="w-full h-full object-cover rounded-xl shadow-2xl border-2 border-[#d4af37]" alt="Front" onError={handleImageError} />
                      <div className="hidden absolute inset-0 bg-[#f4ebd0] flex-col items-center justify-center rounded-xl shadow-2xl border-2 border-[#d4af37]">
                        <span className="text-4xl font-bold text-[#8b2621]">{drawnCard}</span>
                        <span className="text-lg font-bold text-[#8b2621]">{getCardName(drawnCard)}</span>
                      </div>
                    </div>
                    {/* Back */}
                    <div className="absolute inset-0" style={{ backfaceVisibility: 'hidden', transform: 'rotateY(180deg)' }}>
                      <img src="/static/images/card_back.webp" className="w-full h-full object-cover rounded-xl shadow-2xl border-2 border-[#d4af37]" alt="Back" />
                    </div>
                  </motion.div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>

          {/* Action Overlay */}
          <AnimatePresence>
            {actionOverlay && (
              <motion.div
                initial={{ opacity: 0, scale: 0.5, y: 300 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.8, y: 0 }}
                transition={{ duration: 0.6, type: "spring", bounce: 0.4 }}
                className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/40 backdrop-blur-sm p-4 pointer-events-none"
              >
                <div className="bg-rice-paper border-4 border-[#d4af37] rounded-2xl p-8 w-full max-w-md text-center shadow-[0_0_50px_rgba(212,175,55,0.3)] flex flex-col items-center relative overflow-hidden">
                  <div className="absolute top-2 left-2 w-8 h-8 border-t-4 border-l-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute top-2 right-2 w-8 h-8 border-t-4 border-r-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute bottom-2 left-2 w-8 h-8 border-b-4 border-l-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute bottom-2 right-2 w-8 h-8 border-b-4 border-r-4 border-[#8b2621] opacity-80"></div>
                  
                  <h2 className="text-3xl font-bold text-[#8b2621] mb-2 tracking-widest">{actionOverlay.playerName}</h2>
                  <p className="text-xl text-[#3b2e2a] mb-6 font-bold">打出了</p>
                  
                  <div className="relative w-40 h-60 rounded-xl shadow-[0_10px_30px_rgba(0,0,0,0.5)] border-4 border-[#d4af37] overflow-hidden mb-6 bg-rice-paper">
                    <img 
                      src={`/static/images/card_${actionOverlay.cardId}.webp`} 
                      alt={`Card ${actionOverlay.cardId}`} 
                      className="w-full h-full object-cover mix-blend-multiply"
                      onError={handleImageError}
                    />
                    <div className="hidden absolute inset-0 bg-[#f4ebd0] flex-col items-center justify-center">
                      <span className="text-5xl font-bold text-[#8b2621]">{actionOverlay.cardId}</span>
                      <span className="text-2xl font-bold text-[#8b2621]">{getCardName(actionOverlay.cardId)}</span>
                    </div>
                  </div>

                  {actionOverlay.targetName && (
                    <div className="text-xl text-[#3b2e2a] font-bold mt-2 bg-[#f9f6ed] px-6 py-3 rounded-full border-2 border-[#e0d5b5]">
                      對準了 <span className="text-[#8b2621] text-2xl mx-2">{actionOverlay.targetName}</span>
                      {actionOverlay.guessCardId !== undefined && (
                        <span className="block mt-2">並猜測是【<span className="text-[#d4af37]">{getCardName(actionOverlay.guessCardId)}</span>】</span>
                      )}
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Game Over Overlay */}
          <AnimatePresence>
            {gameState.status === 'game_over' && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
              >
                <motion.div
                  initial={{ scale: 0.8, y: 50 }}
                  animate={{ scale: 1, y: 0 }}
                  className="bg-lacquerware border-4 border-[#d4af37] rounded-2xl p-8 w-full max-w-md text-center shadow-[0_0_50px_rgba(212,175,55,0.4)] relative overflow-hidden"
                >
                  <div className="absolute top-2 left-2 w-8 h-8 border-t-4 border-l-4 border-[#d4af37] opacity-80"></div>
                  <div className="absolute top-2 right-2 w-8 h-8 border-t-4 border-r-4 border-[#d4af37] opacity-80"></div>
                  <div className="absolute bottom-2 left-2 w-8 h-8 border-b-4 border-l-4 border-[#d4af37] opacity-80"></div>
                  <div className="absolute bottom-2 right-2 w-8 h-8 border-b-4 border-r-4 border-[#d4af37] opacity-80"></div>

                  <h2 className="text-4xl font-bold text-[#d4af37] mb-6 tracking-widest drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)]">遊戲結束</h2>
                  <div className="w-full h-px bg-gradient-to-r from-transparent via-[#d4af37] to-transparent mb-6"></div>
                  
                  {(() => {
                    const winner = gameState.players.find(p => p.id === gameState.winner);
                    if (!winner) return null;
                    const winningCard = winner.hand[0];
                    return (
                      <div className="flex flex-col items-center gap-6">
                        <p className="text-2xl font-bold text-[#f4ebd0]">
                          最終勝者：<span className="text-[#d4af37] text-3xl mx-2">{winner.name}</span>
                        </p>
                        {winningCard !== undefined && (
                          <div className="flex flex-col items-center gap-3">
                            <p className="text-lg text-[#d4af37]/80 font-bold">致勝關鍵</p>
                            <div className="relative w-32 h-48 rounded-xl shadow-[0_10px_30px_rgba(0,0,0,0.5)] border-4 border-[#d4af37] overflow-hidden bg-rice-paper">
                              <img 
                                src={`/static/images/card_${winningCard}.webp`} 
                                alt={`Card ${winningCard}`} 
                                className="w-full h-full object-cover mix-blend-multiply"
                                onError={handleImageError}
                              />
                              <div className="hidden absolute inset-0 bg-[#f4ebd0] flex flex-col items-center justify-center">
                                <span className="text-4xl font-bold text-[#8b2621]">{winningCard}</span>
                                <span className="text-xl font-bold text-[#8b2621]">{getCardName(winningCard)}</span>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                  
                  <div className="mt-10 flex flex-col gap-4">
                    <button
                      onClick={() => {
                        socket.emit('reset_game', { roomId: gameState.roomId });
                      }}
                      className="w-full bg-[#8b2621] text-[#f4ebd0] py-4 rounded font-bold text-xl shadow-[0_4px_15px_rgba(139,38,33,0.5)] hover:bg-[#6b1d19] transition-colors border-2 border-[#d4af37]"
                    >
                      再戰一局
                    </button>
                    <button
                      onClick={() => {
                        socket.emit('leave_room', { roomId: gameState.roomId });
                        setGameState(null);
                        setShowIntro(true);
                      }}
                      className="w-full bg-transparent border-2 border-[#d4af37] text-[#d4af37] py-4 rounded font-bold text-xl hover:bg-[#3a0d0d] transition-colors shadow-inner"
                    >
                      離開長安
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Round End Modal */}
          <AnimatePresence>
            {gameState.status === 'waiting_for_next_round' && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
              >
                <motion.div
                  initial={{ scale: 0.8, y: 50 }}
                  animate={{ scale: 1, y: 0 }}
                  className="bg-rice-paper border-4 border-[#d4af37] rounded-2xl p-8 w-full max-w-md text-center shadow-[0_0_50px_rgba(212,175,55,0.4)] relative overflow-hidden"
                >
                  {/* Decorative corners */}
                  <div className="absolute top-2 left-2 w-8 h-8 border-t-4 border-l-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute top-2 right-2 w-8 h-8 border-t-4 border-r-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute bottom-2 left-2 w-8 h-8 border-b-4 border-l-4 border-[#8b2621] opacity-80"></div>
                  <div className="absolute bottom-2 right-2 w-8 h-8 border-b-4 border-r-4 border-[#8b2621] opacity-80"></div>

                  <h2 className="text-4xl font-bold text-[#8b2621] mb-4 tracking-widest drop-shadow-sm">回合結算</h2>
                  <div className="w-full h-px bg-gradient-to-r from-transparent via-[#d4af37] to-transparent mb-8"></div>

                  {(() => {
                    const winner = gameState.players.find(p => p.id === gameState.winner);
                    if (!winner) return null;
                    return (
                      <div className="flex flex-col items-center gap-6">
                        <div className="text-2xl font-bold text-[#3b2e2a]">
                          勝者：<span className="text-[#8b2621] text-3xl mx-2">{winner.name}</span>
                        </div>
                        <div className="text-lg text-[#8b2621] bg-[#f9f6ed] px-6 py-3 rounded-full border-2 border-[#e0d5b5] font-bold shadow-inner">
                          勝出原因：{gameState.winReason}
                        </div>
                        
                        <div className="my-6 flex flex-col items-center">
                          <motion.div 
                            initial={{ scale: 0, rotate: -180 }}
                            animate={{ scale: 1, rotate: 0 }}
                            transition={{ type: "spring", stiffness: 200, damping: 15, delay: 0.3 }}
                            className="w-20 h-20 bg-gradient-to-br from-[#d4af37] to-[#b8860b] rounded-full flex items-center justify-center shadow-[0_0_25px_rgba(212,175,55,0.8)] border-4 border-[#fffaf0] mb-4"
                          >
                            <span className="text-[#fffaf0] font-bold text-4xl drop-shadow-md">玉</span>
                          </motion.div>
                          <p className="text-[#8b2621] font-bold text-xl">獲得 1 個玉珮！</p>
                          <p className="text-lg text-[#3b2e2a] mt-2 font-bold bg-[#d4af37]/20 px-4 py-1 rounded-full border border-[#d4af37]">目前總計：{winner.tokens} 個</p>
                        </div>
                      </div>
                    );
                  })()}
                  
                  <div className="mt-10">
                    {gameState.readyPlayers?.includes(socket.id) ? (
                      <div className="py-4 text-[#8b2621] font-bold text-xl animate-pulse bg-[#f9f6ed] rounded-lg border-2 border-[#e0d5b5]">
                        已準備，等待其他玩家...
                      </div>
                    ) : (
                      <button
                        onClick={() => {
                          socket.emit('player_ready_for_next', { roomId: gameState.roomId });
                        }}
                        className="w-full bg-[#8b2621] text-[#f4ebd0] py-4 rounded font-bold text-2xl shadow-[0_4px_15px_rgba(139,38,33,0.5)] hover:bg-[#6b1d19] transition-colors border-2 border-[#d4af37]"
                      >
                        確認
                      </button>
                    )}
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

        </div>
      </div>
    );
  }

  // Intro View
  if (showIntro) {
    return (
      <div className="min-h-screen bg-black text-[#f4ebd0] font-kai flex justify-center items-center relative overflow-hidden">
        {/* Background Video */}
        <video
          autoPlay
          loop
          muted
          playsInline
          className="absolute inset-0 w-full h-full object-cover opacity-60"
        >
          <source src="/static/videos/intro.webm" type="video/webm" />
        </video>

        {/* Content */}
        <div className="relative z-10 flex flex-col items-center justify-center w-full max-w-2xl h-[100dvh] md:h-auto md:py-20 bg-lacquerware/80 shadow-[0_0_50px_rgba(212,175,55,0.2)] p-8 text-center backdrop-blur-md border-y-4 md:border-4 border-[#d4af37] md:rounded-2xl">
          
          {/* Tang Dynasty Style Word Art Title */}
          <div className="relative mb-16 flex flex-col items-center">
            {/* Horizontal Prefix */}
            <h2 className="text-2xl font-bold tracking-[0.5em] text-[#d4af37] mb-6 drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)] pl-2">
              歡迎來到
            </h2>
            
            {/* Vertical Main Title */}
            <div className="relative flex flex-col items-center">
              {/* Decorative top element */}
              <div className="w-1 h-8 bg-gradient-to-b from-transparent to-[#d4af37] mb-4 opacity-80"></div>
              
              <h1 className="text-6xl md:text-8xl font-bold tracking-[0.2em] text-transparent bg-clip-text bg-gradient-to-b from-[#f4ebd0] via-[#d4af37] to-[#b8860b] drop-shadow-[0_4px_8px_rgba(0,0,0,0.8)]" style={{ writingMode: 'vertical-rl', textOrientation: 'upright' }}>
                長安城
              </h1>
              
              {/* Decorative bottom element */}
              <div className="w-1 h-8 bg-gradient-to-t from-transparent to-[#d4af37] mt-4 opacity-80"></div>
              
              {/* Red seal stamp effect */}
              <div className="absolute -bottom-4 -right-12 w-16 h-16 border-[3px] border-[#c12c1f] text-[#c12c1f] flex items-center justify-center font-bold text-xl rotate-[15deg] bg-[#c12c1f]/10 backdrop-blur-sm shadow-sm rounded-sm">
                <span style={{ writingMode: 'vertical-rl', textOrientation: 'upright', letterSpacing: '-0.1em' }}>長安</span>
              </div>
            </div>
          </div>

          {/* Tang Dynasty Style Button */}
          <button
            onClick={() => setShowIntro(false)}
            className="group relative px-12 py-5 bg-lacquerware overflow-hidden transition-all duration-300 hover:shadow-[0_0_30px_rgba(212,175,55,0.6)] cursor-pointer border-2 border-[#d4af37]"
          >
            {/* Inner border */}
            <div className="absolute inset-[6px] border border-[#d4af37]/40 group-hover:border-[#d4af37]/80 transition-colors duration-500"></div>
            
            {/* Corner decorations */}
            <div className="absolute top-0 left-0 w-4 h-4 border-t-[3px] border-l-[3px] border-[#d4af37]"></div>
            <div className="absolute top-0 right-0 w-4 h-4 border-t-[3px] border-r-[3px] border-[#d4af37]"></div>
            <div className="absolute bottom-0 left-0 w-4 h-4 border-b-[3px] border-l-[3px] border-[#d4af37]"></div>
            <div className="absolute bottom-0 right-0 w-4 h-4 border-b-[3px] border-r-[3px] border-[#d4af37]"></div>
            
            {/* Hover fill effect */}
            <div className="absolute inset-0 bg-gradient-to-r from-[#8b2621]/0 via-[#8b2621]/60 to-[#8b2621]/0 opacity-0 group-hover:opacity-100 transition-opacity duration-500"></div>
            
            <span className="relative z-10 text-2xl font-bold tracking-[0.3em] text-[#d4af37] group-hover:text-[#f4ebd0] transition-colors duration-300 drop-shadow-[0_2px_2px_rgba(0,0,0,0.8)] pl-2">
              開始遊戲
            </span>
          </button>
        </div>
      </div>
    );
  }

  // Lobby View
  return (
    <div className="min-h-screen bg-silk-brocade text-[#f4ebd0] font-kai flex justify-center items-center sm:p-4">
      <div className="w-full sm:w-[450px] h-[100dvh] sm:h-auto bg-rice-paper shadow-2xl sm:rounded-2xl overflow-hidden border-0 sm:border-4 border-[#2c1e16] flex flex-col relative">
        <div className="absolute top-0 left-0 right-0 h-2 bg-[#2c1e16] border-b border-[#d4af37]"></div>
        <div className="absolute bottom-0 left-0 right-0 h-2 bg-[#2c1e16] border-t border-[#d4af37]"></div>
        
        <div className="bg-lacquerware p-8 text-center border-b-4 border-[#d4af37] flex flex-col items-center mt-2">
          <img src="/static/images/logo.webp" alt="長安錦書" className="h-20 mb-2 object-contain drop-shadow-[0_0_10px_rgba(212,175,55,0.5)]" />
          <p className="text-[#d4af37] text-sm tracking-widest font-bold">唐風微型陣營博弈</p>
        </div>
        
        <div className="flex-1 flex flex-col justify-center p-8 space-y-6 overflow-y-auto mb-2">
          {errorMsg && (
            <div className="bg-[#8b2621]/20 border-2 border-[#8b2621] text-[#8b2621] px-4 py-3 rounded relative font-bold" role="alert">
              <span className="block sm:inline">{errorMsg}</span>
            </div>
          )}

          <div className="space-y-2">
            <label className="block text-lg font-bold text-[#8b2621]">您的名號</label>
            <input 
              type="text" 
              value={playerName}
              onChange={e => setPlayerName(e.target.value)}
              placeholder="請輸入名號"
              className="w-full p-4 border-2 border-[#d4af37] rounded bg-[#fffaf0] text-[#3b2e2a] font-bold focus:outline-none focus:border-[#8b2621] focus:ring-1 focus:ring-[#8b2621] shadow-inner"
            />
          </div>

          <div className="pt-6 border-t-2 border-[#d4af37]/30">
            <button 
              onClick={handleCreateRoom}
              className="w-full bg-[#8b2621] hover:bg-[#6b1d19] text-[#f4ebd0] font-bold py-4 px-4 rounded shadow-lg transition-colors border-2 border-[#d4af37] text-xl"
            >
              創建新房間
            </button>
          </div>

          <div className="relative flex py-4 items-center">
            <div className="flex-grow border-t-2 border-[#d4af37]/30"></div>
            <span className="flex-shrink-0 mx-4 text-[#8b2621] font-bold">或</span>
            <div className="flex-grow border-t-2 border-[#d4af37]/30"></div>
          </div>

          <div className="space-y-4">
            <input 
              type="text" 
              value={roomCodeInput}
              onChange={e => setRoomCodeInput(e.target.value)}
              placeholder="輸入 4 碼房間代碼"
              maxLength={4}
              className="w-full p-4 border-2 border-[#d4af37] rounded bg-[#fffaf0] text-[#3b2e2a] text-center uppercase tracking-widest font-mono font-bold text-xl focus:outline-none focus:border-[#8b2621] focus:ring-1 focus:ring-[#8b2621] shadow-inner"
            />
            <button 
              onClick={handleJoinRoom}
              className="w-full bg-lacquerware hover:bg-[#3a0d0d] text-[#d4af37] font-bold py-4 px-4 rounded shadow-lg transition-colors border-2 border-[#d4af37] text-xl"
            >
              加入房間
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
