/**
 * Чтение и обучение.
 *
 *   type: book / article / video / course — материал: статус, автор, ссылка,
 *       прогресс (страницы, уроки или %), оценка; секции «Конспект», «Цитаты»,
 *       «Выводы» и «Действия» (практические действия — обычные задачи Obsidian,
 *       они попадают в «Сегодня», бэклог и могут уйти в Todoist).
 *   type: skill — навык или язык: уровень, цель, часы практики и журнал занятий.
 */
import { addDays } from './dates.ts';
import { EntityModule, fmDate, fmEnum, fmNum, fmStr, parseDatedLines, parseNumber, type EntitySpec, type Ref } from './entity-kit.ts';
import { appendToSection, getSectionText } from './markdown.ts';
import { splitFrontmatter } from './frontmatter.ts';
import { VaultError, mediaKind, type Note } from './vault.ts';
import type { Readable } from 'node:stream';
import type { Life, TaskDTO } from './life.ts';
import { readAudioChapters } from './audio-chapters.ts';

export const MATERIAL_TYPES = ['book', 'article', 'video', 'course'] as const;
export type MaterialType = (typeof MATERIAL_TYPES)[number];
export const MATERIAL_TYPE_LABEL: Record<MaterialType, string> = { book: 'Книга', article: 'Статья', video: 'Видео', course: 'Курс' };
export const BOOK_FORMATS = ['paper', 'ebook', 'audio'] as const;
export type BookFormat = (typeof BOOK_FORMATS)[number];
export const LEARN_STATUSES = ['want', 'active', 'paused', 'done', 'dropped'] as const;
export type LearnStatus = (typeof LEARN_STATUSES)[number];

/** Предел размера одного файла: 4 ГБ (лекция или курс в хорошем качестве). */
export const MAX_MEDIA_BYTES = 4 * 1024 ** 3;

export interface MediaItemDTO {
  /** audio / video — файл в хранилище; embed — видео YouTube/Rutube/Vimeo; link — прочая ссылка. */
  kind: 'audio' | 'video' | 'embed' | 'link';
  title: string;
  file: string | null;
  url: string | null;
  embed: string | null;
  line: number;
  raw: string;
  missing: boolean;
}

/** Адрес встраиваемого плеера для YouTube, Rutube и Vimeo. */
export function videoEmbed(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www\.|m\.)/, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0] || null;
  else if (host === 'youtube.com' || host === 'music.youtube.com') {
    id = u.searchParams.get('v') ?? (/^\/(?:shorts|live|embed)\/([\w-]+)/.exec(u.pathname)?.[1] ?? null);
  }
  if (id && /^[\w-]{6,20}$/.test(id)) {
    const t = Number.parseInt(u.searchParams.get('t') ?? u.searchParams.get('start') ?? '', 10);
    return `https://www.youtube-nocookie.com/embed/${id}${t > 0 ? `?start=${t}` : ''}`;
  }
  if (host === 'rutube.ru') {
    const r = /^\/video\/([0-9a-f]{20,40})/.exec(u.pathname)?.[1];
    if (r) return `https://rutube.ru/play/embed/${r}`;
  }
  if (host === 'vimeo.com') {
    const v = /^\/(\d+)/.exec(u.pathname)?.[1];
    if (v) return `https://player.vimeo.com/video/${v}`;
  }
  return null;
}

export interface ChapterNoteDTO {
  line: number;
  raw: string;
  text: string;
}

export interface ChapterDTO {
  index: number;
  title: string;
  /** Прочитана или прослушана. */
  done: boolean;
  /** Своё аудио главы (путь в хранилище). */
  file: string | null;
  /** Начало главы в общем аудиофайле книги, секунды. */
  start: number | null;
  page: number | null;
  line: number;
  raw: string;
  missing: boolean;
  notes: ChapterNoteDTO[];
}

export interface ChaptersDTO {
  format: BookFormat | null;
  chapters: ChapterDTO[];
  /** Общий аудиофайл книги, к которому относятся главы-отметки времени. */
  mainFile: string | null;
  done: number;
  total: number;
}

const CHAPTERS_HEADING = 'Главы';
const TIME_RE = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})$/;

/** 75 → «1:15», 3725 → «1:02:05». */
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

