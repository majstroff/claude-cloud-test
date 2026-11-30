import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, CircleDot, Pencil, Plus } from 'lucide-react';
import { api, type CycleDetail, type CyclePhaseDetail, type Health, type HypothesisStatus } from '../api.ts';
import { TaskList } from '../components/TaskList.tsx';
import { Empty, ErrorBox, Loading, PHASE_COLORS, Progress, fmtDate, noteHref, useToast } from '../components/ui.tsx';
import { CreateCycle } from './Strategy.tsx';

type Tab = 'tasks' | 'goals' | 'hypotheses' | 'journal' | 'reflection' | 'report';

/** Рабочее место 12-недельного цикла: фазы с задачами, цели, гипотезы, дневник, рефлексия и отчёт. */
export function CyclePage() {
  const [params, setParams] = useSearchParams();
  const pathParam = params.get('path');
  const tab = (params.get('tab') as Tab) || 'tasks';
  const q = useQuery({
    queryKey: ['cycle', pathParam ?? ''],
    queryFn: () => api.get<CycleDetail | { cycle: null }>(`/api/cycle${pathParam ? `?path=${encodeURIComponent(pathParam)}` : ''}`),
  });
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get<Health>('/api/health') });
  const [newOpen, setNewOpen] = useState(false);
  const setTab = (t: Tab) => {
    const p = new URLSearchParams(params);
    p.set('tab', t);
    setParams(p, { replace: true });
  };
  const today = health.data?.today ?? '';

  if (q.isPending) return <div className="card"><Loading rows={6} /></div>;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data.cycle) {
    return (
      <section className="card">
        <Empty title="Нет 12-недельного цикла" action={<button className="btn small primary" onClick={() => setNewOpen(true)}>Начать цикл</button>}>
          Цикл — 12 недель и 4 фазы: планирование, действие, развитие, оптимизация. Он хранится обычной заметкой в Obsidian.
        </Empty>
        {newOpen && today && <CreateCycle onClose={() => setNewOpen(false)} today={today} />}
      </section>
    );
  }
  const d = q.data as CycleDetail;
  const c = d.cycle;
  const cur = d.phases.findIndex((p) => p.current);
  const curPhase = cur >= 0 ? d.phases[cur]! : null;
  const daysLeft = d.report.daysLeft;
  const tabs: Array<[Tab, string, number | null]> = [
    ['tasks', 'Задачи', null],
    ['goals', 'Цели', d.goals.length],
    ['hypotheses', 'Гипотезы', d.hypotheses.length],
    ['journal', 'Дневник', d.journal.length || null],
    ['reflection', 'Рефлексия', null],
    ['report', 'Отчёт', null],
  ];

  return (
    <section className="card cycle-page">
      <div className="cycle-head">
        <span className="cycle-icon" aria-hidden>
          <CircleDot size={20} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="row" style={{ gap: 8 }}>
            <h2 className="cycle-title">{c.title}</h2>
            {curPhase && (
              <span className="chip" style={{ background: PHASE_COLORS[cur], color: '#fff' }}>
                {curPhase.name[0]} · {curPhase.name}
              </span>
            )}
            {c.state !== 'current' && <span className="chip">{c.state === 'planned' ? 'запланирован' : 'завершён'}</span>}
          </div>
          <div className="small muted">
            {fmtDate(c.start)} – {fmtDate(c.end)} · неделя {c.week} из {c.weeks}
            {curPhase ? ` · ${curPhase.name.toLowerCase()}` : ''} · осталось {daysLeft} дн.
          </div>
        </div>
        <button className="btn small" onClick={() => setNewOpen(true)}>
          Новый цикл
        </button>
      </div>

      <div className="phase-bars">
        {d.phases.map((p, i) => (
          <div key={p.name} className={p.current ? 'on' : ''}>
            <div className="row small" style={{ justifyContent: 'space-between' }}>
              <span>
                <b style={{ color: PHASE_COLORS[i] }}>{p.name[0]}</b> {p.name}
              </span>
              <span className="muted">
                {p.done ?? 0}/{p.total ?? 0}
              </span>
            </div>
            <div className="bar">
              <div style={{ width: `${p.total ? Math.round(((p.done ?? 0) / p.total) * 100) : 0}%`, background: PHASE_COLORS[i] }} />
            </div>
          </div>
        ))}
      </div>

      <MainGoal path={c.path} value={c.mainGoal} />

      <div className="tabs-line" role="tablist" aria-label="Разделы цикла">
        {tabs.map(([id, label, n]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {label}
            {n !== null && n > 0 && <span className="muted"> {n}</span>}
          </button>
        ))}
      </div>

      {tab === 'tasks' && <PhasesTab d={d} today={today} />}
      {tab === 'goals' && <GoalsTab d={d} />}
      {tab === 'hypotheses' && <HypothesesTab d={d} />}
      {tab === 'journal' && <JournalTab d={d} />}
      {tab === 'reflection' && <SectionTab path={c.path} section="reflection" value={d.reflection} placeholder="Что сработало, что нет, что поменять в следующих неделях…" />}
      {tab === 'report' && <ReportTab d={d} />}

      <div className="small muted cycle-foot">
        Obsidian · <Link to={noteHref(c.path)}>{c.path}</Link> · задачи фаз — в секциях «Фаза: …», гипотезы, дневник и рефлексия — в той же заметке
      </div>
      {newOpen && today && <CreateCycle onClose={() => setNewOpen(false)} today={today} />}
    </section>
  );
}

