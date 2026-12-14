import { createAdapter } from '@socket.io/redis-adapter';
import type { Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import { authenticateToken } from '../app/modules/auth/session.service';
import config from '../config';
import { logger } from '../shared/logger';
import { redis } from './redis';

let io: Server | undefined;
let closeAdapter: () => Promise<unknown> = () => Promise.resolve();

const sessionRoom = (sid: string) => `session:${sid}`;
const userRoom = (userId: string) => `user:${userId}`;

/**
 * Clients connect with `io(url, { auth: { token: <access token> } })`. Each
 * socket joins only its own user's room. Before adding shared rooms (chat and
 * so on), check membership on the server and never join a client-supplied id.
 */
export const startSocket = async (server: HttpServer) => {
  const pub = redis.duplicate();
  const sub = redis.duplicate();
  for (const client of [pub, sub]) {
    client.on('error', err => logger.error({ err }, 'Socket Redis error'));
  }
  await Promise.all([pub.connect(), sub.connect()]);
  closeAdapter = () => Promise.all([pub.quit(), sub.quit()]);

  io = new Server(server, {
    cors: { origin: config.cors_origins, credentials: true },
    maxHttpBufferSize: 100_000,
    adapter: createAdapter(pub, sub),
  });

  io.use(async (socket, next) => {
    try {
      const user = await authenticateToken(String(socket.handshake.auth.token));
      socket.data.userId = user.id;
      socket.data.sid = user.sid;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', socket => {
    const { userId, sid } = socket.data;
    void socket.join([userRoom(userId), sessionRoom(sid)]);
    logger.debug({ socketId: socket.id, userId }, 'Socket connected');
  });
};

/** Delivers an event to every device of a user, on whichever API replica. */
export const emitToUser = (userId: string, event: string, payload: unknown) =>
  io?.to(userRoom(userId)).emit(event, payload);

/** Drops a user's live sockets, e.g. after "log out everywhere". */
export const disconnectUser = (userId: string) =>
  io?.in(userRoom(userId)).disconnectSockets(true);

/** Drops the sockets of one login. */
export const disconnectSession = (sid: string) =>
  io?.in(sessionRoom(sid)).disconnectSockets(true);

export const closeSocket = async () => {
  await io?.close();
  await closeAdapter();
};
