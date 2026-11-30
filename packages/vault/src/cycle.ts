/**
 * Рабочее место 12-недельного цикла: задачи по фазам, гипотезы, дневник цикла,
 * рефлексия и отчёт. Всё хранится в самой заметке цикла в Obsidian:
 *
 *   ## Фаза: Действие        ← чекбоксы задач фазы (обычные задачи Obsidian Tasks)
 *   ## Гипотезы              ← «- ⏳ текст» (проверяется), «- ✅ …» (подтвердилась), «- ❌ …» (не подтвердилась)
 *   ## Дневник цикла         ← «- 2026-11-30 · запись»
 *   ## Рефлексия             ← свободный текст
 *   ## Итоги цикла           ← свободный текст (вкладка «Отчёт»)
 */
import { diffDays, isIsoDate } from './dates.ts';
import { appendToSection, findSection, getSectionText, setSectionText } from './markdown.ts';
import { VaultError } from './vault.ts';
import type { CycleDTO, CyclePhase, GoalDTO, Life, TaskDTO } from './life.ts';

export type HypothesisStatus = 'testing' | 'confirmed' | 'rejected';
const STATUS_MARK: Record<HypothesisStatus, string> = { testing: '⏳', confirmed: '✅', rejected: '❌' };

export interface CycleHypothesis {
  line: number;
  raw: string;
  text: string;
  status: HypothesisStatus;
}

export interface CycleJournalEntry {
  line: number;
  date: string | null;
  text: string;
}

export interface CyclePhaseDetail extends CyclePhase {
  tasks: TaskDTO[];
}

export interface CycleReport {
  week: number;
  weeks: number;
  daysLeft: number;
  timeProgress: number;
  tasksDone: number;
  tasksTotal: number;
  taskProgress: number;
  goalsProgress: number;
  hypotheses: Record<HypothesisStatus, number>;
  journalEntries: number;
  /** Короткие выводы по правилам, без ИИ. */
  notes: string[];
}

export interface CycleDetail {
  cycle: CycleDTO;
  phases: CyclePhaseDetail[];
  goals: GoalDTO[];
  hypotheses: CycleHypothesis[];
  /** Идеи со статусом «гипотеза» из раздела «Идеи». */
  ideaHypotheses: Array<{ path: string; title: string }>;
  journal: CycleJournalEntry[];
  reflection: string;
  summary: string;
  report: CycleReport;
}

export const CYCLE_SECTIONS = { reflection: 'Рефлексия', summary: 'Итоги цикла' } as const;
export type CycleSection = keyof typeof CYCLE_SECTIONS;

export class CycleBoard {
  constructor(private readonly life: Life) {}

  private get vault() {
    return this.life.vault;
  }

  private find(path: string): CycleDTO {
    const c = this.life.cycles().find((x) => x.path === path);
    if (!c) throw new VaultError('Цикл не найден', 'not_found');
    return c;
  }

  /** Текущий цикл, иначе ближайший запланированный, иначе последний. */
  defaultPath(): string | null {
    const all = this.life.cycles();
    return (all.find((c) => c.state === 'current') ?? all.filter((c) => c.state === 'planned').at(-1) ?? all[0])?.path ?? null;
  }

  detail(path: string): CycleDetail {
    const cycle = this.find(path);
    const note = this.vault.require(path);
    const tasks = note.tasks.map((t) => this.life.toDTO(t));
    const phases = cycle.phases.map((ph) => ({
      ...ph,
      tasks: tasks.filter((t) => t.section !== null && norm(t.section) === norm(`Фаза: ${ph.name}`)),
    }));
    const goalPaths = new Set(cycle.goals.map((g) => g.path));
    const goals = this.life.goals().filter((g) => goalPaths.has(g.path));
    const hypotheses = this.hypotheses(path);
    const journal = this.journal(path);
    const ideaHypotheses = this.life
      .ideas()
      .filter((i) => i.status === 'hypothesis')
      .map((i) => ({ path: i.path, title: i.title }));
    const reflection = (getSectionText(note.body, CYCLE_SECTIONS.reflection) ?? '').trim();
    const summary = (getSectionText(note.body, CYCLE_SECTIONS.summary) ?? '').trim();
    return { cycle, phases, goals, hypotheses, ideaHypotheses, journal, reflection, summary, report: this.report(cycle, phases, goals, hypotheses, journal) };
  }

  private report(cycle: CycleDTO, phases: CyclePhaseDetail[], goals: GoalDTO[], hyp: CycleHypothesis[], journal: CycleJournalEntry[]): CycleReport {
    const today = this.life.today;
    const all = phases.flatMap((p) => p.tasks).filter((t) => t.status !== 'cancelled');
    const done = all.filter((t) => t.status === 'done').length;
    const taskProgress = all.length ? Math.round((done / all.length) * 100) : 0;
    const goalsProgress = goals.length ? Math.round(goals.reduce((a, g) => a + g.progress, 0) / goals.length) : 0;
    const counts: Record<HypothesisStatus, number> = { testing: 0, confirmed: 0, rejected: 0 };
    for (const h of hyp) counts[h.status]++;
    const daysLeft = Math.max(0, diffDays(today, cycle.end));
    const notes: string[] = [];
    const cur = phases.find((p) => p.current);
    if (cur) {
      const left = cur.tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length;
      const phaseDaysLeft = cur.to ? Math.max(0, diffDays(today, cur.to)) : 0;
      if (cur.tasks.length === 0) notes.push(`В фазе «${cur.name}» пока нет задач — добавьте 2–4 конкретных шага.`);
      else if (left > 0) notes.push(`В фазе «${cur.name}» осталось ${left} из ${cur.tasks.length} задач, до конца фазы ${phaseDaysLeft} дн.`);
      else notes.push(`Все задачи фазы «${cur.name}» выполнены.`);
    }
    for (const p of phases) {
      if (p.to && p.to < today) {
        const left = p.tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length;
        if (left) notes.push(`Фаза «${p.name}» закончилась, но ${left} задач не закрыто — перенесите или отмените их.`);
      }
    }
    if (cycle.timeProgress - taskProgress >= 20 && all.length) notes.push(`Прошло ${cycle.timeProgress}% времени цикла, а задач выполнено ${taskProgress}% — стоит сузить план.`);
    if (counts.testing) notes.push(`Гипотез в проверке: ${counts.testing}.`);
    if (!journal.length && cycle.state === 'current') notes.push('В дневнике цикла нет записей — короткая запись раз в неделю помогает не терять нить.');
    return {
      week: cycle.week,
      weeks: cycle.weeks,
      daysLeft,
      timeProgress: cycle.timeProgress,
      tasksDone: done,
      tasksTotal: all.length,
      taskProgress,
      goalsProgress,
      hypotheses: counts,
      journalEntries: journal.length,
      notes,
    };
  }

