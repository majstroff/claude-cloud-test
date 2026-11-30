import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  BookMarked,
  Heart,
  Plane,
  Briefcase,
  Dumbbell,
  Flower2,
  Sofa,
  Wallet,
  CalendarDays,
  FileLock2,
  Users,
  FolderKanban,
  Home,
  Inbox,
  LayoutGrid,
  Pin,
  PinOff,
  Lightbulb,
  Moon,
  Plus,
  Search,
  Settings,
  Star,
  Sun,
  SunMoon,
  Target,
  NotebookPen,
  WandSparkles,
} from 'lucide-react';
import { api, type Dashboard, type Priority, type SearchResult, type NoteSummary } from '../api.ts';
import { TYPE_LABEL, noteHref, useTheme, useToast, fmtDate } from './ui.tsx';
import { entityHref } from '../entities.ts';
import { BacklogDrawer } from './BacklogDrawer.tsx';

type NavItem = { to: string; label: string; icon: typeof Home; end?: boolean; badge?: 'backlog' | 'ideas' | 'followups' | 'documents' | 'payments' | 'occasions' };

/** Основные разделы — всегда на панели. */
const MAIN_NAV: NavItem[] = [
  { to: '/', label: 'Главная', icon: Home, end: true },
  { to: '/today', label: 'Сегодня', icon: CalendarDays },
  { to: '/strategy', label: 'Стратегия', icon: Target },
  { to: '/projects', label: 'Проекты', icon: FolderKanban },
  { to: '/backlog', label: 'Бэклог', icon: Inbox, badge: 'backlog' },
  { to: '/ideas', label: 'Идеи', icon: Lightbulb, badge: 'ideas' },
];

type NavGroup = { id: string; title: string; icon: typeof Home; items: NavItem[] };

/** Остальные разделы — в группах, которые выплывают рядом с панелью. Нужные можно закрепить. */
const NAV_GROUPS: NavGroup[] = [
  {
    id: 'journal',
    title: 'Дневник и помощник',
    icon: NotebookPen,
    items: [
      { to: '/journal', label: 'Дневник и итоги', icon: NotebookPen },
      { to: '/assistant', label: 'Помощник', icon: WandSparkles },
    ],
  },
  {
    id: 'work',
    title: 'Работа и люди',
    icon: Briefcase,
    items: [
      { to: '/work', label: 'Работа', icon: Briefcase },
      { to: '/contacts', label: 'Контакты', icon: Users, badge: 'followups' },
      { to: '/documents', label: 'Документы', icon: FileLock2, badge: 'documents' },
    ],
  },
  {
    id: 'life',
    title: 'Сферы жизни',
    icon: LayoutGrid,
    items: [
      { to: '/finance', label: 'Финансы', icon: Wallet, badge: 'payments' },
      { to: '/health', label: 'Спорт и здоровье', icon: Dumbbell },
      { to: '/practices', label: 'Практики', icon: Flower2 },
      { to: '/learning', label: 'Чтение и обучение', icon: BookOpen },
      { to: '/knowledge', label: 'Знания', icon: BookMarked },
      { to: '/home', label: 'Дом', icon: Sofa },
      { to: '/travel', label: 'Путешествия', icon: Plane },
      { to: '/relationships', label: 'Отношения', icon: Heart, badge: 'occasions' },
    ],
  },
];

const GROUP_ITEMS = NAV_GROUPS.flatMap((g) => g.items.map((item) => ({ item, group: g })));
const PINS_KEY = 'lyogkost.nav.pinned';

/** Закреплённые на панели разделы. Хранятся в этом окне программы; если хранилище недоступно, просто не запоминаются. */
function usePinnedNav(): [string[], (to: string) => void] {
  const [pins, setPins] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(PINS_KEY) ?? '[]');
      return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string' && GROUP_ITEMS.some((g) => g.item.to === x)) : [];
    } catch {
      return [];
    }
  });
  const toggle = (to: string) =>
    setPins((cur) => {
      const next = cur.includes(to) ? cur.filter((x) => x !== to) : [...cur, to];
      try {
        localStorage.setItem(PINS_KEY, JSON.stringify(next));
      } catch {
        /* хранилище браузера недоступно — закрепление действует до перезапуска */
      }
      return next;
    });
  return [pins, toggle];
}

