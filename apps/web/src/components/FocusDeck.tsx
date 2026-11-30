import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { api, type CycleDetail, type Dashboard, type TaskDTO } from '../api.ts';
import { AddTaskInline, TaskList } from './TaskList.tsx';
import { Empty, PHASE_COLORS, TYPE_LABEL, noteHref, plural, useToast } from './ui.tsx';

type Slide = { id: string; label: string; peek: ReactNode; tone: string; body: ReactNode };

/**
 * Листаемые карточки главной, как в референсе: в центре — активная карточка,
 * по бокам — превью соседних. Листаются стрелками, кнопками внизу, клавишами ← → и свайпом.
 */
export function FocusDeck({ d }: { d: Dashboard }) {
  const slides: Slide[] = [
    {
      id: 'today',
      label: 'Сегодня',
      tone: 'peek-light',
      peek: <PeekBig value={String(d.todayTasks.length + d.overdue.length)} caption="в фокусе сегодня" />,
      body: <TodaySlide d={d} />,
    },
  ];
  if (d.cycle) {
    slides.push({
      id: 'cycle',
      label: 'Цикл',
      tone: 'peek-dark',
      peek: <PeekBig value={`${d.cycle.week}/${d.cycle.weeks}`} caption="неделя цикла" />,
      body: <CycleSlide d={d} />,
    });
  }
  const [i, setI] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('focus-deck') ?? 0);
      return Number.isFinite(saved) ? saved : 0;
    } catch {
      return 0;
    }
  });
  const idx = Math.min(Math.max(0, i), slides.length - 1);
  const go = (n: number) => {
    const next = (n + slides.length) % slides.length;
    setI(next);
    try {
      localStorage.setItem('focus-deck', String(next));
    } catch {
      /* нет доступа к хранилищу браузера — просто не запоминаем */
    }
  };
  const ref = useRef<HTMLDivElement>(null);
  const touch = useRef<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
      if (e.key === 'ArrowLeft') go(idx - 1);
      else if (e.key === 'ArrowRight') go(idx + 1);
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  });

  // Превью соседей без зацикливания: слева — предыдущая, справа — следующая.
  const prev = idx > 0 ? slides[idx - 1]! : null;
  const next = idx < slides.length - 1 ? slides[idx + 1]! : null;
  const cur = slides[idx]!;

  return (
    <div
      className="deck"
      ref={ref}
      role="region"
      aria-roledescription="карусель"
      aria-label="Фокус дня"
      tabIndex={-1}
      onTouchStart={(e) => (touch.current = e.touches[0]!.clientX)}
      onTouchEnd={(e) => {
        if (touch.current === null) return;
        const dx = e.changedTouches[0]!.clientX - touch.current;
        touch.current = null;
        if (Math.abs(dx) > 60) go(idx + (dx < 0 ? 1 : -1));
      }}
    >
      <div className="deck-stage">
        {prev && (
          <button className={`deck-peek left ${prev.tone}`} onClick={() => go(idx - 1)} aria-label={`Показать: ${prev.label}`}>
            {prev.peek}
            <span className="peek-label">{prev.label}</span>
          </button>
        )}
        <div className="deck-card" role="group" aria-roledescription="карточка" aria-label={cur.label} key={cur.id}>
          {cur.body}
        </div>
        {next && (
          <button className={`deck-peek right ${next.tone}`} onClick={() => go(idx + 1)} aria-label={`Показать: ${next.label}`}>
            {next.peek}
            <span className="peek-label">{next.label}</span>
          </button>
        )}
      </div>
      {slides.length > 1 && (
        <div className="deck-nav">
          <button className="btn small icon" onClick={() => go(idx - 1)} aria-label="Предыдущая карточка">
            <ChevronLeft size={14} />
          </button>
          <div className="tabs" role="tablist" aria-label="Карточки">
            {slides.map((s, k) => (
              <button key={s.id} role="tab" aria-selected={k === idx} className={k === idx ? 'on' : ''} onClick={() => go(k)}>
                {s.label}
              </button>
            ))}
          </div>
          <button className="btn small icon" onClick={() => go(idx + 1)} aria-label="Следующая карточка">
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

function PeekBig({ value, caption }: { value: string; caption: string }) {
  return (
    <span className="peek-big">
      <b>{value}</b>
      <small>{caption}</small>
    </span>
  );
}

const IMPORTANT = new Set(['highest', 'high']);

function TodaySlide({ d }: { d: Dashboard }) {
  const events = [...d.todayEvents].sort((a, b) => ((a.kind === 'event' && a.time) || '99').localeCompare((b.kind === 'event' && b.time) || '99'));
  const prio = d.todayTasks.filter((t) => IMPORTANT.has(t.priority));
  const rest = d.todayTasks.filter((t) => !IMPORTANT.has(t.priority));
  const focus = d.todayTasks.length + d.overdue.length;
  return (
    <div className="slide">
      <div className="slide-head">
        <div>
          <div className="slide-title">Сегодня</div>
          <div className="small muted">
            {d.todayTasks.length} {plural(d.todayTasks.length, 'задача', 'задачи', 'задач')} · {events.length} {plural(events.length, 'событие', 'события', 'событий')}
          </div>
        </div>
        <Link to="/today?view=week" className="btn small primary">
          <CalendarDays size={14} /> Календарь
        </Link>
      </div>
      <div className="slide-scroll">
        {events.length > 0 && (
          <Group title="Расписание" n={events.length}>
            <ul className="sched">
              {events.map((e, k) => (
                <li key={k}>
                  <Link to={noteHref(e.path)}>
                    <span className="sched-time">{e.kind === 'event' && e.time ? e.time : 'весь день'}</span>
                    <span className="sched-title">{e.title}</span>
                    <span className="chip">{e.kind === 'deadline' ? 'Срок' : TYPE_LABEL[e.kind === 'event' ? e.noteType : 'note'] ?? 'Событие'}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Group>
        )}
        {prio.length > 0 && (
          <Group title="Приоритет" n={prio.length}>
            <TaskList tasks={prio} today={d.today} />
          </Group>
        )}
        {rest.length > 0 && (
          <Group title="Задачи" n={rest.length}>
            <TaskList tasks={rest} today={d.today} />
          </Group>
        )}
        {d.overdue.length > 0 && (
          <Group title="Просрочено" n={d.overdue.length} tone="var(--red)">
            <TaskList tasks={d.overdue} today={d.today} />
          </Group>
        )}
        {focus === 0 && events.length === 0 && (
          <Empty title="На сегодня ничего не запланировано">
            Добавьте задачу ниже или возьмите что-то из <Link to="/backlog">бэклога</Link>.
          </Empty>
        )}
        <AddTaskInline due={d.today} placeholder="Задача на сегодня…" />
      </div>
      <div className="slide-foot">
        <div>
          <div className="small" style={{ fontWeight: 500 }}>Сегодня в фокусе</div>
          <div className="small muted">
            {plural(focus, 'задача осталась', 'задачи осталось', 'задач осталось')} · {events.length} {plural(events.length, 'событие', 'события', 'событий')}
          </div>
          <div className="focus-num">{focus}</div>
        </div>
        {d.overdue.length > 0 && (
          <div className="focus-side" style={{ color: 'var(--red)' }}>
            <b>{d.overdue.length}</b>
            <div className="small">просрочено</div>
          </div>
        )}
      </div>
    </div>
  );
}

function Group({ title, n, tone, children }: { title: string; n: number; tone?: string; children: ReactNode }) {
  return (
    <div className="slide-group">
      <div className="small slide-group-title" style={tone ? { color: tone } : undefined}>
        {title} <span className="muted">{n}</span>
      </div>
      {children}
    </div>
  );
}

function CycleSlide({ d }: { d: Dashboard }) {
  const c = d.cycle!;
  const q = useQuery({ queryKey: ['cycle', c.path], queryFn: () => api.get<CycleDetail>(`/api/cycle?path=${encodeURIComponent(c.path)}`) });
  const curIdx = c.phases.findIndex((p) => p.current);
  const phase = q.data?.phases.find((p) => p.current) ?? null;
  const [text, setText] = useState('');
  const qc = useQueryClient();
  const toast = useToast();
  const add = useMutation({
    mutationFn: () => api.post('/api/cycle/task', { path: c.path, phase: phase!.name, text }),
    onSuccess: () => setText(''),
    onError: (e: Error) => toast(e.message, 'error'),
    onSettled: () => qc.invalidateQueries(),
  });
  const daysLeft = q.data?.report.daysLeft;
  const href = `/cycle?path=${encodeURIComponent(c.path)}`;
  return (
    <div className="slide">
      <div className="slide-head">
        <div>
          <div className="slide-title">{c.title}</div>
          <div className="small muted">
            Неделя {c.week} / {c.weeks} — неделя цикла
            {curIdx >= 0 ? ` · ${c.phases[curIdx]!.name.toLowerCase()}` : ''}
            {daysLeft !== undefined ? ` · осталось ${daysLeft} дн.` : ''}
          </div>
        </div>
        <Link to={href} className="btn small primary">
          <ArrowUpRight size={14} /> Цикл
        </Link>
      </div>
      <div className="deck-phases" aria-label="Фазы цикла">
        {c.phases.map((p, k) => (
          <div key={p.name} title={`${p.name}: ${p.done ?? 0}/${p.total ?? 0}`}>
            <div style={{ width: `${p.total ? Math.round(((p.done ?? 0) / p.total) * 100) : p.current ? 8 : 0}%`, background: PHASE_COLORS[k] }} />
          </div>
        ))}
      </div>
      {c.mainGoal && (
        <div className="main-goal">
          <div className="small muted upper">Главная цель</div>
          <div style={{ fontWeight: 500 }}>{c.mainGoal}</div>
        </div>
      )}
      <div className="slide-scroll">
        {phase ? (
          <>
            <div className="small slide-group-title">
              <b style={{ color: PHASE_COLORS[curIdx] }}>{phase.name}</b> <span className="muted">· задачи фазы</span>
              <span className="muted" style={{ float: 'right' }}>
                {phase.done ?? 0}/{phase.total ?? 0}
              </span>
            </div>
            {phase.tasks.length ? <TaskList tasks={sortPhase(phase.tasks)} today={d.today} showSource={false} /> : <div className="small muted">Задач фазы пока нет — добавьте первый шаг.</div>}
            <form
              className="row"
              style={{ flexWrap: 'nowrap', marginTop: 8 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) add.mutate();
              }}
            >
              <input className="input" style={{ flex: 1 }} placeholder={`Задача в «${phase.name}»…`} value={text} onChange={(e) => setText(e.target.value)} aria-label="Новая задача текущей фазы" disabled={add.isPending} />
              <button className="btn icon" disabled={!text.trim() || add.isPending} aria-label="Добавить задачу фазы">
                <Plus size={16} />
              </button>
            </form>
          </>
        ) : q.isPending ? (
          <div className="small muted">Загрузка…</div>
        ) : (
          <div className="small muted">Сейчас ни одна фаза не идёт — цикл {c.state === 'planned' ? 'ещё не начался' : 'завершён'}.</div>
        )}
      </div>
      <div className="slide-foot small muted" style={{ display: 'block' }}>
        {c.hypothesesOpen > 0 && (
          <div>
            <Link to={`${href}&tab=hypotheses`}>
              {c.hypothesesOpen} {plural(c.hypothesesOpen, 'гипотеза', 'гипотезы', 'гипотез')} в проверке
            </Link>
          </div>
        )}
        <div>Obsidian · {c.path}</div>
      </div>
    </div>
  );
}

/** Открытые задачи фазы сверху, выполненные — внизу. */
function sortPhase(tasks: TaskDTO[]): TaskDTO[] {
  return [...tasks].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || a.line - b.line);
}