export function parseClock(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  const m = TIME_RE.exec(String(v).trim());
  if (!m) return null;
  if (m[1] !== undefined && Number(m[2]) > 59) return null;
  if (Number(m[3]) > 59) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** Строка главы: «- ✓ 1:02:03 · Название · с. 45 · ![[файл.mp3]]» (все части, кроме названия, необязательны). */
export function parseChapterLine(raw: string): { done: boolean; title: string; start: number | null; page: number | null; embed: string | null } | null {
  const m = /^[-*+]\s+(.*)$/.exec(raw);
  if (!m || /^\[.\]\s/.test(m[1]!)) return null;
  let rest = m[1]!.trim();
  const done = /^[✓✔]\s*/.test(rest);
  rest = rest.replace(/^[✓✔]\s*/, '');
  let start: number | null = null;
  let page: number | null = null;
  let embed: string | null = null;
  const titleParts: string[] = [];
  for (const part of rest.split(/\s+·\s+/)) {
    const p = part.trim();
    const e = /^!\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]$/.exec(p);
    if (e && !embed) embed = e[1]!.trim();
    else if (start === null && !titleParts.length && TIME_RE.test(p)) start = parseClock(p);
    else if (page === null && /^с\.\s*\d+$/i.test(p)) page = Number(/\d+/.exec(p)![0]);
    else if (p) titleParts.push(p);
  }
  const title = titleParts.join(' · ') || (embed ? embed.split('/').pop()!.replace(/\.[^.]+$/, '') : '');
  return title || embed ? { done, title, start, page, embed } : null;
}

export function chapterLine(c: { done?: boolean; title: string; start?: number | null; page?: number | null; embed?: string | null }): string {
  const parts = [c.start !== null && c.start !== undefined ? fmtClock(c.start) : null, c.title, c.page ? `с. ${c.page}` : null, c.embed ? `![[${c.embed}]]` : null].filter(Boolean);
  return `- ${c.done ? '✓ ' : ''}${parts.join(' · ')}`;
}

function cleanTitle(t: string): string {
  return t.replace(/[\r\n]+/g, ' ').replace(/\s+·\s+/g, ' — ').replace(/!\[\[|\]\]/g, '').replace(/\s+/g, ' ').trim();
}

export interface LearningItemDTO {
  path: string;
  title: string;
  type: MaterialType;
  /** Формат книги: бумажная, электронная, аудио (у остальных материалов — null). */
  format: BookFormat | null;
  status: LearnStatus;
  author: string | null;
  url: string | null;
  total: number | null;
  progress: number | null;
  percent: number;
  unit: string;
  started: string | null;
  finished: string | null;
  rating: number | null;
  skill: Ref | null;
  project: Ref | null;
  goal: Ref | null;
  quotes: number;
  openActions: number;
  hasSummary: boolean;
  mtimeMs: number;
}

export interface SkillDTO {
  path: string;
  title: string;
  kind: 'skill' | 'language';
  level: string | null;
  target: string | null;
  status: 'active' | 'paused' | 'done';
  hours: number;
  weeklyMinutes: number | null;
  /** Минуты занятий за последние 7 дней (по журналу). */
  minutes7: number;
  lastSession: string | null;
  goal: Ref | null;
  materials: Array<{ path: string; title: string; status: LearnStatus }>;
}

export interface QuoteDTO {
  text: string;
  path: string;
  title: string;
  author: string | null;
}

const LABELS: Record<string, string> = {
  status: 'Статус', author: 'Автор', url: 'Ссылка', total: 'Всего (страниц, уроков)', progress: 'Пройдено', started: 'Начато', format: 'Формат',
  finished: 'Закончено', rating: 'Оценка', skill: 'Навык', project: 'Проект', goal: 'Цель', kind: 'Вид', level: 'Уровень',
  target_level: 'Целевой уровень', hours: 'Часов практики', weekly_minutes: 'Цель, минут в неделю', unit: 'Единица',
};

const MATERIAL_SECTIONS = { summary: 'Конспект', quotes: 'Цитаты', takeaways: 'Выводы' };

export class Learning extends EntityModule {
  protected specs: Record<string, EntitySpec>;

