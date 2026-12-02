import type { Server } from 'node:http';

export async function closeAfterRequests(server: Server, close: () => Promise<void>) {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await close();
}