  private sectionLines(path: string, heading: string): Array<{ line: number; raw: string }> {
    // Номера строк — как у задач: от начала файла (тело заметки начинается с bodyLine).
    const n = this.vault.require(path);
    const lines = n.body.split('\n');
    const s = findSection(lines, heading);
    if (!s) return [];
    const out: Array<{ line: number; raw: string }> = [];
    for (let i = s.start + 1; i < s.end; i++) if (/^\s*[-*]\s+\S/.test(lines[i]!)) out.push({ line: n.bodyLine + i, raw: lines[i]! });
    return out;
  }

  hypotheses(path: string): CycleHypothesis[] {
    return this.sectionLines(path, 'Гипотезы').map(({ line, raw }) => {
      const body = raw.replace(/^\s*[-*]\s+/, '');
      const status: HypothesisStatus = body.startsWith('✅') ? 'confirmed' : body.startsWith('❌') ? 'rejected' : 'testing';
      return { line, raw, status, text: body.replace(/^(⏳|✅|❌)\s*/u, '').trim() };
    });
  }

  journal(path: string): CycleJournalEntry[] {
    return this.sectionLines(path, 'Дневник цикла')
      .map(({ line, raw }) => {
        const body = raw.replace(/^\s*[-*]\s+/, '');
        const m = /^(\d{4}-\d{2}-\d{2})\s*[·—-]\s*(.*)$/.exec(body);
        return { line, date: m ? m[1]! : null, text: (m ? m[2]! : body).trim() };
      })
      .reverse();
  }

  async addTask(path: string, phase: string, text: string): Promise<TaskDTO> {
    const c = this.find(path);
    const ph = c.phases.find((p) => norm(p.name) === norm(phase));
    if (!ph) throw new VaultError(`В цикле нет фазы «${phase}»`, 'invalid');
    return this.life.createTask({ text, path, section: `Фаза: ${ph.name}` });
  }

  async addHypothesis(path: string, text: string): Promise<CycleHypothesis[]> {
    this.find(path);
    const t = oneLine(text);
    if (!t) throw new VaultError('Сформулируйте гипотезу', 'invalid');
    await this.vault.transform(path, (s) => appendToSection(s, 'Гипотезы', `- ${STATUS_MARK.testing} ${t}`).text);
    return this.hypotheses(path);
  }

  async setHypothesis(path: string, line: number, raw: string, status: HypothesisStatus): Promise<CycleHypothesis[]> {
    if (!(status in STATUS_MARK)) throw new VaultError('Статус гипотезы: testing, confirmed или rejected', 'invalid');
    const h = this.hypotheses(path).find((x) => x.line === line && x.raw === raw);
    if (!h) throw new VaultError('Гипотеза изменилась в Obsidian. Обновите страницу.', 'conflict');
    await this.vault.transform(path, (s) => {
      const lines = s.split('\n');
      if (lines[line] !== raw) throw new VaultError('Гипотеза изменилась в Obsidian. Обновите страницу.', 'conflict');
      lines[line] = `${raw.match(/^\s*[-*]\s+/)![0]}${STATUS_MARK[status]} ${h.text}`;
      return lines.join('\n');
    });
    return this.hypotheses(path);
  }

  async addJournal(path: string, text: string, date?: string | null): Promise<CycleJournalEntry[]> {
    this.find(path);
    const t = oneLine(text);
    if (!t) throw new VaultError('Запись пустая', 'invalid');
    const d = date && isIsoDate(date) ? date : this.life.today;
    await this.vault.transform(path, (s) => appendToSection(s, 'Дневник цикла', `- ${d} · ${t}`).text);
    return this.journal(path);
  }

  async saveSection(path: string, section: CycleSection, content: string): Promise<{ ok: true }> {
    this.find(path);
    const heading = CYCLE_SECTIONS[section];
    if (!heading) throw new VaultError('Эту секцию нельзя менять', 'invalid');
    await this.vault.transform(path, (s) => setSectionText(s, heading, content));
    return { ok: true };
  }

  async setMainGoal(path: string, text: string | null): Promise<CycleDTO> {
    this.find(path);
    const t = text ? oneLine(text) : '';
    await this.vault.updateProperties(path, t ? { main_goal: t } : {}, t ? [] : ['main_goal']);
    return this.find(path);
  }
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[«»"]/g, '').replace(/\s+/g, ' ').trim();
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

