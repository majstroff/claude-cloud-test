import type React from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api, type CalendarDay, type CalendarItem } from '../api.ts';
import { ErrorBox, MONTHS, WEEKDAYS_SHORT, addDaysIso, parseIso, toIso } from './ui.tsx';

function monthGrid(anchor: string): { from: string; to: string } {
  const first = parseIso(anchor.slice(0, 8) + '01');
  const dow = (first.getDay() + 6) % 7;
  const from = addDaysIso(toIso(first), -dow);
  return { from, to: addDaysIso(from, 41) };
}

export function useCalendar(from: string, to: string) {
  return useQuery({
    queryKey: ['calendar', from, to],
    queryFn: () => api.get<{ days: CalendarDay[] }>(`/api/calendar?from=${from}&to=${to}`),
  });
}

export function shiftMonth(anchor: string, n: number): string {
  const d = parseIso(anchor.slice(0, 8) + '01');
  d.setMonth(d.getMonth() + n);
  return toIso(d);
}

export function MonthCalendar({
  anchor,
  today,
  selected,
  onSelect,
  onAnchor,
  onDropTask,
}: {
  onDropTask?: (task: DraggedTask, date: string) => void;
  anchor: string;
  today: string;
  selected?: string;
  onSelect?: (d: string) => void;
  onAnchor: (a: string) => void;
}) {
  const { from, to } = monthGrid(anchor);
  const cal = useCalendar(from, to);
  const month = parseIso(anchor).getMonth();
  return (
    <div>
      <div className="card-head">
        <div className="card-title">
          {MONTHS[month]} {parseIso(anchor).getFullYear()}
        </div>
        <div className="row">
          <button className="btn small icon ghost" aria-label="Предыдущий месяц" onClick={() => onAnchor(shiftMonth(anchor, -1))}>
            <ChevronLeft size={14} />
          </button>
          <button className="btn small ghost" onClick={() => onAnchor(today)}>
            Сегодня
          </button>
          <button className="btn small icon ghost" aria-label="Следующий месяц" onClick={() => onAnchor(shiftMonth(anchor, 1))}>
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
      {cal.isError && <ErrorBox error={cal.error} onRetry={() => cal.refetch()} />}
      <div className="cal">
        {WEEKDAYS_SHORT.map((d) => (
          <div key={d} className="dow">
            {d}
          </div>
        ))}
        {(cal.data?.days ?? placeholderDays(from)).map((d) => {
          const kinds = new Set(d.items.filter((i) => !(i.kind === 'task' && i.done)).map(calCategory));
          const inMonth = parseIso(d.date).getMonth() === month;
          return (
            <button
              key={d.date}
              className={`day ${inMonth ? '' : 'out'} ${d.date === today ? 'today' : ''} ${d.date === selected ? 'sel' : ''}`}
              onClick={() => onSelect?.(d.date)}
              {...(onDropTask ? dropProps(d.date, onDropTask) : {})}
              title={d.items.map((i) => i.title).join('\n') || undefined}
              aria-label={`${d.date}: ${d.items.length} записей`}
            >
              <span className="n">{parseIso(d.date).getDate()}</span>
              <span className="dots">
                {[...kinds].map((k) => (
                  <i key={k} className={`cat-${k}`} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <CalendarLegend />
    </div>
  );
}

function placeholderDays(from: string): CalendarDay[] {
  return Array.from({ length: 42 }, (_, i) => ({ date: addDaysIso(from, i), items: [], hasDaily: false }));
}

/** Категории календаря для цвета и легенды (как в референсе: задачи, работа, встречи, тренировки…). */
export const CAL_CATEGORIES = [
  { id: 'task', label: 'Задача' },
  { id: 'work', label: 'Работа и люди' },
  { id: 'meeting', label: 'Встречи и события' },
  { id: 'health', label: 'Тренировки и регулярное' },
  { id: 'money', label: 'Платежи' },
  { id: 'dates', label: 'Дни рождения и даты' },
  { id: 'travel', label: 'Поездки' },
  { id: 'deadline', label: 'Сроки' },
] as const;
export type CalCategory = (typeof CAL_CATEGORIES)[number]['id'];

export function calCategory(it: CalendarItem): CalCategory {
  if (it.kind === 'task') return 'task';
  if (it.kind === 'deadline') return 'deadline';
  if (/^день рождения/i.test(it.title)) return 'dates';
  switch (it.noteType) {
    case 'vacancy':
    case 'contact':
    case 'company':
    case 'interview':
      return 'work';
    case 'workout':
    case 'routine':
    case 'procedure':
      return 'health';
    case 'payment':
    case 'subscription':
    case 'debt':
    case 'bill':
      return 'money';
    case 'birthday':
    case 'important_date':
      return 'dates';
    case 'trip':
    case 'booking':
      return 'travel';
    default:
      return 'meeting';
  }
}

export function CalendarLegend({ only }: { only?: Set<CalCategory> }) {
  return (
    <div className="cal-legend" aria-label="Легенда календаря">
      {CAL_CATEGORIES.filter((c) => !only || only.has(c.id)).map((c) => (
        <span key={c.id}>
          <i className={`cat-${c.id}`} /> {c.label}
        </span>
      ))}
    </div>
  );
}

/** Задача, которую перетаскивают между днями. */
export type DraggedTask = { path: string; line: number; raw: string; title: string };
const DND_TYPE = 'application/x-lyogkost-task';

export function dragTaskProps(task: DraggedTask) {
  return {
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(DND_TYPE, JSON.stringify(task));
      e.dataTransfer.setData('text/plain', task.title);
      e.dataTransfer.effectAllowed = 'move';
    },
  };
}

export function dropProps(date: string, onDrop: (task: DraggedTask, date: string) => void) {
  return {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DND_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      (e.currentTarget as HTMLElement).classList.add('drop');
    },
    onDragLeave: (e: React.DragEvent) => (e.currentTarget as HTMLElement).classList.remove('drop'),
    onDrop: (e: React.DragEvent) => {
      (e.currentTarget as HTMLElement).classList.remove('drop');
      const raw = e.dataTransfer.getData(DND_TYPE);
      if (!raw) return;
      e.preventDefault();
      try {
        onDrop(JSON.parse(raw) as DraggedTask, date);
      } catch {
        /* чужие данные перетаскивания игнорируем */
      }
    },
  };
}
