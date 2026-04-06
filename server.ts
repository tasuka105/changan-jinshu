import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Game State Types ---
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

const CARD_COUNTS: Record<number, number> = {
  9: 1, 8: 1, 7: 1, 6: 2, 5: 2, 4: 2, 3: 2, 2: 2, 1: 6, 0: 2
};

class GameRoom {
  roomId: string;
  status: 'waiting' | 'playing' | 'game_over' | 'waiting_for_next_round' = 'waiting';
  players: Player[] = [];
  currentTurnPlayerId: string | null = null;
  hasDrawnCard: boolean = false;
  deck: number[] = [];
  hiddenCard: number | null = null;
  publicCards: number[] = [];
  winner: string | null = null;
  winReason: string | null = null;
  readyPlayers: string[] = [];
  logs: string[] = [];
  maxPlayers: number = 4;

  constructor(roomId: string) {
    this.roomId = roomId;
  }

  get state(): GameState {
    return {
      roomId: this.roomId,
      status: this.status,
      players: this.players,
      currentTurnPlayerId: this.currentTurnPlayerId,
      hasDrawnCard: this.hasDrawnCard,
      deckCount: this.deck.length,
      publicCards: this.publicCards,
      winner: this.winner,
      winReason: this.winReason,
      readyPlayers: this.readyPlayers,
      logs: this.logs.slice(-50),
      maxPlayers: this.maxPlayers,
    };
  }

  getSanitizedState(playerId: string): GameState {
    const state = this.state;
    const sanitizedPlayers = state.players.map(p => {
      if (p.id === playerId || !p.isAlive || state.status === 'game_over') {
        return p;
      }
      return { ...p, hand: p.hand.map(() => 0) }; // Hide hand
    });
    return { ...state, players: sanitizedPlayers };
  }

  addLog(msg: string) {
    this.logs.push(msg);
  }

  addPlayer(id: string, name: string, isBot: boolean = false) {
    this.players.push({
      id,
      name,
      isAlive: true,
      isProtected: false,
      hand: [],
      playedCards: [],
      tokens: 0,
      isBot
    });
    this.addLog(`${name}${isBot ? ' [機器人]' : ''} 加入了房間`);
  }

  removePlayer(id: string, io?: Server) {
    const index = this.players.findIndex(p => p.id === id);
    if (index !== -1) {
      const name = this.players[index].name;
      this.players.splice(index, 1);
      this.addLog(`${name} 離開了房間`);
      
      if (this.status === 'waiting_for_next_round' && io) {
        const humanPlayers = this.players.filter(p => !p.isBot);
        const allReady = humanPlayers.length > 0 && humanPlayers.every(p => this.readyPlayers.includes(p.id));
        if (allReady) {
          this.startRound(io);
          broadcastRoomState(io, this);
        }
      }
    }
  }