  constructor(life: Life) {
    super(life);
    const f = () => this.vault.folders.learning;
    const folderName: Record<MaterialType, string> = { book: 'Книги', article: 'Статьи', video: 'Видео', course: 'Курсы' };
    const material = (type: MaterialType): EntitySpec => ({
      folder: () => `${f()}/${folderName[type]}`,
      fields: {
        status: { enum: LEARN_STATUSES }, author: 'text', url: 'url', total: 'count', progress: 'count', unit: { enum: ['pages', 'lessons', 'percent', 'minutes', 'chapters'] },
        ...(type === 'book' ? { format: { enum: BOOK_FORMATS } } : {}),
        started: 'date', finished: 'date', rating: 'rating', skill: 'link', project: 'link', goal: 'link',
      },
      labels: LABELS,
      create: ({ fm, text, today }) => {
        fm.status ??= 'want';
        fm.unit ??= type === 'book' ? (fm.format === 'audio' ? 'chapters' : 'pages') : type === 'course' ? 'lessons' : 'percent';
        if (fm.status === 'active') fm.started ??= today;
        if (fm.status === 'done') fm.finished ??= today;
        const chapters = type === 'book' ? '## Главы\n\n' : '';
        return { body: `${text ? text + '\n\n' : ''}${chapters}## Конспект\n\n## Цитаты\n\n## Выводы\n\n## Действия\n` };
      },
      sections: MATERIAL_SECTIONS,
    });
    this.specs = {
      book: material('book'),
      article: material('article'),
      video: material('video'),
      course: material('course'),
      skill: {
        folder: () => `${f()}/Навыки`,
        fields: {
          kind: { enum: ['skill', 'language'] }, level: 'text', target_level: 'text', status: { enum: ['active', 'paused', 'done'] },
          hours: 'decimal', weekly_minutes: 'number', goal: 'link', project: 'link',
        },
        labels: LABELS,
        create: ({ fm, text }) => {
          fm.kind ??= 'skill';
          fm.status ??= 'active';
          fm.hours ??= 0;
          return { body: `## Зачем\n${text}\n\n## Журнал\n\n## Задачи\n` };
        },
        sections: { why: 'Зачем' },
      },
    };
  }

  item(n: Note): LearningItemDTO {
    const fm = n.frontmatter;
    const type = n.type as MaterialType;
    const total = fmNum(fm.total);
    const progress = fmNum(fm.progress);
    const unit = fmStr(fm.unit) ?? (type === 'book' ? 'pages' : type === 'course' ? 'lessons' : 'percent');
    const status = n.para === 'archive' ? 'done' : fmEnum(fm.status, LEARN_STATUSES, 'want');
    let percent = 0;
    if (status === 'done') percent = 100;
    else if (unit === 'percent' && progress !== null) percent = Math.min(100, progress);
    else if (total && progress !== null) percent = Math.min(100, Math.round((progress / total) * 100));
    return {
      path: n.path,
      title: n.title,
      type,
      format: type === 'book' && (BOOK_FORMATS as readonly string[]).includes(String(fm.format)) ? (fm.format as BookFormat) : null,
      status,
      author: fmStr(fm.author),
      url: fmStr(fm.url),
      total,
      progress,
      percent,
      unit,
      started: fmDate(fm.started),
      finished: fmDate(fm.finished),
      rating: fmNum(fm.rating),
      skill: this.ref(n, 'skill'),
      project: this.ref(n, 'project'),
      goal: this.ref(n, 'goal'),
      quotes: parseQuotes(getSectionText(n.body, ['Цитаты', 'Quotes']) ?? '').length,
      openActions: n.tasks.filter((t) => t.status === 'open' || t.status === 'in_progress').length,
      hasSummary: !!(getSectionText(n.body, ['Конспект', 'Summary']) ?? '').trim(),
      mtimeMs: n.mtimeMs,
    };
  }

  items(): LearningItemDTO[] {
    const rank: Record<LearnStatus, number> = { active: 0, want: 1, paused: 2, done: 3, dropped: 4 };
    return MATERIAL_TYPES.flatMap((t) => this.vault.byType(t))
      .map((n) => this.item(n))
      .sort((a, b) => rank[a.status] - rank[b.status] || (b.finished ?? '').localeCompare(a.finished ?? '') || b.mtimeMs - a.mtimeMs);
  }

  skill(n: Note): SkillDTO {
    const fm = n.frontmatter;
    const journal = parseJournal(getSectionText(n.body, ['Журнал', 'Journal']) ?? '');
    const since = addDays(this.today, -7);
    return {
      path: n.path,
      title: n.title,
      kind: fmEnum(fm.kind, ['skill', 'language'] as const, 'skill'),
      level: fmStr(fm.level),
      target: fmStr(fm.target_level),
      status: fmEnum(fm.status, ['active', 'paused', 'done'] as const, 'active'),
      hours: fmNum(fm.hours) ?? 0,
      weeklyMinutes: fmNum(fm.weekly_minutes),
      minutes7: journal.filter((j) => j.date > since && j.date <= this.today).reduce((s, j) => s + j.minutes, 0),
      lastSession: journal[0]?.date ?? null,
      goal: this.ref(n, 'goal'),
      materials: MATERIAL_TYPES.flatMap((t) => this.vault.byType(t))
        .filter((m) => m.links.some((l) => l.key === 'skill' && l.resolved === n.path))
        .map((m) => ({ path: m.path, title: m.title, status: this.item(m).status })),
    };
  }

