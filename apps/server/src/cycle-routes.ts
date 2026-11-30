/** API рабочего места 12-недельного цикла: задачи фаз, гипотезы, дневник, рефлексия, отчёт. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { VaultError, type CycleBoard, type CycleSection, type HypothesisStatus } from '@frame-os/vault';

export function registerCycleRoutes(app: FastifyInstance, board: CycleBoard): void {
  app.get('/api/cycle', async (req) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const p = typeof q.path === 'string' && q.path ? q.path : board.defaultPath();
    if (!p) return { cycle: null };
    return board.detail(p);
  });
  app.post('/api/cycle/task', async (req, reply) => {
    const b = body(req);
    return reply.code(201).send(await board.addTask(path(b), text(b.phase, 'фазу'), text(b.text, 'текст задачи')));
  });
  app.post('/api/cycle/hypothesis', async (req) => {
    const b = body(req);
    return { hypotheses: await board.addHypothesis(path(b), text(b.text, 'гипотезу')) };
  });
  app.put('/api/cycle/hypothesis', async (req) => {
    const b = body(req);
    if (typeof b.line !== 'number' || typeof b.raw !== 'string') throw new VaultError('Нужны line и raw', 'invalid');
    return { hypotheses: await board.setHypothesis(path(b), b.line, b.raw, b.status as HypothesisStatus) };
  });
  app.post('/api/cycle/journal', async (req) => {
    const b = body(req);
    return { journal: await board.addJournal(path(b), text(b.text, 'запись'), typeof b.date === 'string' ? b.date : null) };
  });
  app.put('/api/cycle/section', async (req) => {
    const b = body(req);
    if (b.section !== 'reflection' && b.section !== 'summary') throw new VaultError('Секция: reflection или summary', 'invalid');
    if (typeof b.content !== 'string') throw new VaultError('Нет текста', 'invalid');
    return board.saveSection(path(b), b.section as CycleSection, b.content);
  });
  app.put('/api/cycle/main-goal', async (req) => {
    const b = body(req);
    return board.setMainGoal(path(b), typeof b.text === 'string' ? b.text : null);
  });
}

function body(req: FastifyRequest): Record<string, unknown> {
  const v = req.body;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function path(b: Record<string, unknown>): string {
  const v = typeof b.path === 'string' ? b.path.trim() : '';
  if (!v) throw new VaultError('Не указан цикл (path)', 'invalid');
  return v;
}

function text(v: unknown, what: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new VaultError(`Укажите ${what}`, 'invalid');
  return v;
}
