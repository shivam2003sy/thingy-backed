import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { registerHandlers } from './socket/handlers';
import { getLeaderboard } from './db/supabase';
import {
  getLiveMatches,
  getMatches,
  getSeriesList,
  getSeriesInfo,
  searchPlayers,
  getPlayerInfo,
} from './cricket/cricketApi';
import { getAllContests, startEventRefreshLoop } from './events/EventManager';
import { initPush } from './push/pushService';
import { BallStormManager } from './ballstorm/BallStormManager';

const PORT = Number(process.env.PORT ?? 3001);

const app = express();
app.use(cors());
app.use(express.json());

const httpServer = createServer(app);

const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  transports: ['websocket', 'polling'],
});

// ─── REST ──────────────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/leaderboard', async (_req, res) => {
  const data = await getLeaderboard();
  res.json(data);
});

app.get('/matches', async (_req, res) => {
  const matches = await getLiveMatches();
  res.json(matches);
});

app.get('/contests', (_req, res) => {
  res.json(getAllContests());
});

app.get('/ball-rush/matches', async (_req, res) => {
  res.json(await ballStorm.getLiveMatches());
});

app.get('/fixtures', async (_req, res) => {
  try {
    const all = await getMatches();
    res.json(all.filter(m => m.ms === 'fixture'));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/series', async (_req, res) => {
  try {
    res.json(await getSeriesList());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/series/:id', async (req, res) => {
  try {
    res.json(await getSeriesInfo(req.params.id));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/players', async (req, res) => {
  const query = String(req.query.search ?? '');
  if (!query.trim()) return res.json([]);
  try {
    res.json(await searchPlayers(query));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/players/:id', async (req, res) => {
  try {
    res.json(await getPlayerInfo(req.params.id));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Ball Rush ─────────────────────────────────────────────────────────────────
const ballStorm = new BallStormManager(io);

// ─── Socket.IO ─────────────────────────────────────────────────────────────────
registerHandlers(io, ballStorm);

// ─── Background services ───────────────────────────────────────────────────────
initPush();
startEventRefreshLoop(io, 60_000);
ballStorm.start();

// Broadcast live match updates every 30s
setInterval(async () => {
  const matches = await getLiveMatches();
  io.emit('matchesUpdated', matches);
}, 30_000);

// ─── Start ─────────────────────────────────────────────────────────────────────
httpServer.listen(PORT, () => {
  console.log(`
  ┌─────────────────────────────────────────┐
  │  🏏  Thingy Backend                     │
  │  REST  → http://localhost:${PORT}          │
  │  WS    → ws://localhost:${PORT}            │
  │  /matches   /contests   /leaderboard    │
  └─────────────────────────────────────────┘
  `);
});
