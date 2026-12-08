// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import process from 'node:process';

const directory = process.env.SPACES_SIMULATION_DATA ?? '/data';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
await mkdir(directory, { recursive: true });

const pending = new Map();
const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/healthcheck') {
    return respond(res, 200, { ok: true });
  }
  if (req.method !== 'POST' || req.url !== '/simulated-requests') {
    return respond(res, 404, { error: 'Not found' });
  }
  try {
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 4096) {
        return respond(res, 413, { error: 'Simulation request too large' });
      }
    }
    const { projectId, requestId, reference, category, description } = JSON.parse(text);
    if (
      !uuid.test(projectId) ||
      !uuid.test(requestId) ||
      requestId !== req.headers['idempotency-key'] ||
      typeof reference !== 'string' ||
      !reference.startsWith('ServiceRequest/') ||
      !uuid.test(reference.slice(15)) ||
      (category !== 'laboratory' && category !== 'referral') ||
      typeof description !== 'string' ||
      !description.trim() ||
      description.length > 500
    ) {
      return respond(res, 400, { error: 'Invalid synthetic request' });
    }
    const input = { projectId, requestId, reference, category, description };
    const key = `${projectId}-${requestId}`;
    const existing = pending.get(key);
    const task = existing ?? record(key, input);
    pending.set(key, task);
    let saved;
    try {
      saved = await task;
    } finally {
      pending.delete(key);
    }
    if (JSON.stringify(saved.input) !== JSON.stringify(input)) {
      return respond(res, 409, { error: 'Simulation request changed after receipt' });
    }
    if (!existing && saved.created && description.startsWith('[simulation:drop-response]')) {
      return res.destroy();
    }
    return respond(res, 200, saved.output);
  } catch (error) {
    return respond(res, error instanceof SyntaxError ? 400 : 500, { error: 'Could not process synthetic request' });
  }
});

function respond(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function record(key, input) {
  const target = join(directory, `${key}.json`);
  try {
    return JSON.parse(await readFile(target, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  const output = {
    requestId: input.requestId,
    receipt: randomUUID(),
    status: input.description.startsWith('[simulation:reject]') ? 'rejected' : 'accepted',
  };
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify({ input, output }));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, target);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
  return { input, output, created: true };
}

server.listen(Number(process.env.PORT ?? 8090), '0.0.0.0');