const inSection = (path: string, to: string) => path === to || path.startsWith(`${to}/`);

const TITLES: Record<string, string> = {
  '/': 'Главная',
  '/today': 'Сегодня',
  '/strategy': 'Стратегия',
  '/cycle': '12-недельный цикл',
  '/projects': 'Проекты',
  '/projects/view': 'Проект',
  '/backlog': 'Бэклог',
  '/ideas': 'Идеи',
  '/work': 'Работа',
  '/work/view': 'Вакансия',
  '/contacts': 'Клиенты и контакты',
  '/contacts/view': 'Контакт',
  '/contacts/company': 'Компания',
  '/documents': 'Документы',
  '/documents/view': 'Документ',
  '/finance': 'Финансы',
  '/health': 'Спорт и здоровье',
  '/learning': 'Чтение и обучение',
  '/practices': 'Практики',
  '/home': 'Дом',
  '/knowledge': 'Знания',
  '/knowledge/view': 'Знания',
  '/travel': 'Путешествия',
  '/travel/view': 'Поездка',
  '/relationships': 'Отношения',
  '/journal': 'Дневник и итоги',
  '/assistant': 'Помощник',
  '/item': 'Запись',
  '/note': 'Заметка',
  '/favorites': 'Избранное',
  '/settings': 'Настройки',
};

