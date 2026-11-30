import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CycleBoard } from '../src/cycle.ts';
import { openSample } from './helpers.ts';

const CYCLE = 'Areas/Cycles/Цикл 2026 Q4.md';

describe('Цикл: фазы, гипотезы, дневник, отчёт', () => {
  it('считает задачи фаз, текущую фазу, главную цель и гипотезы', async () => {
    const { life } = await openSample();
    const c = life.cycles()[0]!;
    expect(c.mainGoal).toBe('Получить оффер продакт-менеджера');
    expect(c.hypothesesOpen).toBe(1);
    const action = c.phases.find((p) => p.name === 'Действие')!;
    expect(action).toMatchObject({ done: 1, total: 2, current: true, from: '2026-11-09', to: '2026-11-29' });
    expect(c.phases[0]).toMatchObject({ done: 2, total: 2, current: false });
  });

  it('отдаёт подробности и отчёт по правилам', async () => {
    const { life } = await openSample();
    const d = new CycleBoard(life).detail(CYCLE);
    expect(d.phases.find((p) => p.name === 'Действие')!.tasks.map((t) => t.title)).toEqual(['Откликнуться на 10 вакансий', 'Пройти три собеседования']);
    expect(d.hypotheses.map((h) => h.status)).toEqual(['testing', 'confirmed']);
    expect(d.journal[0]).toMatchObject({ date: '2026-11-16', text: 'Неделя откликов: 6 откликов, 2 ответа.' });
    expect(d.goals.map((g) => g.title)).toContain('Пробежать полумарафон');
    expect(d.report).toMatchObject({ tasksDone: 3, tasksTotal: 5, taskProgress: 60, hypotheses: { testing: 1, confirmed: 1, rejected: 0 } });
    expect(d.report.notes.join(' ')).toContain('В фазе «Действие» осталось 1 из 2 задач');
  });

  it('добавляет задачу в фазу, гипотезу, запись дневника и рефлексию прямо в заметку', async () => {
    const { life, dir } = await openSample();
    const b = new CycleBoard(life);
    const t = await b.addTask(CYCLE, 'действие', 'Подготовить кейс для собеседования');
    expect(t.section).toBe('Фаза: Действие');
    const hyp = await b.addHypothesis(CYCLE, 'Рекомендации дают больше ответов');
    const h = hyp.find((x) => x.text === 'Рекомендации дают больше ответов')!;
    await b.setHypothesis(CYCLE, h.line, h.raw, 'confirmed');
    await b.addJournal(CYCLE, 'Первое собеседование прошло хорошо');
    await b.saveSection(CYCLE, 'reflection', 'Фокус на откликах сработал.');
    await b.setMainGoal(CYCLE, 'Оффер до конца года');
    const raw = await fs.readFile(path.join(dir, CYCLE), 'utf8');
    expect(raw).toContain('## Фаза: Действие\n- [x] Откликнуться на 10 вакансий ✅ 2026-11-20\n- [ ] Пройти три собеседования\n- [ ] Подготовить кейс для собеседования');
    expect(raw).toContain('- ✅ Рекомендации дают больше ответов');
    expect(raw).toContain('- 2026-11-24 · Первое собеседование прошло хорошо');
    expect(raw).toContain('## Рефлексия\nФокус на откликах сработал.');
    expect(raw).toContain('main_goal: Оффер до конца года');
    await expect(b.addTask(CYCLE, 'Нет такой', 'x')).rejects.toThrow('нет фазы');
    await expect(b.setHypothesis(CYCLE, h.line, '- ⏳ другое', 'rejected')).rejects.toThrow('изменилась');
  });
});
