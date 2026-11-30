import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Check, Plus, X } from 'lucide-react';
import { api, ApiError, type Health, type TaskDTO } from '../api.ts';
import { addDaysIso, fmtDate, parseIso, useToast } from './ui.tsx';
import { isTodoistReady } from './Todoist.tsx';
import { useTaskAction } from './TaskList.tsx';

/** Ближайший понедельник после сегодняшнего дня. */
export function nextMonday(today: string): string {
  const dow = parseIso(today).getDay(); // 0 — воскресенье
  return addDaysIso(today, ((8 - dow) % 7) || 7);
}

/**
 * Выезжающая панель бэклога: открывается с рейки поверх любого раздела.
 * Задачи без срока; срок + «В Todoist» отправляет задачу в Todoist одним действием
 * (если Todoist не подключён — срок записывается в заметку Obsidian).
 */
export function BacklogDrawer({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['tasks', 'backlog'], queryFn: () => api.get<{ tasks: TaskDTO[] }>('/api/tasks?view=backlog') });
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get<Health>('/api/health') });
  const today = health.data?.today ?? '';
  const todoistReady = isTodoistReady(health.data?.integrations.find((i) => i.id === 'todoist') ?? null);
  const [open, setOpen] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => api.post('/api/tasks', { text, path: null, due: null }),
    onSuccess: () => {
      setText('');
      void qc.invalidateQueries();
    },
    onError: (e: Error) => toast(e.message, 'error'),
  });

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const tasks = q.data?.tasks ?? [];
  return (
    <div className="drawer-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Бэклог">
        <div className="drawer-head">
          <div>
            <h2>
              Бэклог <span className="muted">{tasks.length}</span>
            </h2>
            <div className="small muted">{todoistReady ? 'Задачи без срока. Срок — и задача уходит в Todoist.' : 'Задачи без срока. Назначьте срок — задача уйдёт в «Сегодня».'}</div>
          </div>
          <button className="btn icon ghost" onClick={onClose} aria-label="Закрыть бэклог">
            <X size={18} />
          </button>
        </div>
        <form
          className="row"
          style={{ flexWrap: 'nowrap' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) add.mutate();
          }}
        >
          <input ref={inputRef} className="input" style={{ flex: 1 }} placeholder="Новая задача…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Новая задача в бэклог" disabled={add.isPending} />
          <button className="btn icon" type="submit" disabled={!text.trim() || add.isPending} aria-label="Добавить в бэклог">
            <Plus size={16} />
          </button>
        </form>
        {sent && (
          <div className="drawer-sent" role="status">
            <Check size={14} /> {sent}
          </div>
        )}
        <div className="drawer-list">
          {q.isPending ? (
            <div className="small muted">Загрузка…</div>
          ) : q.isError ? (
            <div className="small" style={{ color: 'var(--red)' }}>Не удалось загрузить бэклог: {(q.error as Error).message}</div>
          ) : tasks.length === 0 ? (
            <div className="small muted" style={{ padding: '24px 0', textAlign: 'center' }}>
              Бэклог пуст. Запишите сюда то, что нужно сделать когда-нибудь.
            </div>
          ) : (
            tasks.map((t) => {
              const key = `${t.path}:${t.line}`;
              return (
                <DrawerTask
                  key={key}
                  task={t}
                  today={today}
                  open={open === key}
                  onToggle={() => setOpen(open === key ? null : key)}
                  todoistReady={todoistReady}
                  onSent={(msg) => {
                    setOpen(null);
                    setSent(msg);
                  }}
                />
              );
            })
          )}
        </div>
        <div className="drawer-foot small muted">
          <Link to="/backlog" onClick={onClose}>
            Весь бэклог с фильтрами
          </Link>
        </div>
      </aside>
    </div>
  );
}

function DrawerTask({
  task,
  today,
  open,
  onToggle,
  todoistReady,
  onSent,
}: {
  task: TaskDTO;
  today: string;
  open: boolean;
  onToggle: () => void;
  todoistReady: boolean;
  onSent: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const action = useTaskAction();
  const [date, setDate] = useState(() => addDaysIso(today, 1));
  const [time, setTime] = useState('');
  useEffect(() => {
    if (open) {
      setDate(addDaysIso(today, 1));
      setTime('');
    }
  }, [open, today]);

  const send = useMutation({
    mutationFn: () =>
      api.post<{ todoist: { title: string }; warning?: string }>('/api/todoist/backlog/send-vault-task', {
        path: task.path,
        line: task.line,
        raw: task.raw,
        ...(time ? { due_datetime: new Date(`${date}T${time}`).toISOString() } : { due_date: date }),
      }),
    onSuccess: (r) => {
      if (r.warning) toast(r.warning, 'error');
      onSent(`«${task.title}» → Todoist, ${fmtDate(date)}${time ? ` ${time}` : ''}`);
    },
    onError: (e: Error) => toast(e instanceof ApiError && e.status === 409 ? e.message : `Не отправлено: ${e.message}`, 'error'),
    onSettled: () => qc.invalidateQueries(),
  });

  const submit = () => {
    if (!date) return;
    if (todoistReady) return send.mutate();
    action.mutate(
      { task, change: { action: 'setDue', due: date } },
      { onSuccess: () => onSent(`«${task.title}» → ${fmtDate(date)}`) },
    );
  };
  const presets: Array<[string, string]> = today
    ? [
        ['Сегодня', today],
        ['Завтра', addDaysIso(today, 1)],
        ['Пн', nextMonday(today)],
      ]
    : [];
  const busy = send.isPending || action.isPending;

  return (
    <div className={`drawer-task ${open ? 'open' : ''}`}>
      <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
        <span className="bullet" aria-hidden />
        <span style={{ flex: 1 }}>{task.title}</span>
        <button className="btn small icon ghost" onClick={onToggle} aria-expanded={open} aria-label={`Назначить срок: ${task.title}`} title="Назначить срок">
          <CalendarPlus size={15} />
        </button>
      </div>
      {open && (
        <div className="drawer-when">
          <div className="tabs" role="group" aria-label="Быстрый срок">
            {presets.map(([label, iso]) => (
              <button key={label} type="button" className={date === iso ? 'on' : ''} aria-pressed={date === iso} onClick={() => setDate(iso)}>
                {label}
              </button>
            ))}
          </div>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input type="date" className="input" style={{ flex: 1 }} value={date} onChange={(e) => setDate(e.target.value)} aria-label="Дата" />
            {todoistReady && <input type="time" className="input" style={{ width: 110 }} value={time} onChange={(e) => setTime(e.target.value)} aria-label="Время" />}
          </div>
          <div className="row">
            <button className="btn small primary" disabled={!date || busy} onClick={submit}>
              {busy ? 'Сохраняю…' : todoistReady ? 'В Todoist' : 'Назначить срок'}
            </button>
            <button className="btn small ghost" onClick={onToggle}>
              Отмена
            </button>
            <span className="small muted" style={{ marginLeft: 'auto' }}>
              уйдёт из бэклога
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