  startRound(io: Server) {
    this.status = 'playing';
    this.deck = [];
    const counts = { ...CARD_COUNTS };
    for (const [card, count] of Object.entries(counts)) {
      for (let i = 0; i < count; i++) {
        this.deck.push(parseInt(card));
      }
    }
    // Shuffle
    for (let i = this.deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]];
    }

    this.hiddenCard = this.deck.pop()!;
    this.publicCards = [];
    if (this.players.length === 2) {
      this.publicCards.push(this.deck.pop()!);
      this.publicCards.push(this.deck.pop()!);
      this.publicCards.push(this.deck.pop()!);
      this.addLog(`兩人局，公開三張牌：【${this.publicCards.join('】,【')}】`);
    }

    for (const p of this.players) {
      p.isAlive = true;
      p.isProtected = false;
      p.hand = [this.deck.pop()!];
      p.playedCards = [];
    }

    if (!this.currentTurnPlayerId || !this.players.find(p => p.id === this.currentTurnPlayerId)) {
      this.currentTurnPlayerId = this.players[0].id;
    }
    
    this.hasDrawnCard = false;
    this.addLog(`新回合開始！`);
    
    const firstPlayer = this.players.find(p => p.id === this.currentTurnPlayerId)!;
    this.addLog(`輪到 ${firstPlayer.name} 行動`);

    if (firstPlayer.isBot) {
      setTimeout(() => this.executeAITurn(io, firstPlayer), 500 + Math.random() * 1000);
    }
  }

  nextTurn(io: Server) {
    const currentIndex = this.players.findIndex(p => p.id === this.currentTurnPlayerId);
    let nextIndex = (currentIndex + 1) % this.players.length;
    while (!this.players[nextIndex].isAlive) {
      nextIndex = (nextIndex + 1) % this.players.length;
    }
    
    this.currentTurnPlayerId = this.players[nextIndex].id;
    this.hasDrawnCard = false;
    const nextPlayer = this.players[nextIndex];
    nextPlayer.isProtected = false;
    
    this.addLog(`輪到 ${nextPlayer.name} 行動`);

    if (nextPlayer.isBot) {
      setTimeout(() => this.executeAITurn(io, nextPlayer), 500 + Math.random() * 1000);
    }
  }

  eliminatePlayer(player: Player, reason: string) {
    player.isAlive = false;
    this.addLog(`${player.name} 出局 (${reason})`);
    if (player.hand.length > 0) {
      const discarded = player.hand.pop()!;
      player.playedCards.push(discarded);
      this.addLog(`${player.name} 棄掉了 【${discarded}】`);
    }
  }

  checkRoundEnd(io: Server): boolean {
    const alivePlayers = this.players.filter(p => p.isAlive);
    if (alivePlayers.length === 1 || this.deck.length === 0) {
      let reason = '';
      if (alivePlayers.length === 1) {
        reason = '僅存一人';
      } else {
        reason = '牌堆耗盡，點數最大';
      }
      
      // Spy scoring
      const spyPlayers = alivePlayers.filter(p => p.playedCards.includes(0));
      if (spyPlayers.length === 1) {
        const spyWinner = spyPlayers[0];
        spyWinner.tokens += 1;
        this.addLog(`【宮廷密探】發揮作用！${spyWinner.name} 是唯一存活且打出過密探的玩家，額外獲得 1 個玉珮！`);
      } else if (spyPlayers.length > 1) {
        this.addLog(`有多位存活玩家打出過【宮廷密探】，無人獲得額外玉珮。`);
      }

      let winners: Player[] = [];
      if (alivePlayers.length === 1) {
        winners = alivePlayers;
      } else {
        let maxCard = -1;
        for (const p of alivePlayers) {
          const card = p.hand[0];
          if (card > maxCard) {
            maxCard = card;
            winners = [p];
          } else if (card === maxCard) {
            winners.push(p);
          }
        }

        if (winners.length > 1) {
          let maxSum = -1;
          let finalWinners: Player[] = [];
          for (const p of winners) {
            const sum = p.playedCards.reduce((a, b) => a + b, 0);
            if (sum > maxSum) {
              maxSum = sum;
              finalWinners = [p];
            } else if (sum === maxSum) {
              finalWinners.push(p);
            }
          }
          winners = finalWinners;
        }
      }

      this.endRound(io, winners[0], reason);
      return true;
    }

    return false;
  }

  endRound(io: Server, roundWinner: Player, reason: string) {
    this.addLog(`回合結束！${roundWinner.name} 獲勝！`);
    roundWinner.tokens += 1;
    
    for (const p of this.players.filter(p => p.isAlive)) {
      this.addLog(`${p.name} 的手牌是 【${p.hand[0]}】`);
    }

    const targetTokens = this.players.length === 2 ? 7 : this.players.length === 3 ? 5 : 4;
    
    const gameWinners = this.players.filter(p => p.tokens >= targetTokens);
    if (gameWinners.length > 0) {
      gameWinners.sort((a, b) => b.tokens - a.tokens);
      const ultimateWinner = gameWinners[0];
      this.status = 'game_over';
      this.winner = ultimateWinner.id;
      this.winReason = '達到目標玉珮數';
      this.addLog(`遊戲結束！${ultimateWinner.name} 獲得了最終勝利！`);
    } else {
      this.status = 'waiting_for_next_round';
      this.winner = roundWinner.id;
      this.winReason = reason;
      this.readyPlayers = this.players.filter(p => p.isBot).map(p => p.id);
      this.addLog(`等待玩家確認進入下一回合...`);
      this.currentTurnPlayerId = roundWinner.id; 
    }
  }

  drawCard(io: Server, playerId: string): { error?: string } {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.isAlive || this.currentTurnPlayerId !== playerId) {
      return { error: "不是你的回合或你已出局" };
    }
    if (this.hasDrawnCard) {
      return { error: "你已經抽過牌了" };
    }
    if (this.deck.length > 0) {
      player.hand.push(this.deck.pop()!);
    } else if (this.hiddenCard !== null) {
      player.hand.push(this.hiddenCard);
      this.hiddenCard = null;
    }
    this.hasDrawnCard = true;
    this.addLog(`${player.name} 抽了一張牌`);
    return {};
  }

  playCard(io: Server, playerId: string, cardId: number, targetId?: string, guessCardId?: number): { error?: string, privateMsg?: any, action?: any, shouldEndTurn?: boolean } {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.isAlive || this.currentTurnPlayerId !== playerId) {
      return { error: "不是你的回合或你已出局" };
    }

    if (!this.hasDrawnCard) {
      return { error: "請先抽牌" };
    }

    if (!player.hand.includes(cardId)) {
      return { error: "你沒有這張牌" };
    }

    if (player.hand.includes(8) && (player.hand.includes(7) || player.hand.includes(5))) {
      if (cardId !== 8) {
        return { error: "當手牌同時有【楊貴妃】與【唐皇】或【親王】時，必須打出【楊貴妃】" };
      }
    }

    player.hand.splice(player.hand.indexOf(cardId), 1);
    player.playedCards.push(cardId);
    player.isProtected = false;

    const target = targetId ? this.players.find(p => p.id === targetId) : undefined;
    const aliveOthers = this.players.filter(p => p.id !== playerId && p.isAlive);
    const validTargets = aliveOthers.filter(p => !p.isProtected);
    const allOthersProtected = aliveOthers.length > 0 && validTargets.length === 0;

    let privateMsg: any = null;

    if (target && target.id !== playerId && target.isProtected) {
       return { error: "目標玩家受到保護" };
    }
    
    if (target && target.id !== playerId && !target.isAlive) {
       return { error: "目標玩家已出局" };
    }

    const action = {
      playerName: player.name,
      cardId: cardId,
      targetName: target ? target.name : undefined,
      guessCardId: guessCardId
    };

    switch (cardId) {
      case 9: // 九公主
        this.addLog(`${player.name} 打出了 【9】九公主`);
        this.eliminatePlayer(player, "打出或棄掉九公主");
        break;
      case 8: // 楊貴妃
        this.addLog(`${player.name} 打出了 【8】楊貴妃`);
        break;
      case 7: // 唐皇
        this.addLog(`${player.name} 打出了 【7】唐皇`);
        if (allOthersProtected) {
          this.addLog(`其他玩家皆受保護，【唐皇】無效`);
        } else if (target && target.id !== playerId) {
          this.addLog(`${player.name} 與 ${target.name} 交換了手牌`);
          const temp = player.hand;
          player.hand = target.hand;
          target.hand = temp;
        } else {
          return { error: "必須指定一名其他玩家" };
        }
        break;
      case 6: // 宰相
        const drawnCards = [];
        if (this.deck.length > 0) drawnCards.push(this.deck.pop()!);
        if (this.deck.length > 0) drawnCards.push(this.deck.pop()!);
        
        if (drawnCards.length > 0) {
          if (player.isBot) {
            const allCards = [...player.hand, ...drawnCards];
            allCards.sort((a, b) => b - a);
            player.hand = [allCards[0]];
            const putBack = allCards.slice(1);
            if (Math.random() > 0.5 && putBack.length === 2) {
              [putBack[0], putBack[1]] = [putBack[1], putBack[0]];
            }
            for (let i = putBack.length - 1; i >= 0; i--) {
              this.deck.unshift(putBack[i]);
            }
            this.addLog(`${player.name} 打出了 【6】宰相，並完成了牌堆安排`);
          } else {
            player.pendingChancellor = [...player.hand, ...drawnCards];
            player.hand = [];
            this.addLog(`${player.name} 打出了 【6】宰相，正在秘密查看牌堆...`);
            return { action, shouldEndTurn: false }; // Do not end turn
          }
        } else {
          this.addLog(`${player.name} 打出了 【6】宰相，但牌堆已空`);
        }
        break;
      case 5: // 親王
        this.addLog(`${player.name} 打出了 【5】親王`);
        if (allOthersProtected && (!target || target.id !== playerId)) {
           return { error: "其他玩家皆受保護，必須指定自己" };
        }
        if (target) {
          this.addLog(`${player.name} 指定了 ${target.name} 棄牌並重抽`);
          const discarded = target.hand.pop();
          if (discarded !== undefined) {
            target.playedCards.push(discarded);
            this.addLog(`${target.name} 棄掉了 【${discarded}】`);
            if (discarded === 9) {
              this.eliminatePlayer(target, "棄掉了九公主");
            } else {
              if (this.deck.length > 0) {
                target.hand.push(this.deck.pop()!);
              } else if (this.hiddenCard !== null) {
                target.hand.push(this.hiddenCard);
                this.hiddenCard = null;
              }
            }
          }
        } else {
          return { error: "必須指定一名玩家" };
        }
        break;
      case 4: // 貼身宮女
        this.addLog(`${player.name} 打出了 【4】貼身宮女`);
        player.isProtected = true;
        this.addLog(`${player.name} 受到保護，直到下回合`);
        break;
      case 3: // 兵部尚書
        this.addLog(`${player.name} 打出了 【3】兵部尚書`);
        if (allOthersProtected) {
          this.addLog(`其他玩家皆受保護，【兵部尚書】無效`);
        } else if (target && target.id !== playerId) {
          this.addLog(`${player.name} 與 ${target.name} 進行了暗中比對`);
          const pCard = player.hand[0];
          const tCard = target.hand[0];
          if (pCard > tCard) {
            this.eliminatePlayer(target, "比對點數較小");
          } else if (pCard < tCard) {
            this.eliminatePlayer(player, "比對點數較小");
          } else {
            this.addLog(`雙方點數相同，無事發生`);
          }
          privateMsg = { type: 'compare', targetId: target.id, targetCard: tCard, myCard: pCard };
        } else {
          return { error: "必須指定一名其他玩家" };
        }
        break;
      case 2: // 欽天監
        this.addLog(`${player.name} 打出了 【2】欽天監`);
        if (allOthersProtected) {
          this.addLog(`其他玩家皆受保護，【欽天監】無效`);
        } else if (target && target.id !== playerId) {
          this.addLog(`${player.name} 暗中查看了 ${target.name} 的手牌`);
          privateMsg = { type: 'peek', targetId: target.id, targetCard: target.hand[0] };
        } else {
          return { error: "必須指定一名其他玩家" };
        }
        break;
      case 1: // 金吾衛
        this.addLog(`${player.name} 打出了 【1】金吾衛`);
        if (allOthersProtected) {
          this.addLog(`其他玩家皆受保護，【金吾衛】無效`);
        } else if (target && target.id !== playerId && guessCardId !== undefined) {
          this.addLog(`${player.name} 猜測 ${target.name} 的手牌是 【${guessCardId}】`);
          if (target.hand[0] === guessCardId) {
            this.eliminatePlayer(target, "被猜中手牌");
          } else {
            this.addLog(`猜測錯誤，無事發生`);
          }
        } else {
          return { error: "必須指定一名其他玩家與猜測點數" };
        }
        break;
      case 0: // 宮廷密探
        this.addLog(`${player.name} 打出了 【0】宮廷密探，潛伏在暗處`);
        break;
    }

    return { privateMsg, action, shouldEndTurn: true };
  }

  executeAITurn(io: Server, bot: Player) {
    if (this.status !== 'playing' || this.currentTurnPlayerId !== bot.id || !bot.isAlive) return;

    if (!this.hasDrawnCard) {
      this.drawCard(io, bot.id);
      broadcastRoomState(io, this);
      setTimeout(() => this.executeAITurn(io, bot), 1000); // Wait a bit before playing
      return;
    }

    const hand = bot.hand;
    let cardToPlay = hand[0];
    let targetId: string | undefined;
    let guessCardId: number | undefined;

    const aliveOthers = this.players.filter(p => p.id !== bot.id && p.isAlive);
    const validTargets = aliveOthers.filter(p => !p.isProtected);
    const allOthersProtected = aliveOthers.length > 0 && validTargets.length === 0;

    if (hand.includes(8) && (hand.includes(7) || hand.includes(5))) {
      cardToPlay = 8;
    } else if (hand.includes(9)) {
      cardToPlay = hand.find(c => c !== 9) || 9;
    } else if (hand.includes(6)) {
      cardToPlay = 6;
    } else if (hand.includes(4) && Math.random() < 0.7) {
      cardToPlay = 4;
    } else if (hand.includes(1) && !allOthersProtected) {
      cardToPlay = 1;
      const target = validTargets[Math.floor(Math.random() * validTargets.length)];
      targetId = target?.id;
      const seenCards = this.players.flatMap(p => p.playedCards).concat(this.publicCards);
      const possibleGuesses = [0, 2, 3, 4, 5, 6, 7, 8, 9].filter(c => !seenCards.includes(c));
      guessCardId = possibleGuesses.length > 0 ? possibleGuesses[Math.floor(Math.random() * possibleGuesses.length)] : [0, 2, 3, 4, 5, 6, 7, 8, 9][Math.floor(Math.random() * 9)];
    } else if (hand.includes(3) && !allOthersProtected) {
      cardToPlay = 3;
      if (validTargets.length > 0) {
        let bestTarget = validTargets[0];
        let lowestAvg = 99;
        for (const t of validTargets) {
          const avg = t.playedCards.length ? t.playedCards.reduce((a,b)=>a+b,0)/t.playedCards.length : 4;
          if (avg < lowestAvg) {
            lowestAvg = avg;
            bestTarget = t;
          }
        }
        targetId = bestTarget.id;
      }
    } else if (hand.includes(0)) {
      cardToPlay = 0;
    } else {
      cardToPlay = hand[Math.floor(Math.random() * hand.length)];
    }

    if ([1, 2, 3, 7].includes(cardToPlay)) {
      if (!allOthersProtected && !targetId && validTargets.length > 0) {
        const target = validTargets[Math.floor(Math.random() * validTargets.length)];
        targetId = target.id;
        if (cardToPlay === 1 && guessCardId === undefined) {
          const possibleGuesses = [0, 2, 3, 4, 5, 6, 7, 8, 9];
          guessCardId = possibleGuesses[Math.floor(Math.random() * possibleGuesses.length)];
        }
      }
    } else if (cardToPlay === 5) {
      if (allOthersProtected) {
        targetId = bot.id;
      } else if (!targetId) {
        const targets = [...validTargets, bot];
        targetId = targets[Math.floor(Math.random() * targets.length)].id;
      }
    }

    const result = this.playCard(io, bot.id, cardToPlay, targetId, guessCardId);
    if (result.error) {
      console.error(`AI Error for ${bot.name}:`, result.error);
      const fallbackCard = hand.find(c => c !== cardToPlay) || hand[0];
      const fallbackResult = this.playCard(io, bot.id, fallbackCard, fallbackCard === 5 ? bot.id : undefined, undefined);
      Object.assign(result, fallbackResult);
    }
    
    if (result.action) {
      io.to(this.roomId).emit('action_broadcast', result.action);
    }
    broadcastRoomState(io, this);

    if (result.shouldEndTurn) {
      setTimeout(() => {
        if (!this.checkRoundEnd(io)) {
          this.nextTurn(io);
        }
        broadcastRoomState(io, this);
      }, 3000);
    }
  }
}

