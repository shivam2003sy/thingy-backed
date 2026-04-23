interface QueuedPlayer {
  socketId: string;
  userId: string;
  username: string;
  joinedAt: number;
}

type MatchCallback = (
  p1: { socketId: string; userId: string; username: string },
  p2: { socketId: string; userId: string; username: string },
) => void;

export class MatchmakingQueue {
  private queue: QueuedPlayer[] = [];
  private onMatch: MatchCallback;

  constructor(onMatch: MatchCallback) {
    this.onMatch = onMatch;
  }

  join(player: { socketId: string; userId: string; username: string }) {
    // Don't add if already in queue
    if (this.queue.some(p => p.socketId === player.socketId)) return;

    this.queue.push({ ...player, joinedAt: Date.now() });
    console.log(`[Queue] ${player.username} joined — queue size: ${this.queue.length}`);

    this.tryMatch();
  }

  leave(socketId: string) {
    const before = this.queue.length;
    this.queue = this.queue.filter(p => p.socketId !== socketId);
    if (this.queue.length < before) {
      console.log(`[Queue] ${socketId} left — queue size: ${this.queue.length}`);
    }
  }

  private tryMatch() {
    if (this.queue.length < 2) return;

    // FIFO — match the two longest-waiting players
    const [p1, p2] = this.queue.splice(0, 2);
    console.log(`[Queue] Matched: ${p1.username} vs ${p2.username}`);
    this.onMatch(p1, p2);
  }

  size() {
    return this.queue.length;
  }
}