export function Layout() {
  const [searchOpen, setSearchOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [backlogOpen, setBacklogOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const loc = useLocation();
  const [tip, setTip] = useState<{ label: string; group?: string; y: number } | null>(null);
  const [pins, togglePin] = usePinnedNav();
  const [flyout, setFlyout] = useState<{ id: string; top: number; left: number; by: 'hover' | 'click' } | null>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const closeSoon = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setFlyout((f) => (f?.by === 'hover' ? null : f)), 220);
  };
  useEffect(() => {
    setTip(null);
    setBacklogOpen(false);
    setFlyout(null);
  }, [loc.pathname]);
  useEffect(() => {
    if (!flyout) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (flyoutRef.current?.contains(t) || (t instanceof Element && t.closest('[data-nav-group]'))) return;
      setFlyout(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFlyout(null);
        (document.querySelector(`[data-nav-group="${flyout.id}"]`) as HTMLElement | null)?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [flyout]);
  // Меню не должно уходить за нижний край окна.
  useLayoutEffect(() => {
    const el = flyoutRef.current;
    if (!el || !flyout || window.innerWidth <= 820) return;
    const maxTop = window.innerHeight - el.offsetHeight - 12;
    if (flyout.top > maxTop) el.style.top = `${Math.max(12, maxTop)}px`;
  }, [flyout]);
  const openGroup = (id: string, el: HTMLElement, by: 'hover' | 'click') => {
    cancelClose();
    const r = el.getBoundingClientRect();
    setTip(null);
    setFlyout((cur) => {
      if (by === 'click' && cur?.id === id && cur.by === 'click') return null;
      if (by === 'hover' && cur?.id === id) return cur;
      return { id, top: r.top - 8, left: r.right + 14, by };
    });
  };
  const canHover = typeof window !== 'undefined' && window.matchMedia?.('(hover: hover)').matches;
  // Если все разделы не помещаются по высоте, рейка прокручивается, а край плавно гаснет.
  const railRef = useRef<HTMLElement>(null);
  const [railFade, setRailFade] = useState('');
  const updateRailFade = () => {
    const el = railRef.current;
    if (!el || el.scrollHeight <= el.clientHeight + 1) return setRailFade('');
    const top = el.scrollTop > 2;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
    setRailFade(top && bottom ? 'fade-both' : top ? 'fade-top' : bottom ? 'fade-bottom' : '');
  };
  useEffect(() => {
    updateRailFade();
    window.addEventListener('resize', updateRailFade);
    return () => window.removeEventListener('resize', updateRailFade);
  }, []);
  const tipProps = (label: string, group?: string) => {
    const show = (e: { currentTarget: HTMLElement }) => {
      const r = e.currentTarget.getBoundingClientRect();
      setTip({ label, group, y: r.top + r.height / 2 });
    };
    return { onMouseEnter: show, onFocus: show, onMouseLeave: () => setTip(null), onBlur: () => setTip(null) };
  };
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dashboard>('/api/dashboard') });
  const live = useLiveUpdates();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      } else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'n' || e.key === 'т')) {
        e.preventDefault();
        setQuickOpen(true);
      } else if (!typing && e.key === '/') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const title = TITLES[loc.pathname] ?? 'Лёгкость ОС';
  const badges = {
    backlog: dash.data?.backlogCount ?? 0,
    ideas: dash.data?.ideasNew ?? 0,
    followups: dash.data?.reminders?.followUps.filter((c) => c.followUp !== 'soon').length ?? 0,
    documents: dash.data?.reminders?.documents.length ?? 0,
    payments: dash.data?.spheres?.obligationsOverdue ?? 0,
    occasions: (dash.data?.spheres?.occasions?.filter((o) => o.daysLeft <= 3).length ?? 0) + (dash.data?.spheres?.contactsDue?.filter((p) => p.dueState === 'overdue').length ?? 0),
  };
  const badgeOf = (n: NavItem) => (n.badge ? badges[n.badge] : 0);
  const pinnedItems = pins.map((to) => GROUP_ITEMS.find((g) => g.item.to === to)).filter((x): x is (typeof GROUP_ITEMS)[number] => !!x);
  const renderLink = (n: NavItem, group: string) => (
    <NavLink
      key={n.to}
      to={n.to}
      end={n.end}
      aria-label={n.label}
      className={({ isActive }) => (isActive || (n.to === '/backlog' && backlogOpen) || (n.to === '/strategy' && loc.pathname === '/cycle') ? 'active' : '')}
      onClick={(e) => {
        // Бэклог открывается выезжающей панелью поверх текущего раздела, как в референсе.
        // Обычная страница бэклога остаётся по ссылке внутри панели и по Cmd/средней кнопке.
        if (n.to === '/backlog' && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0 && loc.pathname !== '/backlog') {
          e.preventDefault();
          setBacklogOpen((v) => !v);
        }
      }}
      {...tipProps(n.label, group)}
    >
      <n.icon size={22} />
      {badgeOf(n) > 0 && <span className="badge">{badgeOf(n)}</span>}
    </NavLink>
  );
  const openFlyoutGroup = flyout ? NAV_GROUPS.find((g) => g.id === flyout.id) : undefined;
  const nextTheme = theme === 'system' ? 'dark' : theme === 'dark' ? 'light' : 'system';

  return (
    <div className="shell">
      <nav ref={railRef} className={`rail ${railFade}`} aria-label="Разделы" onScroll={() => { setTip(null); updateRailFade(); }}>
        <div role="group" aria-label="Главное" style={{ display: 'contents' }}>
          {MAIN_NAV.map((n) => renderLink(n, 'Главное'))}
        </div>
        {pinnedItems.length > 0 && (
          <div role="group" aria-label="Закреплённые" style={{ display: 'contents' }}>
            <div className="sep" />
            {pinnedItems.map(({ item, group }) => renderLink(item, `${group.title} · закреплено`))}
          </div>
        )}
        <div className="sep" />
        {NAV_GROUPS.map((g) => {
          const rest = g.items.filter((n) => !pins.includes(n.to));
          const count = rest.reduce((sum, n) => sum + badgeOf(n), 0);
          const here = rest.some((n) => inSection(loc.pathname, n.to));
          const open = flyout?.id === g.id;
          return (
            <button
              key={g.id}
              type="button"
              data-nav-group={g.id}
              className={`group-btn ${here ? 'here' : ''} ${open ? 'open' : ''}`}
              aria-label={g.title}
              aria-expanded={open}
              aria-haspopup="true"
              aria-controls={open ? 'nav-flyout' : undefined}
              onClick={(e) => openGroup(g.id, e.currentTarget, 'click')}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  openGroup(g.id, e.currentTarget, 'click');
                  setTimeout(() => (document.querySelector('#nav-flyout a') as HTMLElement | null)?.focus(), 0);
                }
              }}
              onMouseEnter={(e) => canHover && openGroup(g.id, e.currentTarget, 'hover')}
              onMouseLeave={() => canHover && closeSoon()}
            >
              <g.icon size={22} />
              <span className="group-mark" aria-hidden="true" />
              {count > 0 && <span className="badge">{count}</span>}
            </button>
          );
        })}
        <div className="sep" />
        <NavLink to="/favorites" aria-label="Избранное" {...tipProps('Избранное')}>
          <Star size={22} />
        </NavLink>
        <button aria-label="Быстрый ввод" onClick={() => setQuickOpen(true)} {...tipProps('Быстрый ввод', 'клавиша N')}>
          <Plus size={22} />
        </button>
        <NavLink to="/settings" aria-label="Настройки" {...tipProps('Настройки и статус')}>
          <Settings size={22} />
        </NavLink>
      </nav>
      {tip && (
        <div className="rail-tip" style={{ top: tip.y }} role="tooltip">
          {tip.label}
          {tip.group && <small>{tip.group}</small>}
        </div>
      )}
      {flyout && openFlyoutGroup && (
        <div
          ref={flyoutRef}
          id="nav-flyout"
          className="nav-flyout"
          role="group"
          aria-label={openFlyoutGroup.title}
          style={{ top: flyout.top, left: flyout.left }}
          onMouseEnter={cancelClose}
          onMouseLeave={() => canHover && closeSoon()}
        >
          <div className="nav-flyout-title">{openFlyoutGroup.title}</div>
          <ul>
            {openFlyoutGroup.items.map((n) => {
              const pinned = pins.includes(n.to);
              return (
                <li key={n.to}>
                  <NavLink to={n.to} end={n.end} aria-label={n.label} onClick={() => setFlyout(null)}>
                    <n.icon size={18} />
                    <span className="nf-label">{n.label}</span>
                    {badgeOf(n) > 0 && <span className="nf-badge">{badgeOf(n)}</span>}
                  </NavLink>
                  <button
                    type="button"
                    className={`nf-pin ${pinned ? 'on' : ''}`}
                    aria-label={pinned ? `Открепить «${n.label}» с панели` : `Закрепить «${n.label}» на панели`}
                    aria-pressed={pinned}
                    title={pinned ? 'Убрать с панели' : 'Закрепить на панели'}
                    onClick={() => togglePin(n.to)}
                  >
                    {pinned ? <PinOff size={15} /> : <Pin size={15} />}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="nav-flyout-hint">Закреплённые разделы видны на панели всегда.</div>
        </div>
      )}

      <main className="main">
        <header className="topbar">
          <div>
            <div className="crumb">
              <span className="dot" /> Лёгкость ОС
              <span className={`sync ${live ? '' : 'off'}`} title={live ? 'Изменения из Obsidian подхватываются автоматически' : 'Нет связи с сервером'}>
                <i /> {live ? 'хранилище синхронизировано' : 'нет связи'}
              </span>
            </div>
            <h1 className="page-title">{title}</h1>
          </div>
          <div className="top-right">
            <div className="top-actions">
              <button className="search-trigger" onClick={() => setSearchOpen(true)} aria-label="Поиск">
                <Search size={16} />
                <span>Поиск по заметкам</span>
                <kbd>⌘K</kbd>
              </button>
              <button className="btn primary" onClick={() => setQuickOpen(true)}>
                <Plus size={16} /> Добавить
              </button>
              <button
                className="btn icon"
                onClick={() => setTheme(nextTheme)}
                aria-label="Сменить тему"
                title={theme === 'system' ? 'Тема: как в системе' : theme === 'dark' ? 'Тема: тёмная' : 'Тема: светлая'}
              >
                {theme === 'system' ? <SunMoon size={16} /> : theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
              </button>
            </div>
            <Clock />
          </div>
        </header>
        <Outlet />
      </main>

      {searchOpen && <SearchPalette onClose={() => setSearchOpen(false)} />}
      {quickOpen && <QuickAdd onClose={() => setQuickOpen(false)} />}
      {backlogOpen && <BacklogDrawer onClose={() => setBacklogOpen(false)} />}
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const h = now.getHours();
  const greet = h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
  const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return (
    <div className="clock">
      <div className="time">{now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</div>
      <div className="date">
        {greet} · {fmtDate(iso, true)}
      </div>
    </div>
  );
}

/** Подписка на изменения файлов хранилища: обновляет данные без перезагрузки. */
function useLiveUpdates(): boolean {
  const qc = useQueryClient();
  const [ok, setOk] = useState(true);
  useEffect(() => {
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      es = new EventSource('/api/events');
      es.onopen = () => setOk(true);
      es.onmessage = () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => void qc.invalidateQueries(), 250);
      };
      es.onerror = () => {
        setOk(false);
        es?.close();
        timer = setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      es?.close();
      if (timer) clearTimeout(timer);
      if (debounce) clearTimeout(debounce);
    };
  }, [qc]);
  return ok;
}

export function Modal({ onClose, children, label }: { onClose: () => void; children: ReactNode; label: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

function SearchPalette({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sel, setSel] = useState(0);
  const nav = useNavigate();
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 150);
    return () => clearTimeout(t);
  }, [text]);
  const res = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => api.get<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(debounced)}&limit=20`),
    enabled: debounced.length > 0,
  });
  const fav = useQuery({ queryKey: ['favorites'], queryFn: () => api.get<{ favorites: NoteSummary[] }>('/api/favorites'), enabled: !debounced });
  const items: Array<{ path: string; title: string; type: string; snippet: string }> = debounced
    ? (res.data?.results ?? []).map((r) => ({ path: r.path, title: r.note.title, type: r.note.type, snippet: r.snippet }))
    : (fav.data?.favorites ?? []).map((n) => ({ path: n.path, title: n.title, type: n.type, snippet: n.path }));
  const open = (path: string, type: string) => {
    onClose();
    nav(entityHref(type, path));
  };
  return (
    <Modal onClose={onClose} label="Поиск">
      <div className="modal-head">
        <Search size={18} className="muted" />
        <input
          autoFocus
          placeholder="Искать по заметкам, проектам, целям…"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(items.length - 1, s + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === 'Enter' && items[sel]) {
              open(items[sel]!.path, items[sel]!.type);
            }
          }}
          aria-label="Поисковый запрос"
        />
        <kbd>Esc</kbd>
      </div>
      {!debounced && items.length === 0 && (
        <div className="empty">
          <div className="t">Полнотекстовый поиск по хранилищу Obsidian</div>
          <div className="small">Введите слово или его начало. Избранные заметки появятся здесь.</div>
        </div>
      )}
      {!debounced && items.length > 0 && <div className="small muted" style={{ padding: '10px 18px 0' }}>Избранное</div>}
      {debounced && res.isError && (
        <div style={{ padding: 16 }}>
          <div className="error-box">{(res.error as Error).message}</div>
        </div>
      )}
      {debounced && res.isSuccess && items.length === 0 && (
        <div className="empty">
          <div className="t">Ничего не найдено</div>
          <div className="small">Попробуйте другое слово или начало слова.</div>
        </div>
      )}
      {items.length > 0 && (
        <ul className="results">
          {items.map((it, i) => (
            <li key={it.path} className={i === sel ? 'sel' : ''}>
              <a
                href={noteHref(it.path)}
                onClick={(e) => {
                  e.preventDefault();
                  open(it.path, it.type);
                }}
                onMouseEnter={() => setSel(i)}
              >
                <span className="r-title">
                  <span className={`type-dot ${it.type}`} />
                  {it.title}
                  <span className="chip">{TYPE_LABEL[it.type] ?? it.type}</span>
                </span>
                <span className="r-snip">{it.snippet || it.path}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function QuickAdd({ onClose }: { onClose: () => void }) {
  const [kind, setKind] = useState<'task' | 'idea' | 'note'>('task');
  const [text, setText] = useState('');
  const [due, setDue] = useState('');
  const [prio, setPrio] = useState<Priority>('none');
  const qc = useQueryClient();
  const toast = useToast();
  const ref = useRef<HTMLTextAreaElement>(null);
  const m = useMutation({
    mutationFn: () =>
      api.post<{ kind: string; path: string; title: string; due?: string | null }>('/api/quick', {
        kind,
        text,
        due: kind === 'task' && due ? due : null,
        priority: kind === 'task' && prio !== 'none' ? prio : null,
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries();
      toast(
        <span>
          {r.kind === 'task' ? 'Задача' : r.kind === 'idea' ? 'Идея' : 'Заметка'} «{r.title}» сохранена в{' '}
          <Link to={noteHref(r.path)}>{r.path}</Link>
        </span>,
      );
      onClose();
    },
  });
  const hints = {
    task: 'Запишется в сегодняшнюю ежедневную заметку. Можно писать «… завтра», «… 01.12» и «!1» для приоритета.',
    idea: 'Создаст заметку-идею в папке идей. Первая строка — название.',
    note: 'Создаст заметку во «Входящих». Первая строка — название.',
  };
  return (
    <Modal onClose={onClose} label="Быстрый ввод">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) m.mutate();
        }}
      >
        <div className="modal-head">
          <div className="tabs" role="tablist">
            {(['task', 'idea', 'note'] as const).map((k) => (
              <button type="button" key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)} role="tab" aria-selected={kind === k}>
                {k === 'task' ? 'Задача' : k === 'idea' ? 'Идея' : 'Заметка'}
              </button>
            ))}
          </div>
          <span className="spacer" />
          <kbd>Esc</kbd>
        </div>
        <div className="modal-body">
          <textarea
            ref={ref}
            autoFocus
            className="textarea"
            style={{ minHeight: kind === 'task' ? 64 : 110 }}
            placeholder={kind === 'task' ? 'Что нужно сделать?' : kind === 'idea' ? 'Идея…' : 'Заметка…'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (kind === 'task' && !e.shiftKey))) {
                e.preventDefault();
                if (text.trim()) m.mutate();
              }
            }}
            aria-label="Текст"
          />
          {kind === 'task' && (
            <div className="row">
              <label className="field" style={{ flex: '1 1 160px' }}>
                Срок
                <input type="date" className="input" value={due} onChange={(e) => setDue(e.target.value)} />
              </label>
              <label className="field" style={{ flex: '1 1 160px' }}>
                Приоритет
                <select className="select" value={prio} onChange={(e) => setPrio(e.target.value as Priority)}>
                  <option value="none">Без приоритета</option>
                  <option value="high">Высокий</option>
                  <option value="medium">Средний</option>
                  <option value="low">Низкий</option>
                </select>
              </label>
            </div>
          )}
          <div className="small muted">{hints[kind]}</div>
          {m.isError && <div className="error-box">{(m.error as Error).message}</div>}
        </div>
        <div className="modal-foot">
          <span className="small muted">Enter — сохранить</span>
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={onClose}>
            Отмена
          </button>
          <button type="submit" className="btn primary" disabled={!text.trim() || m.isPending}>
            {m.isPending ? 'Сохраняю…' : 'Сохранить'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
