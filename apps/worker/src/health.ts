// A two-route HTTP endpoint so a container runtime can check the worker:
// /healthz says the process is up, /readyz says its loops are succeeding.
// Loopback by default; it exposes loop status, not task data.
import { createServer, type Server } from 'node:http';

import type { Worker } from './worker.js';

export const createHealthServer = (worker: Worker): Server =>
  createServer((request, response) => {
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'GET') {
      send(405, { error: 'method not allowed' });
      return;
    }
    switch (request.url) {
      case '/healthz':
        send(200, { status: 'ok' });
        return;
      case '/readyz':
        worker.status().then(
          (status) => send(status.ready ? 200 : 503, status),
          () => send(503, { ready: false }),
        );
        return;
      default:
        send(404, { error: 'not found' });
    }
  });