  skills(): SkillDTO[] {
    return this.vault
      .byType('skill')
      .filter((n) => n.para !== 'archive')
      .map((n) => this.skill(n))
      .sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) || a.title.localeCompare(b.title, 'ru'));
  }

  quotes(): QuoteDTO[] {
    return MATERIAL_TYPES.flatMap((t) => this.vault.byType(t)).flatMap((n) =>
      parseQuotes(getSectionText(n.body, ['Цитаты', 'Quotes']) ?? '').map((q) => ({ text: q, path: n.path, title: n.title, author: fmStr(n.frontmatter.author) })),
    );
  }

  detail(rel: string) {
    const n = this.vault.require(rel);
    if (n.type === 'skill') {
      return {
        type: 'skill' as const,
        ...this.skill(n),
        why: this.section(n, ['Зачем', 'Why']),
        journal: parseJournal(this.section(n, ['Журнал', 'Journal'])),
        tasks: this.life.tasks('all').filter((t) => t.path === n.path),
        related: this.life.related(n),
      };
    }
    if (!(MATERIAL_TYPES as readonly string[]).includes(n.type)) throw new VaultError('Это не запись раздела «Чтение и обучение»', 'invalid');
    const actions: TaskDTO[] = this.life.tasks('all').filter((t) => t.path === n.path);
    return {
      ...this.item(n),
      summary: this.section(n, ['Конспект', 'Summary']),
      quotesText: this.section(n, ['Цитаты', 'Quotes']),
      quoteList: parseQuotes(this.section(n, ['Цитаты', 'Quotes'])),
      takeaways: this.section(n, ['Выводы', 'Takeaways']),
      actions,
      related: this.life.related(n),
    };
  }

  /** Прогресс чтения или прохождения; при 100% материал отмечается прочитанным. */
  async setProgress(rel: string, input: { progress?: unknown; status?: string | null }) {
    const n = this.requireType(rel, [...MATERIAL_TYPES], 'материал для изучения');
    const it = this.item(n);
    const set: Record<string, unknown> = {};
    if (input.progress !== undefined && input.progress !== null && input.progress !== '') {
      const p = parseNumber(input.progress);
      if (p === null || p < 0) throw new VaultError('Прогресс — неотрицательное число', 'invalid');
      const max = it.unit === 'percent' ? 100 : it.total;
      if (max !== null && p > max) throw new VaultError(`Прогресс не может быть больше ${max}`, 'invalid');
      set.progress = Math.round(p);
      if ((max !== null && p >= max) && it.status !== 'done') set.status = 'done';
      else if (it.status === 'want' || it.status === 'paused') set.status = 'active';
    }
    if (input.status) {
      if (!(LEARN_STATUSES as readonly string[]).includes(input.status)) throw new VaultError('Недопустимый статус', 'invalid');
      set.status = input.status;
    }
    if (set.status === 'active' && !it.started) set.started = this.today;
    if (set.status === 'done') {
      if (!it.finished) set.finished = this.today;
      if (!it.started) set.started = this.today;
      if (it.unit === 'percent') set.progress = 100;
      else if (it.total !== null) set.progress = it.total;
    }
    await this.vault.updateProperties(rel, set);
    return this.item(this.vault.require(rel));
  }

  async addQuote(rel: string, input: { text: string; page?: string | null; chapter?: string | null }) {
    this.requireType(rel, [...MATERIAL_TYPES], 'материал для изучения');
    const text = String(input.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) throw new VaultError('Введите текст цитаты', 'invalid');
    const where = [input.chapter?.trim() ? `гл. ${cleanTitle(input.chapter).replace(/[()]/g, '')}` : null, input.page?.trim() ? `с. ${input.page.trim().replace(/\s+/g, ' ')}` : null].filter(Boolean);
    const page = where.length ? ` (${where.join(', ')})` : '';
    // Пустая строка отделяет цитаты друг от друга: иначе Obsidian склеит их в одну.
    await this.vault.transform(rel, (t) => {
      const existing = getSectionText(t, ['Цитаты', 'Quotes']) ?? '';
      return appendToSection(t, 'Цитаты', `${existing.trim() ? '\n' : ''}> ${text}${page}`).text;
    });
    return this.item(this.vault.require(rel));
  }

  // ---------- Медиа: аудио, видео и ссылки на видео ----------

  private requireMediaOwner(rel: string): Note {
    return this.requireType(rel, [...MATERIAL_TYPES, 'skill'], 'материал или навык');
  }

  /** Аудио и видео заметки: вложения ![[файл]] в любом разделе и ссылки из раздела «Медиа». */
  async media(rel: string): Promise<MediaItemDTO[]> {
    this.requireMediaOwner(rel);
    const out: MediaItemDTO[] = [];
    for (const sec of await this.vault.noteLines(rel)) {
      if (sec.heading.trim().toLowerCase() === CHAPTERS_HEADING.toLowerCase()) continue; // аудио глав — в карточке «Главы»
      const isMedia = /^(медиа|media|видео и аудио|аудио и видео)$/i.test(sec.heading.trim());
      for (const it of sec.items) {
        for (const m of it.raw.matchAll(/!\[\[([^\]|#]+)(?:\|([^\]]*))?\]\]/g)) {
          const name = m[1]!.trim();
          const kind = mediaKind(name);
          if (!kind) continue;
          const file = await this.vault.findAsset(name, rel);
          const title = (m[2]?.trim() || name.split('/').pop()!.replace(/\.[^.]+$/, '')).trim();
          out.push({ kind, title, file, url: null, embed: null, line: it.line, raw: it.raw, missing: !file });
        }
        if (!isMedia) continue;
        const urlMatch = /(https?:\/\/[^\s)>\]]+)/.exec(it.raw);
        if (!urlMatch) continue;
        const url = urlMatch[1]!;
        const md = /\[([^\]]+)\]\(https?:/.exec(it.raw);
        const text = it.raw.replace(/^\s*[-*+]\s+/, '').replace(/\[([^\]]+)\]\([^)]*\)/, '$1').replace(url, '').replace(/[\s·—:-]+$/, '').trim();
        const embed = videoEmbed(url);
        out.push({ kind: embed ? 'embed' : 'link', title: md?.[1] ?? (text || url), file: null, url, embed, line: it.line, raw: it.raw, missing: false });
      }
    }
    return out;
  }

  /** Прикрепляет загруженный файл: сохраняет в папку вложений и пишет ![[файл]] в раздел «Медиа». */
  async attachMedia(rel: string, name: string, data: Readable, title?: string | null, opts: { asChapter?: boolean } = {}): Promise<MediaItemDTO[]> {
    const n = this.requireMediaOwner(rel);
    if (opts.asChapter && n.type !== 'book') throw new VaultError('Главы есть только у книг', 'invalid');
    const saved = await this.vault.saveAttachment(name, data, MAX_MEDIA_BYTES);
    const fileName = saved.path.split('/').pop()!;
    if (opts.asChapter) {
      const chapterTitle = cleanTitle(title?.trim() || name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ')) || fileName;
      await this.vault.transform(rel, (t) => appendToSection(t, CHAPTERS_HEADING, chapterLine({ title: chapterTitle, embed: fileName })).text);
      await this.syncChapterProgress(rel, true);
      return this.media(rel);
    }
    const alias = title?.trim() ? `|${title.trim().replace(/[\]|\n]/g, ' ')}` : '';
    await this.vault.transform(rel, (t) => appendToSection(t, 'Медиа', `- ![[${fileName}${alias}]]`).text);
    return this.media(rel);
  }

  // ---------- Главы книги ----------

  private requireBook(rel: string): Note {
    return this.requireType(rel, 'book', 'книга');
  }

  /** Главы из раздела «Главы»: пункты списка; вложенные пункты под главой — заметки к ней. */
  async chapters(rel: string): Promise<ChaptersDTO> {
    const n = this.requireBook(rel);
    const sec = (await this.vault.noteLines(rel)).find((x) => x.heading.trim().toLowerCase() === CHAPTERS_HEADING.toLowerCase());
    const chapters: ChapterDTO[] = [];
    for (const it of sec?.items ?? []) {
      const indented = /^(\s{2,}|\t)/.test(it.raw);
      if (indented) {
        const last = chapters[chapters.length - 1];
        const text = it.raw.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)?/, '').trim();
        if (last && text) last.notes.push({ line: it.line, raw: it.raw, text });
        continue;
      }
      const c = parseChapterLine(it.raw);
      if (!c) continue;
      let file: string | null = null;
      let missing = false;
      if (c.embed && mediaKind(c.embed)) {
        file = await this.vault.findAsset(c.embed, rel);
        missing = !file;
      }
      chapters.push({ index: chapters.length, title: c.title, done: c.done, file, start: c.start, page: c.page, line: it.line, raw: it.raw, missing, notes: [] });
    }
    const audio = (await this.media(rel)).find((m) => m.kind === 'audio' && m.file);
    const format = this.item(n).format;
    return { format, chapters, mainFile: audio?.file ?? null, done: chapters.filter((c) => c.done).length, total: chapters.length };
  }

  /**
   * Прогресс по главам: если книга считается в главах (или прогресс ещё не начат
   * и главы только появились), «всего» и «пройдено» = число глав и отмеченных.
   */
  private async syncChapterProgress(rel: string, adopt = false): Promise<void> {
    const n = this.vault.require(rel);
    const it = this.item(n);
    if (it.unit !== 'chapters' && !(adopt && !it.progress)) return;
    const ch = await this.chapters(rel);
    const set: Record<string, unknown> = { unit: 'chapters', progress: ch.done };
    const unset: string[] = [];
    if (ch.total) set.total = ch.total;
    else unset.push('total');
    if (ch.total && ch.done >= ch.total) {
      if (it.status !== 'done') set.status = 'done';
      set.finished = it.finished ?? this.today;
      set.started = it.started ?? this.today;
    } else if (ch.done > 0) {
      if (it.status !== 'active' && it.status !== 'dropped') set.status = 'active';
      if (it.status === 'done') unset.push('finished');
      set.started = it.started ?? this.today;
    } else if (ch.total && it.status === 'done') {
      set.status = 'active';
      unset.push('finished');
    }
    await this.vault.updateProperties(rel, set as never, unset);
  }

  private async findChapter(rel: string, input: { line: number; raw: string }): Promise<ChapterDTO> {
    const ch = (await this.chapters(rel)).chapters;
    const c = ch.find((x) => x.line === input.line && x.raw === input.raw) ?? (ch.filter((x) => x.raw === input.raw).length === 1 ? ch.find((x) => x.raw === input.raw) : undefined);
    if (!c) throw new VaultError('Глава изменилась в Obsidian. Обновите страницу.', 'conflict');
    return c;
  }

  async addChapter(rel: string, input: { title: string; start?: unknown; page?: unknown }): Promise<ChaptersDTO> {
    this.requireBook(rel);
    const title = cleanTitle(String(input.title ?? ''));
    if (!title) throw new VaultError('Введите название главы', 'invalid');
    const start = parseClock(input.start);
    if (input.start !== undefined && input.start !== null && input.start !== '' && start === null) throw new VaultError('Время главы — в виде 12:30 или 1:02:03', 'invalid');
    const page = input.page === undefined || input.page === null || input.page === '' ? null : parseNumber(input.page);
    if (page !== null && (page < 1 || !Number.isInteger(page))) throw new VaultError('Страница — целое число', 'invalid');
    await this.vault.transform(rel, (t) => appendToSection(t, CHAPTERS_HEADING, chapterLine({ title, start, page })).text);
    await this.syncChapterProgress(rel, true);
    return this.chapters(rel);
  }

  /** Отметка «прочитано/прослушано» у главы. */
  async setChapterDone(rel: string, input: { line: number; raw: string; done: boolean }): Promise<ChaptersDTO> {
    this.requireBook(rel);
    const c = await this.findChapter(rel, input);
    if (c.done !== input.done) {
      const p = parseChapterLine(c.raw)!;
      await this.vault.editLine(rel, c.line, c.raw, chapterLine({ ...p, done: input.done }));
      await this.syncChapterProgress(rel);
    }
    return this.chapters(rel);
  }

  async renameChapter(rel: string, input: { line: number; raw: string; title: string; start?: unknown; page?: unknown }): Promise<ChaptersDTO> {
    this.requireBook(rel);
    const c = await this.findChapter(rel, input);
    const title = cleanTitle(String(input.title ?? ''));
    if (!title) throw new VaultError('Введите название главы', 'invalid');
    const p = parseChapterLine(c.raw)!;
    const start = input.start === undefined ? p.start : parseClock(input.start);
    if (input.start !== undefined && input.start !== null && input.start !== '' && start === null) throw new VaultError('Время главы — в виде 12:30 или 1:02:03', 'invalid');
    const page = input.page === undefined ? p.page : input.page === null || input.page === '' ? null : parseNumber(input.page);
    await this.vault.editLine(rel, c.line, c.raw, chapterLine({ ...p, title, start, page }));
    return this.chapters(rel);
  }

  /** Заметка к главе — вложенный пункт под строкой главы. */
  async addChapterNote(rel: string, input: { line: number; raw: string; text: string }): Promise<ChaptersDTO> {
    this.requireBook(rel);
    const c = await this.findChapter(rel, input);
    const text = String(input.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) throw new VaultError('Введите текст заметки', 'invalid');
    const after = c.notes.length ? c.notes[c.notes.length - 1]!.line : c.line;
    await this.vault.insertLine(rel, after + 1, `  - ${text}`);
    return this.chapters(rel);
  }

  /** Удаляет главу вместе с заметками к ней; возвращает удалённые строки для «Отменить». */
  async removeChapter(rel: string, input: { line: number; raw: string }): Promise<{ line: number; lines: string[]; trashed: { from: string; to: string } | null }> {
    this.requireBook(rel);
    const c = await this.findChapter(rel, input);
    const lines = [c.raw, ...c.notes.map((x) => x.raw)];
    const count = c.notes.length ? c.notes[c.notes.length - 1]!.line - c.line + 1 : 1;
    let removed: string[] = [];
    await this.vault.transform(rel, (t) => {
      const arr = t.split('\n');
      if ((arr[c.line] ?? '').replace(/\r$/, '') !== c.raw) throw new VaultError('Глава изменилась в Obsidian. Обновите страницу.', 'conflict');
      removed = arr.splice(c.line, count).map((l) => l.replace(/\r$/, ''));
      return arr.join('\n');
    });
    let trashed: { from: string; to: string } | null = null;
    if (c.file) {
      const name = c.file.split('/').pop()!;
      const usedElsewhere = this.vault.all().some((n) => n.body.includes(`[[${name}`) || n.body.includes(`[[${c.file}`));
      if (!usedElsewhere) trashed = await this.vault.trashAsset(c.file);
    }
    await this.syncChapterProgress(rel);
    return { line: c.line, lines: removed.length ? removed : lines, trashed };
  }

  async restoreChapter(rel: string, input: { line: number; lines: string[]; trashed?: { from: string; to: string } | null }): Promise<ChaptersDTO> {
    this.requireBook(rel);
    if (!input.lines.length || input.lines.some((l) => typeof l !== 'string' || /[\r\n]/.test(l) || /^#{1,6}\s/.test(l))) throw new VaultError('Некорректные строки', 'invalid');
    if (input.trashed) await this.vault.restoreAsset(input.trashed);
    await this.vault.transform(rel, (t) => {
      const { bodyLine } = splitFrontmatter(t);
      const arr = t.split('\n');
      arr.splice(Math.max(bodyLine, Math.min(input.line, arr.length)), 0, ...input.lines);
      return arr.join('\n');
    });
    await this.syncChapterProgress(rel);
    return this.chapters(rel);
  }

  /** Главы, записанные внутри аудиофайла (m4b, m4a, mp3), — как отметки времени. */
  async importChapters(rel: string, file?: string | null): Promise<ChaptersDTO & { imported: number }> {
    this.requireBook(rel);
    const current = await this.chapters(rel);
    if (current.total) throw new VaultError('У книги уже есть главы. Удалите их, чтобы прочитать главы из файла заново.', 'conflict');
    const target = file ?? current.mainFile;
    if (!target) throw new VaultError('Сначала прикрепите аудиофайл книги', 'invalid');
    const list = await readAudioChapters(this.vault.assetPath(target)).catch(() => []);
    if (!list.length) throw new VaultError('В этом файле нет глав. Добавьте их вручную или загрузите главы отдельными файлами.', 'not_found');
    await this.vault.transform(rel, (t) => {
      let out = t;
      for (const c of list) out = appendToSection(out, CHAPTERS_HEADING, chapterLine({ title: cleanTitle(c.title) || 'Глава', start: c.start })).text;
      return out;
    });
    await this.syncChapterProgress(rel, true);
    return { ...(await this.chapters(rel)), imported: list.length };
  }

  /** Ссылка на видео или аудио в интернете (YouTube, Rutube, Vimeo, подкаст…). */
  async addMediaLink(rel: string, input: { url: string; title?: string | null }): Promise<MediaItemDTO[]> {
    this.requireMediaOwner(rel);
    const url = String(input.url ?? '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new VaultError('Ссылка должна начинаться с http:// или https://', 'invalid');
    const title = input.title?.replace(/[\[\]\n]/g, ' ').replace(/\s+/g, ' ').trim();
    await this.vault.transform(rel, (t) => appendToSection(t, 'Медиа', title ? `- [${title}](${url})` : `- ${url}`).text);
    return this.media(rel);
  }

  /** Убирает медиа из заметки; файл вложения уходит в корзину Obsidian, если на него больше нет ссылок. */
  async removeMedia(rel: string, input: { line: number; raw: string }) {
    this.requireMediaOwner(rel);
    const items = await this.media(rel);
    const item = items.find((m) => m.raw === input.raw);
    if (!item) throw new VaultError('Запись изменилась в Obsidian. Обновите страницу.', 'conflict');
    const removed = await this.vault.editLine(rel, input.line, input.raw, null);
    let trashed: { from: string; to: string } | null = null;
    if (item.file) {
      const name = item.file.split('/').pop()!;
      const usedElsewhere = this.vault.all().some((n) => n.body.includes(`[[${name}`) || n.body.includes(`[[${item.file}`));
      if (!usedElsewhere) trashed = await this.vault.trashAsset(item.file);
    }
    return { path: rel, line: removed.line, raw: input.raw, trashed };
  }

  async restoreMedia(rel: string, input: { line: number; raw: string; trashed?: { from: string; to: string } | null }) {
    this.requireMediaOwner(rel);
    if (input.trashed) await this.vault.restoreAsset(input.trashed);
    await this.vault.insertLine(rel, input.line, input.raw);
    return this.media(rel);
  }

  /** Практическое действие из материала — задача в секции «Действия». */
  async addAction(rel: string, input: { text: string; due?: string | null }) {
    this.requireType(rel, [...MATERIAL_TYPES], 'материал для изучения');
    return this.life.createTask({ text: input.text, due: input.due ?? null, path: rel, section: 'Действия' });
  }

  /** Занятие по навыку: строка в журнале и часы практики. */
  async logSession(rel: string, input: { minutes: unknown; text?: string | null; date?: string | null }) {
    const n = this.requireType(rel, 'skill', 'навык');
    const minutes = parseNumber(input.minutes);
    if (minutes === null || minutes <= 0 || minutes > 24 * 60) throw new VaultError('Длительность — от 1 до 1440 минут', 'invalid');
    const date = this.checkDate(input.date, 'Дата');
    if (date > this.today) throw new VaultError('Занятие не может быть в будущем', 'invalid');
    const hours = Math.round(((fmNum(n.frontmatter.hours) ?? 0) + minutes / 60) * 100) / 100;
    await this.vault.updateProperties(rel, { hours });
    const note = input.text?.trim() ? ` · ${input.text.trim().replace(/\s+/g, ' ')}` : '';
    await this.vault.transform(rel, (t) => appendToSection(t, 'Журнал', `- ${date} · ${Math.round(minutes)} мин${note}`).text);
    return this.skill(this.vault.require(rel));
  }

  overview() {
    const items = this.items();
    const year = this.today.slice(0, 4);
    const skills = this.skills();
    return {
      today: this.today,
      items,
      skills,
      quotes: this.quotes(),
      stats: {
        active: items.filter((i) => i.status === 'active').length,
        want: items.filter((i) => i.status === 'want').length,
        doneThisYear: items.filter((i) => i.status === 'done' && i.finished?.startsWith(year)).length,
        booksThisYear: items.filter((i) => i.type === 'book' && i.status === 'done' && i.finished?.startsWith(year)).length,
        minutes7: skills.reduce((s, x) => s + x.minutes7, 0),
        openActions: items.reduce((s, i) => s + i.openActions, 0),
      },
    };
  }
}

export function parseQuotes(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (cur.length) out.push(cur.join(' ').trim());
    cur = [];
  };
  for (const line of text.split('\n')) {
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      if (q[1]!.trim()) cur.push(q[1]!.trim());
      else flush();
      continue;
    }
    flush();
    const li = /^\s*[-*]\s+(.+)$/.exec(line);
    if (li && !/^\[[ xX/-]\]/.test(li[1]!)) out.push(li[1]!.trim());
  }
  flush();
  return out.filter(Boolean);
}

export function parseJournal(text: string): Array<{ date: string; minutes: number; text: string }> {
  return parseDatedLines(text).map((e) => {
    const m = /^(\d+)\s*(?:мин|min|м)\.?\s*(?:[·—–-]\s*)?(.*)$/i.exec(e.text);
    return { date: e.date, minutes: m ? Number(m[1]) : 0, text: m ? m[2]!.trim() : e.text };
  });
}

export function isMaterialType(t: string): t is MaterialType {
  return (MATERIAL_TYPES as readonly string[]).includes(t);
}