// In-memory store for rooms
const rooms: Record<string, GameRoom> = {};

function generateRoomId(): string {
  return Math.random().toString(36).substring(2, 6).toUpperCase();
}

function broadcastRoomState(io: Server, room: GameRoom) {
  for (const player of room.players) {
    io.to(player.id).emit('room_state_update', room.getSanitizedState(player.id));
  }
}

async function startServer() {
  const app = express();
  const PORT = process.env.PORT || 3000;
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: '*',
    },
  });

  // --- Socket.io Logic ---
  io.on('connection', (socket) => {
    console.log(`User connected: ${socket.id}`);

    socket.on('create_room', (playerName: string) => {
      const roomId = generateRoomId();
      const room = new GameRoom(roomId);
      room.addPlayer(socket.id, playerName);
      rooms[roomId] = room;
      
      socket.join(roomId);
      socket.emit('room_created', roomId);
      broadcastRoomState(io, room);
    });

    socket.on('join_room', ({ roomId, playerName }: { roomId: string, playerName: string }) => {
      const room = rooms[roomId];
      if (!room) {
        socket.emit('error', '找不到該房間');
        return;
      }
      if (room.status !== 'waiting') {
        socket.emit('error', '遊戲已經開始');
        return;
      }
      if (room.players.length >= 4) {
        socket.emit('error', '房間已滿');
        return;
      }

      room.addPlayer(socket.id, playerName);
      socket.join(roomId);
      broadcastRoomState(io, room);
    });

    socket.on('start_game', ({ roomId, maxPlayers }: { roomId: string, maxPlayers: number }) => {
      const room = rooms[roomId];
      if (room && room.status === 'waiting') {
        room.maxPlayers = maxPlayers;
        const botsNeeded = maxPlayers - room.players.length;
        for (let i = 0; i < botsNeeded; i++) {
          room.addPlayer(`bot_${Math.random().toString(36).substring(2, 6)}`, `電腦玩家${i+1}`, true);
        }
        room.startRound(io);
        broadcastRoomState(io, room);
      }
    });

    socket.on('request_draw_card', ({ roomId }) => {
      const room = rooms[roomId];
      if (room && room.status === 'playing') {
        const result = room.drawCard(io, socket.id);
        if (result.error) {
          socket.emit('error', result.error);
        } else {
          broadcastRoomState(io, room);
        }
      }
    });

    socket.on('play_card', ({ roomId, cardId, targetId, guessCardId }) => {
      const room = rooms[roomId];
      if (room && room.status === 'playing') {
        const result = room.playCard(io, socket.id, cardId, targetId, guessCardId);
        if (result.error) {
          socket.emit('error', result.error);
        } else {
          if (result.privateMsg) {
            socket.emit('private_message', result.privateMsg);
          }
          if (result.action) {
            io.to(roomId).emit('action_broadcast', result.action);
          }
          broadcastRoomState(io, room);

          if (result.shouldEndTurn) {
            setTimeout(() => {
              if (!room.checkRoundEnd(io)) {
                room.nextTurn(io);
              }
              broadcastRoomState(io, room);
            }, 3000);
          }
        }
      }
    });

    socket.on('resolve_chancellor', ({ roomId, keptCard, putBackCards }) => {
      const room = rooms[roomId];
      if (room && room.status === 'playing') {
        const player = room.players.find(p => p.id === socket.id);
        if (player && player.pendingChancellor) {
          if (player.pendingChancellor.includes(keptCard)) {
            player.hand = [keptCard];
            for (let i = putBackCards.length - 1; i >= 0; i--) {
              room.deck.unshift(putBackCards[i]);
            }
            player.pendingChancellor = null;
            room.addLog(`${player.name} 完成了宰相的安排`);
            if (!room.checkRoundEnd(io)) {
              room.nextTurn(io);
            }
            broadcastRoomState(io, room);
          }
        }
      }
    });

    socket.on('player_ready_for_next', ({ roomId }) => {
      const room = rooms[roomId];
      if (room && room.status === 'waiting_for_next_round') {
        if (!room.readyPlayers.includes(socket.id)) {
          room.readyPlayers.push(socket.id);
        }
        
        const humanPlayers = room.players.filter(p => !p.isBot);
        const allReady = humanPlayers.length > 0 && humanPlayers.every(p => room.readyPlayers.includes(p.id));
        
        if (allReady) {
          room.startRound(io);
        }
        broadcastRoomState(io, room);
      }
    });

    socket.on('reset_game', ({ roomId }) => {
      const room = rooms[roomId];
      if (room && room.status === 'game_over') {
        room.status = 'waiting';
        room.winner = null;
        room.logs = [];
        room.players.forEach(p => {
          p.tokens = 0;
          p.hand = [];
          p.playedCards = [];
          p.isAlive = true;
          p.isProtected = false;
        });
        room.players = room.players.filter(p => !p.isBot);
        broadcastRoomState(io, room);
      }
    });

    socket.on('leave_room', ({ roomId }) => {
      const room = rooms[roomId];
      if (room) {
        room.removePlayer(socket.id, io);
        if (room.players.length === 0) {
          delete rooms[roomId];
        } else {
          broadcastRoomState(io, room);
        }
      }
    });

    socket.on('disconnect', () => {
      console.log(`User disconnected: ${socket.id}`);
      for (const roomId in rooms) {
        const room = rooms[roomId];
        const playerIndex = room.players.findIndex(p => p.id === socket.id);
        if (playerIndex !== -1) {
          room.removePlayer(socket.id, io);
          if (room.players.length === 0) {
            delete rooms[roomId];
          } else {
            broadcastRoomState(io, room);
          }
          break;
        }
      }
    });
  });

  // API routes FIRST
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  // Explicitly mount the /static directory BEFORE any catch-all routes or Vite middleware
  app.use('/static', express.static(path.join(__dirname, 'static')));

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