function useCycleMutation<T>(fn: (v: T) => Promise<unknown>, ok?: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => ok && toast(ok),
    onError: (e: Error) => toast(e.message, 'error'),
    onSettled: () => qc.invalidateQueries(),
  });
}

function MainGoal({ path, value }: { path: string; value: string | null }) {
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  const m = useCycleMutation(() => api.put('/api/cycle/main-goal', { path, text }), 'Главная цель сохранена');
  return (
    <div className="main-goal">
      <div className="small muted upper">Главная цель</div>
      {edit ? (
        <form
          className="row"
          style={{ flexWrap: 'nowrap' }}
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate(undefined, { onSuccess: () => setEdit(false) });
          }}
        >
          <input className="input" style={{ flex: 1 }} autoFocus value={text} onChange={(e) => setText(e.target.value)} aria-label="Главная цель цикла" />
          <button className="btn small primary" disabled={m.isPending}>
            Сохранить
          </button>
          <button type="button" className="btn small ghost" onClick={() => setEdit(false)}>
            Отмена
          </button>
        </form>
      ) : (
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <div style={{ flex: 1, fontWeight: 500 }}>{value || <span className="muted">Не задана — одна фраза о том, ради чего этот цикл.</span>}</div>
          <button className="btn small icon ghost" onClick={() => setEdit(true)} aria-label="Изменить главную цель">
            <Pencil size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

function PhasesTab({ d, today }: { d: CycleDetail; today: string }) {
  const [open, setOpen] = useState<string | null>(() => d.phases.find((p) => p.current)?.name ?? d.phases[0]?.name ?? null);
  return (
    <div className="phase-grid">
      {d.phases.map((p, i) => (
        <PhaseCard key={p.name} phase={p} index={i} path={d.cycle.path} today={today} open={open === p.name} onToggle={() => setOpen(open === p.name ? null : p.name)} />
      ))}
    </div>
  );
}

function PhaseCard({ phase, index, path, today, open, onToggle }: { phase: CyclePhaseDetail; index: number; path: string; today: string; open: boolean; onToggle: () => void }) {
  const [text, setText] = useState('');
  const add = useCycleMutation(() => api.post('/api/cycle/task', { path, phase: phase.name, text }));
  return (
    <div className={`phase-card ${open ? 'open' : ''}`}>
      <button className="phase-card-head" onClick={onToggle} aria-expanded={open}>
        <span className="phase-letter" style={{ background: PHASE_COLORS[index] }}>
          {phase.name[0]}
        </span>
        <span style={{ flex: 1, textAlign: 'left' }}>
          <b>{phase.name}</b>
          {phase.current && <span className="small muted"> · сейчас</span>}
          <div className="small muted">
            {phase.from ? `${fmtDate(phase.from)} – ${fmtDate(phase.to!)}` : `недели ${phase.fromWeek}–${phase.toWeek}`} · {phase.done ?? 0}/{phase.total ?? 0}
          </div>
        </span>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>
      {open && (
        <div className="phase-card-body">
          {phase.tasks.length === 0 ? <div className="small muted" style={{ padding: '4px 8px' }}>Задач фазы пока нет.</div> : <TaskList tasks={phase.tasks} today={today} showSource={false} />}
          <form
            className="row"
            style={{ flexWrap: 'nowrap', marginTop: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) add.mutate(undefined, { onSuccess: () => setText('') });
            }}
          >
            <input className="input" style={{ flex: 1 }} placeholder={`Задача в «${phase.name}»…`} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Новая задача фазы ${phase.name}`} disabled={add.isPending} />
            <button className="btn icon" disabled={!text.trim() || add.isPending} aria-label="Добавить задачу фазы">
              <Plus size={16} />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

function GoalsTab({ d }: { d: CycleDetail }) {
  if (!d.goals.length) {
    return (
      <Empty title="К циклу не привязаны цели" action={<Link className="btn small" to="/strategy">Открыть «Стратегию»</Link>}>
        Добавьте в заметку цикла список <code>goals</code> или в цель свойство <code>cycle</code>.
      </Empty>
    );
  }
  return (
    <ul className="list">
      {d.goals.map((g) => (
        <li key={g.path}>
          <Link to={noteHref(g.path)}>
            <span className="type-dot goal" />
            <span className="li-main">
              <div className="li-title">{g.title}</div>
              <div className="li-sub">{g.projects.length ? `${g.projects.length} проект(а) · ${g.projects.map((p) => p.title).join(', ')}` : 'нет проектов'}</div>
            </span>
            <span style={{ width: 120 }}>
              <Progress value={g.progress} tone="green" />
            </span>
            <span className="small muted" style={{ width: 36, textAlign: 'right' }}>
              {g.progress}%
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const HYP_LABEL: Record<HypothesisStatus, string> = { testing: 'В проверке', confirmed: 'Подтвердилась', rejected: 'Не подтвердилась' };

function HypothesesTab({ d }: { d: CycleDetail }) {
  const path = d.cycle.path;
  const [text, setText] = useState('');
  const add = useCycleMutation(() => api.post('/api/cycle/hypothesis', { path, text }));
  const set = useCycleMutation((v: { line: number; raw: string; status: HypothesisStatus }) => api.put('/api/cycle/hypothesis', { path, ...v }));
  return (
    <div className="stack" style={{ gap: 12 }}>
      <form
        className="row"
        style={{ flexWrap: 'nowrap' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) add.mutate(undefined, { onSuccess: () => setText('') });
        }}
      >
        <input className="input" style={{ flex: 1 }} placeholder="Если …, то … (как проверю)" value={text} onChange={(e) => setText(e.target.value)} aria-label="Новая гипотеза" />
        <button className="btn" disabled={!text.trim() || add.isPending}>
          Добавить гипотезу
        </button>
      </form>
      {d.hypotheses.length === 0 ? (
        <div className="small muted">Гипотез пока нет. Гипотеза — предположение, которое вы проверяете за цикл.</div>
      ) : (
        <ul className="list">
          {d.hypotheses.map((h) => (
            <li key={h.line} className="hyp">
              <div className="li-main">
                <div className="li-title">{h.text}</div>
              </div>
              <div className="tabs" role="group" aria-label={`Статус гипотезы: ${h.text}`}>
                {(['testing', 'confirmed', 'rejected'] as HypothesisStatus[]).map((s) => (
                  <button key={s} className={h.status === s ? 'on' : ''} aria-pressed={h.status === s} disabled={set.isPending} onClick={() => h.status !== s && set.mutate({ line: h.line, raw: h.raw, status: s })}>
                    {HYP_LABEL[s]}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {d.ideaHypotheses.length > 0 && (
        <div className="small">
          <span className="muted">Идеи со статусом «гипотеза»: </span>
          {d.ideaHypotheses.map((i, k) => (
            <span key={i.path}>
              {k > 0 && ', '}
              <Link to={noteHref(i.path)}>{i.title}</Link>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function JournalTab({ d }: { d: CycleDetail }) {
  const path = d.cycle.path;
  const [text, setText] = useState('');
  const add = useCycleMutation(() => api.post('/api/cycle/journal', { path, text }));
  return (
    <div className="stack" style={{ gap: 12 }}>
      <form
        className="row"
        style={{ flexWrap: 'nowrap' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) add.mutate(undefined, { onSuccess: () => setText('') });
        }}
      >
        <input className="input" style={{ flex: 1 }} placeholder="Как идёт неделя цикла?" value={text} onChange={(e) => setText(e.target.value)} aria-label="Запись в дневник цикла" />
        <button className="btn" disabled={!text.trim() || add.isPending}>
          Записать
        </button>
      </form>
      {d.journal.length === 0 ? (
        <div className="small muted">Записей пока нет. Ежедневные записи ведутся в разделе <Link to="/journal">«Дневник»</Link>, а здесь — короткие заметки о ходе цикла.</div>
      ) : (
        <ul className="list">
          {d.journal.map((j) => (
            <li key={j.line}>
              <div className="li-main">
                <div className="li-title">{j.text}</div>
                {j.date && <div className="li-sub">{fmtDate(j.date, true)}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SectionTab({ path, section, value, placeholder }: { path: string; section: 'reflection' | 'summary'; value: string; placeholder: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = useCycleMutation(() => api.put('/api/cycle/section', { path, section, content: text }), 'Сохранено в заметку цикла');
  return (
    <div className="stack" style={{ gap: 8 }}>
      <textarea className="textarea" rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={section === 'reflection' ? 'Рефлексия цикла' : 'Итоги цикла'} />
      <div>
        <button className="btn small primary" disabled={save.isPending || text === value} onClick={() => save.mutate(undefined)}>
          Сохранить
        </button>
      </div>
    </div>
  );
}

function ReportTab({ d }: { d: CycleDetail }) {
  const r = d.report;
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="grid cols-4 stats-row">
        <div className="stat">
          <div className="small muted">Неделя</div>
          <div className="big-num">
            {r.week}
            <span className="muted">/{r.weeks}</span>
          </div>
          <div className="small muted">прошло {r.timeProgress}% времени</div>
        </div>
        <div className="stat">
          <div className="small muted">Задачи фаз</div>
          <div className="big-num">
            {r.tasksDone}
            <span className="muted">/{r.tasksTotal}</span>
          </div>
          <div className="small muted">{r.taskProgress}% выполнено</div>
        </div>
        <div className="stat">
          <div className="small muted">Цели</div>
          <div className="big-num">{r.goalsProgress}%</div>
          <div className="small muted">средний прогресс</div>
        </div>
        <div className="stat">
          <div className="small muted">Гипотезы</div>
          <div className="big-num">{r.hypotheses.testing + r.hypotheses.confirmed + r.hypotheses.rejected}</div>
          <div className="small muted">
            ✅ {r.hypotheses.confirmed} · ❌ {r.hypotheses.rejected} · ⏳ {r.hypotheses.testing}
          </div>
        </div>
      </div>
      {r.notes.length > 0 && (
        <div className="stat">
          <div className="small muted upper" style={{ marginBottom: 6 }}>Выводы</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {r.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <div className="small muted" style={{ marginTop: 6 }}>Выводы считаются по правилам из ваших данных, без внешнего ИИ.</div>
        </div>
      )}
      <div>
        <div className="small muted upper" style={{ marginBottom: 6 }}>Итоги цикла (пишете вы)</div>
        <SectionTab path={d.cycle.path} section="summary" value={d.summary} placeholder="Чего достиг цикл, что переношу в следующий…" />
      </div>
    </div>
  );
}
