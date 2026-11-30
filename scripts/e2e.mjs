#!/usr/bin/env node
/**
 * Сквозная проверка основных сценариев в настоящем браузере.
 *
 *   npm run build && npm run test:e2e
 *
 * Запускает сервер на копии тестового хранилища (оригинал не меняется),
 * открывает интерфейс в Chromium через Playwright и проходит сценарии.
 * Нужен пакет playwright: `npm i -D playwright && npx playwright install chromium`.
 * SCREENSHOTS=<папка> — сохранить скриншоты страниц.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Для e2e нужен Playwright: npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

try {
  await fs.access(path.join(root, 'apps/web/dist/index.html'));
} catch {
  console.error('Интерфейс не собран. Сначала выполните: npm run build');
  process.exit(2);
}

const port = 4399;
const base = `http://127.0.0.1:${port}`;
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-os-e2e-'));
const vault = path.join(tmp, 'vault');
await fs.cp(path.join(root, 'sample-vault'), vault, { recursive: true });
const shots = process.env.SCREENSHOTS ? path.resolve(process.env.SCREENSHOTS) : null;
if (shots) await fs.mkdir(shots, { recursive: true });

const server = spawn(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(root, 'apps/server/src/main.ts')], {
  env: { ...process.env, FRAME_VAULT_PATH: vault, FRAME_DATA_DIR: path.join(tmp, 'data'), FRAME_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Сервер не запустился:\n${serverLog}`);
}

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push([true, name]);
    console.log(`  ✓ ${name}`);
  } catch (e) {
    results.push([false, name]);
    console.log(`  ✗ ${name}\n    ${String(e.message).split('\n').slice(0, 4).join('\n    ')}`);
  }
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  const shot = async (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true });
  const expectText = async (text, timeout = 5000) => page.getByText(text, { exact: false }).first().waitFor({ timeout });

  console.log('Лёгкость ОС: e2e');

  await step('Главная показывает данные из vault', async () => {
    await page.goto(base);
    await expectText('Сегодня');
    await expectText('Активные проекты');
    await expectText('Поиск работы');
    await expectText('неделя цикла');
    await expectText('каждую неделю');
    for (const name of ['Главная', 'Сегодня', 'Стратегия', 'Проекты', 'Бэклог', 'Идеи']) {
      await page.getByRole('link', { name, exact: true }).first().waitFor({ state: 'attached' });
    }
    await shot('home');
  });

  await step('Быстрый ввод создаёт задачу на сегодня в ежедневной заметке', async () => {
    await page.keyboard.press('n');
    await page.getByRole('dialog', { name: 'Быстрый ввод' }).waitFor();
    await page.getByLabel('Текст').fill('E2E: проверить Лёгкость сегодня');
    await page.keyboard.press('Enter');
    await expectText('сохранена в');
    await page.goto(`${base}/today`);
    await expectText('E2E: проверить Лёгкость');
    const today = (await (await fetch(`${base}/api/health`)).json()).today;
    const raw = await fs.readFile(path.join(vault, 'Daily', `${today}.md`), 'utf8');
    if (!raw.includes(`- [ ] E2E: проверить Лёгкость 📅 ${today}`)) throw new Error('Задача не записана в Markdown');
    await shot('today');
  });

  await step('Задача отмечается выполненной и пишет ✅ в файл', async () => {
    const item = page.locator('li.task', { hasText: 'E2E: проверить Лёгкость' }).first();
    await item.getByRole('button', { name: 'Отметить выполненной' }).click();
    await page.locator('li.task.done', { hasText: 'E2E: проверить Лёгкость' }).first().waitFor();
    const today = (await (await fetch(`${base}/api/health`)).json()).today;
    const raw = await fs.readFile(path.join(vault, 'Daily', `${today}.md`), 'utf8');
    if (!raw.includes(`- [x] E2E: проверить Лёгкость 📅 ${today} ✅ ${today}`)) throw new Error('В файле нет отметки выполнения');
  });

  await step('Вечерний итог сохраняется в секцию заметки', async () => {
    await page.getByLabel('review').fill('Итог из e2e');
    await page.locator('section', { hasText: 'Вечерний итог' }).getByRole('button', { name: 'Сохранить' }).click();
    await expectText('Сохранено в ежедневную заметку');
    const today = (await (await fetch(`${base}/api/health`)).json()).today;
    const raw = await fs.readFile(path.join(vault, 'Daily', `${today}.md`), 'utf8');
    if (!/## Итог дня\nИтог из e2e/.test(raw)) throw new Error('Итог не записан');
  });

  await step('Неделя и месяц в разделе «Сегодня»', async () => {
    await page.getByRole('tab', { name: 'Неделя' }).click();
    await page.locator('.week .col').first().waitFor();
    await page.getByRole('tab', { name: 'Месяц' }).click();
    await page.locator('.cal .day').first().waitFor();
  });

  await step('Глобальный поиск находит заметку и открывает её', async () => {
    await page.keyboard.press('Control+k');
    await page.getByLabel('Поисковый запрос').fill('собеседован');
    await expectText('Как проходить продуктовые собеседования');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/note\?path=/);
    await expectText('Обратные ссылки');
    await shot('note');
  });

  await step('Проект: создание под цель и добавление задачи в заметку проекта', async () => {
    await page.goto(`${base}/projects`);
    await page.getByRole('button', { name: 'Новый проект' }).click();
    await page.getByLabel('Название').fill('E2E проект');
    await page.getByLabel('Цель').selectOption({ label: 'Пробежать полумарафон' });
    await page.getByRole('button', { name: 'Создать' }).click();
    await page.waitForURL(/projects\/view/);
    await page.getByLabel('Новая задача').fill('Первая задача проекта');
    await page.getByLabel('Новая задача').press('Enter');
    await expectText('Первая задача проекта');
    const raw = await fs.readFile(path.join(vault, 'Projects', 'E2E проект.md'), 'utf8');
    if (!raw.includes('goal: "[[Пробежать полумарафон]]"') || !raw.includes('- [ ] Первая задача проекта')) throw new Error(raw);
    await shot('project');
  });

  await step('«Стратегия» показывает цели, цикл и новый проект под целью', async () => {
    await page.goto(`${base}/strategy`);
    await expectText('Найти работу продакт-менеджером');
    await expectText('E2E проект');
    await shot('strategy');
  });

  await step('Идея превращается в проект', async () => {
    await page.goto(`${base}/ideas`);
    await page.getByLabel('Название идеи').fill('E2E идея');
    await page.getByRole('button', { name: 'Сохранить идею' }).click();
    const card = page.locator('.card', { hasText: 'E2E идея' }).first();
    await card.waitFor();
    await card.getByRole('button', { name: 'В проект' }).click();
    await expectText('Создано:');
    await fs.access(path.join(vault, 'Projects', 'E2E идея.md'));
    await shot('ideas');
  });

  await step('Бэклог: фильтр и перенос задачи на сегодня', async () => {
    await page.goto(`${base}/backlog`);
    await page.getByLabel('Поиск по задачам').fill('утеплитель');
    const item = page.locator('li.task', { hasText: 'Выбрать утеплитель' });
    await item.waitFor();
    await item.hover();
    await item.getByRole('button', { name: 'Изменить срок' }).click();
    await item.getByRole('button', { name: 'Сегодня' }).click();
    await page.locator('li.task', { hasText: 'Выбрать утеплитель' }).waitFor({ state: 'detached' });
    const raw = await fs.readFile(path.join(vault, 'Projects', 'Ремонт балкона.md'), 'utf8');
    if (!/Выбрать утеплитель 📅 \d{4}-\d{2}-\d{2}/.test(raw)) throw new Error('Срок не записан');
    await shot('backlog');
  });

  await step('Бэклог: выполненная задача видна в «Недавно выполненных» и возвращается «Отменить»', async () => {
    await page.goto(`${base}/backlog`);
    const item = page.locator('li.task', { hasText: 'Получить три сметы' }).first();
    await item.waitFor();
    await item.getByRole('button', { name: 'Отметить выполненной' }).click();
    await expectText('Выполнено: «Получить три сметы»');
    const done = page.locator('section', { hasText: 'Недавно выполненные' }).locator('li.task', { hasText: 'Получить три сметы' });
    await done.waitFor();
    await page.getByRole('button', { name: 'Отменить' }).click();
    await expectText('Задача снова в работе');
    await done.waitFor({ state: 'detached' });
    const raw = await fs.readFile(path.join(vault, 'Projects', 'Ремонт балкона.md'), 'utf8');
    if (!/- \[ \] Получить три сметы/.test(raw)) throw new Error('Задача не вернулась в работу');
  });

  await step('Задачу можно переименовать, удалить и вернуть «Отменить»', async () => {
    await page.goto(`${base}/backlog`);
    const file = path.join(vault, 'Projects', 'Ремонт балкона.md');
    const item = page.locator('li.task', { hasText: 'Получить три сметы' }).first();
    await item.hover();
    await item.getByRole('button', { name: 'Изменить задачу: Получить три сметы' }).click();
    await page.getByLabel('Текст задачи').fill('Получить четыре сметы');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    const renamed = page.locator('li.task', { hasText: 'Получить четыре сметы' }).first();
    await renamed.waitFor();
    if (!/- \[ \] Получить четыре сметы/.test(await fs.readFile(file, 'utf8'))) throw new Error('Текст задачи не изменён в файле');
    await renamed.hover();
    await renamed.getByRole('button', { name: 'Удалить задачу: Получить четыре сметы' }).click();
    await renamed.getByRole('button', { name: 'Да, удалить' }).click();
    await expectText('Задача удалена');
    if ((await fs.readFile(file, 'utf8')).includes('Получить четыре сметы')) throw new Error('Задача не удалена');
    await page.getByRole('button', { name: 'Отменить' }).click();
    await expectText('Задача возвращена');
    if (!(await fs.readFile(file, 'utf8')).includes('- [ ] Получить четыре сметы')) throw new Error('Задача не вернулась');
  });

  await step('Работа: вакансия проходит по воронке, собеседование попадает в файл и календарь', async () => {
    await page.goto(`${base}/work`);
    await expectText('Product Manager — Acme');
    await page.getByRole('button', { name: 'Вакансия', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: 'Новая вакансия' });
    await dlg.getByLabel('Название (например, «PM — Acme»)').fill('E2E PM — Зета');
    await dlg.getByLabel('Компания', { exact: true }).fill('Зета');
    await dlg.getByLabel('Ссылка на вакансию').fill('https://zeta.example.com/pm');
    await dlg.getByLabel('Рекрутер').fill('Анна Смирнова');
    await dlg.getByRole('button', { name: 'Создать' }).click();
    await page.waitForURL(/work\/view/);
    await page.getByRole('button', { name: 'Отклик', exact: true }).click();
    await expectText('Интересно → Отклик');
    await page.getByLabel('Дата собеседования').fill('2026-12-10');
    await page.getByLabel('Время').fill('14:30');
    await page.getByRole('button', { name: 'Назначить' }).click();
    await expectText('Отклик → Собеседование');
    const raw = await fs.readFile(path.join(vault, 'Areas/Работа/Вакансии/E2E PM — Зета.md'), 'utf8');
    for (const part of ['status: interview', 'interview: 2026-12-10', 'recruiter: "[[Анна Смирнова]]"', 'company: "[[Зета]]"', '- 2026-12-10 14:30']) {
      if (!raw.includes(part)) throw new Error(`Нет «${part}» в файле:\n${raw}`);
    }
    await fs.access(path.join(vault, 'Resources/Компании/Зета.md'));
    const cal = await (await fetch(`${base}/api/calendar?from=2026-12-10&to=2026-12-10`)).json();
    if (!cal.days[0].items.some((i) => i.title === 'Собеседование: E2E PM — Зета')) throw new Error('Нет в календаре');
    await shot('vacancy');
  });

  await step('Контакты: запись общения с договорённостью и следующим контактом', async () => {
    await page.goto(`${base}/contacts`);
    await expectText('Игорь Петров');
    await page.locator('.contact-card', { hasText: 'Игорь Петров' }).click();
    await page.waitForURL(/contacts\/view/);
    await page.getByLabel('Что обсудили').fill('E2E: обсудили второй этап');
    await page.getByLabel('Договорённость').fill('E2E: отправить смету');
    await page.getByRole('button', { name: 'Записать' }).click();
    await expectText('Записано в историю общения');
    await expectText('E2E: отправить смету');
    const raw = await fs.readFile(path.join(vault, 'Resources/Контакты/Игорь Петров.md'), 'utf8');
    if (!/- \d{4}-\d{2}-\d{2} · звонок: E2E: обсудили второй этап/.test(raw) || !raw.includes('- [ ] E2E: отправить смету')) throw new Error(raw);
    if (raw.includes('next_contact: 2026-11-20')) throw new Error('Прошедший следующий контакт не снят');
    await shot('contact');
    await page.goto(`${base}/contacts?tab=companies`);
    await expectText('Студия Север');
  });

  await step('Документы: номер скрыт в интерфейсе, создаётся конфиденциальная заметка и задача на продление', async () => {
    await page.goto(`${base}/documents`);
    await page.locator('.li-title', { hasText: 'РВП' }).first().waitFor();
    await page.getByRole('button', { name: 'Документ', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: 'Новый документ' });
    await dlg.getByLabel('Название').fill('E2E Загранпаспорт');
    const numberInput = dlg.getByLabel('Номер документа');
    if ((await numberInput.getAttribute('type')) !== 'password') throw new Error('Номер не скрыт при вводе');
    await numberInput.fill('75 1236789');
    await dlg.getByLabel('Действует до').fill('2027-02-01');
    await dlg.getByRole('button', { name: 'Создать' }).click();
    await page.waitForURL(/documents\/view/);
    await expectText('••••6789');
    if (await page.getByText('75 1236789').count()) throw new Error('Номер виден без нажатия «Показать»');
    await page.getByRole('button', { name: 'Показать номер' }).first().click();
    await expectText('75 1236789');
    await page.getByRole('button', { name: 'Создать задачу на продление' }).click();
    await expectText('Задача на продление создана');
    const raw = await fs.readFile(path.join(vault, 'Areas/Документы/E2E Загранпаспорт.md'), 'utf8');
    if (!raw.includes('sensitive: true') || !raw.includes('number: 75 1236789') || !raw.includes('- [ ] Продлить: E2E Загранпаспорт (до 2027-02-01)')) throw new Error(raw);
    const s = await (await fetch(`${base}/api/search?q=${encodeURIComponent('Загранпаспорт')}`)).json();
    if (s.results.some((r) => r.snippet)) throw new Error('Сниппет конфиденциального документа в поиске');
    await shot('document');
  });

  await step('Главная показывает напоминания: контакты, документы, собеседования', async () => {
    await page.goto(base);
    const card = page.locator('section', { hasText: 'Напоминания' });
    await card.getByText('Продлить: РВП').waitFor();
    await card.getByText('Собеседование: Product Manager — Acme').waitFor();
    await page.getByRole('button', { name: 'Работа и люди' }).click();
    const flyout = page.getByRole('group', { name: 'Работа и люди' }).last();
    for (const name of ['Работа', 'Контакты', 'Документы']) {
      await flyout.getByRole('link', { name, exact: true }).waitFor();
    }
    await page.keyboard.press('Escape');
  });

  await step('Боковая панель: группы выплывают, раздел можно закрепить и открепить', async () => {
    await page.goto(base);
    const rail = page.getByRole('navigation', { name: 'Разделы' });
    const railLinks = await rail.getByRole('link').count();
    if (railLinks > 10) throw new Error(`На панели слишком много ссылок: ${railLinks}`);
    if (await rail.getByRole('link', { name: 'Финансы', exact: true }).count()) throw new Error('Финансы должны быть в группе, а не на панели');
    await rail.getByRole('button', { name: 'Сферы жизни' }).click();
    const flyout = page.locator('#nav-flyout');
    await flyout.getByRole('link', { name: 'Путешествия', exact: true }).waitFor();
    await flyout.getByRole('button', { name: 'Закрепить «Финансы» на панели' }).click();
    await rail.getByRole('link', { name: 'Финансы', exact: true }).waitFor();
    await flyout.getByRole('link', { name: 'Путешествия', exact: true }).click();
    await page.getByRole('heading', { name: 'Путешествия' }).waitFor();
    if (await flyout.count()) throw new Error('Меню группы не закрылось после перехода');
    await page.reload();
    await rail.getByRole('link', { name: 'Финансы', exact: true }).waitFor();
    await rail.getByRole('button', { name: 'Сферы жизни' }).click();
    await flyout.getByRole('button', { name: 'Открепить «Финансы» с панели' }).click();
    await rail.getByRole('link', { name: 'Финансы', exact: true }).waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await flyout.waitFor({ state: 'detached' });
  });

  await step('Изменение файла в Obsidian появляется без перезагрузки', async () => {
    await page.goto(`${base}/backlog`);
    await page.locator('li.task').first().waitFor();
    await fs.appendFile(path.join(vault, 'Inbox', 'Заметки с созвона с Анной.md'), '- [ ] Задача, добавленная в Obsidian\n');
    await expectText('Задача, добавленная в Obsidian', 8000);
  });

  const todayDate = async () => (await (await fetch(`${base}/api/health`)).json()).today;
  const readVault = (rel) => fs.readFile(path.join(vault, rel), 'utf8');

  await step('Главная и «Сегодня» показывают платежи, тренировки и регулярные дела', async () => {
    await page.goto(base);
    await expectText('Платежи на 7 дней');
    await expectText('Тренировки сегодня');
    await expectText('Регулярное на сегодня');
    await page.goto(`${base}/today`);
    await expectText('Регулярное, даты, поездки и платежи');
  });

  await step('Финансы: операция записывается в таблицу месяца', async () => {
    await page.goto(`${base}/finance`);
    await page.getByRole('tab', { name: 'Операции' }).click();
    await page.getByLabel('Сумма', { exact: true }).fill('1234');
    await page.getByLabel('Категория', { exact: true }).fill('Продукты');
    await page.getByLabel('Описание', { exact: true }).fill('E2E покупка');
    await page.getByRole('button', { name: 'Записать' }).click();
    await expectText('E2E покупка');
    const month = (await todayDate()).slice(0, 7);
    const raw = await readVault(`Areas/Финансы/Операции/${month}.md`);
    if (!/\| Продукты \| E2E покупка \|/.test(raw)) throw new Error('Операция не записана');
    await shot('finance');
  });

  await step('Финансы: операцию можно изменить, удалить и вернуть «Отменить»', async () => {
    const month = (await todayDate()).slice(0, 7);
    const file = `Areas/Финансы/Операции/${month}.md`;
    await page.getByRole('button', { name: 'Изменить операцию: E2E покупка' }).click();
    const row = page.locator('tr', { has: page.getByRole('button', { name: 'Сохранить' }) });
    await row.getByLabel('Сумма', { exact: true }).fill('2000');
    await row.getByLabel('Описание', { exact: true }).fill('E2E покупка исправлена');
    await row.getByRole('button', { name: 'Сохранить' }).click();
    await expectText('Операция изменена');
    if (!/\| 2000 \| Продукты \| E2E покупка исправлена \|/.test(await readVault(file))) throw new Error('Операция не изменена в файле');
    await page.getByRole('button', { name: 'Удалить операцию: E2E покупка исправлена' }).click();
    await page.getByRole('button', { name: 'Да, удалить' }).click();
    await expectText('Операция удалена');
    if ((await readVault(file)).includes('E2E покупка исправлена')) throw new Error('Операция не удалена из файла');
    await page.getByRole('button', { name: 'Отменить' }).click();
    await expectText('Операция возвращена');
    if (!(await readVault(file)).includes('E2E покупка исправлена')) throw new Error('Операция не вернулась');
  });

  await step('Финансы: оплата подписки переносит дату следующего платежа', async () => {
    const before = await readVault('Areas/Финансы/Подписки/Яндекс Плюс.md');
    const next = before.match(/next_payment: (\S+)/)[1];
    await page.goto(`${base}/finance`);
    await page.getByRole('button', { name: 'Оплачено: Яндекс Плюс' }).first().click();
    await expectText('Оплата записана');
    const after = await readVault('Areas/Финансы/Подписки/Яндекс Плюс.md');
    const moved = after.match(/next_payment: (\S+)/)[1];
    if (!(moved > next)) throw new Error(`Дата не перенесена: ${next} → ${moved}`);
  });

  await step('Здоровье: тренировка отмечается выполненной, показатели дня сохраняются', async () => {
    await page.goto(`${base}/health`);
    await page.getByRole('button', { name: /Выполнено: .*Силовая А/ }).first().click();
    await expectText('Тренировка отмечена выполненной');
    const w = await readVault('Areas/Здоровье/Тренировки/2026-11-24 Силовая А.md');
    if (!/status: done/.test(w)) throw new Error('Статус не записан');
    await page.getByLabel('Вода, л').fill('1,5');
    await page.getByRole('button', { name: 'Сохранить показатели' }).click();
    await expectText('Показатели записаны');
    const daily = await readVault(`Daily/${await todayDate()}.md`);
    if (!/water: 1\.5/.test(daily)) throw new Error('Вода не записана в ежедневную заметку');
    await shot('health');
  });

  await step('Регулярное дело отмечается сделанным', async () => {
    await page.getByRole('button', { name: 'Сделано: Витамин D' }).first().click();
    await expectText('сегодня ✓');
    const r = await readVault('Areas/Здоровье/Регулярное/Витамин D.md');
    if (!r.includes(`last_done: ${await todayDate()}`)) throw new Error('last_done не обновлён');
  });

  await step('Обучение: прогресс книги сохраняется', async () => {
    await page.goto(`${base}/learning`);
    await page.getByLabel('Прогресс: Inspired').fill('180');
    await page.getByLabel('Прогресс: Inspired').press('Enter');
    await expectText('180');
    const b = await readVault('Resources/Обучение/Книги/Inspired.md');
    if (!/progress: 180/.test(b)) throw new Error('Прогресс не записан');
    await shot('learning');
  });

  await step('Записи в заметке: цитату можно изменить, удалить и вернуть', async () => {
    const rel = 'Resources/Обучение/Книги/Inspired.md';
    await page.goto(`${base}/item?path=${encodeURIComponent(rel)}`);
    await page.getByRole('button', { name: /Записи в заметке/ }).click();
    await page.getByRole('button', { name: /^Изменить запись: Лучшие команды/ }).click();
    await page.getByLabel('Текст записи').fill('Лучшие команды любят проблему. (с. 45)');
    await page.getByLabel('Текст записи').press('Enter');
    await expectText('Запись изменена');
    if (!(await readVault(rel)).includes('> Лучшие команды любят проблему. (с. 45)')) throw new Error('Цитата не изменена');
    await page.getByRole('button', { name: /^Удалить запись: Лучшие команды любят/ }).click();
    await page.getByRole('button', { name: 'Да, удалить' }).click();
    await expectText('Запись удалена');
    if ((await readVault(rel)).includes('любят проблему')) throw new Error('Цитата не удалена');
    await page.getByRole('button', { name: 'Отменить' }).click();
    await expectText('Запись возвращена');
    if (!(await readVault(rel)).includes('> Лучшие команды любят проблему. (с. 45)')) throw new Error('Цитата не вернулась');
  });

  await step('Обучение: аудиофайл прикрепляется, играет в плеере и удаляется с «Отменить»', async () => {
    const rel = 'Resources/Обучение/Книги/Inspired.md';
    // 0,5 секунды тишины в формате WAV.
    const samples = 4000;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
    await page.goto(`${base}/item?path=${encodeURIComponent(rel)}`);
    await page.getByLabel('Выбрать аудио или видео').setInputFiles({ name: 'Лекция E2E.wav', mimeType: 'audio/wav', buffer: wav });
    await expectText('Прикреплено: Лекция E2E.wav');
    const audio = page.getByLabel('Аудио: Лекция E2E');
    await audio.waitFor();
    const duration = await audio.evaluate((el) => new Promise((res) => (el.readyState >= 1 ? res(el.duration) : el.addEventListener('loadedmetadata', () => res(el.duration)))));
    if (!(duration > 0.4 && duration < 0.6)) throw new Error(`Плеер не прочитал файл: ${duration}`);
    await fs.access(path.join(vault, 'Resources/Вложения/Лекция E2E.wav'));
    if (!(await readVault(rel)).includes('![[Лекция E2E.wav]]')) throw new Error('Ссылка на файл не записана в заметку');
    await page.getByRole('button', { name: 'Удалить медиа: Лекция E2E' }).click();
    await page.getByRole('button', { name: 'Да, удалить' }).click();
    await expectText('Убрано: «Лекция E2E»');
    await fs.access(path.join(vault, '.trash/Лекция E2E.wav'));
    await page.getByRole('button', { name: 'Отменить' }).click();
    await expectText('Возвращено');
    await audio.waitFor();
    await fs.access(path.join(vault, 'Resources/Вложения/Лекция E2E.wav'));
  });

  await step('Практики: запись попадает в ежедневную заметку', async () => {
    await page.goto(`${base}/practices`);
    await page.getByLabel('Минут').fill('15');
    await page.getByLabel('Комментарий к практике').fill('E2E дыхание');
    await page.getByRole('button', { name: 'Записать', exact: true }).click();
    await expectText('Практика записана');
    const daily = await readVault(`Daily/${await todayDate()}.md`);
    if (!/## Практики[\s\S]*15 мин[\s\S]*E2E дыхание/.test(daily)) throw new Error('Практика не записана');
    await shot('practices');
  });

  await step('Дом: покупка с ценой отмечается и пишет расход в финансы', async () => {
    await page.goto(`${base}/home`);
    await page.getByLabel('Цена: Лампочки E27 ×4').fill('560');
    await page.getByRole('button', { name: 'Куплено: Лампочки E27 ×4' }).click();
    await expectText('расход записан');
    const list = await readVault('Areas/Дом/Покупки.md');
    if (!list.includes('- [x] Лампочки E27 ×4')) throw new Error('Покупка не отмечена');
    const month = (await todayDate()).slice(0, 7);
    const ledger = await readVault(`Areas/Финансы/Операции/${month}.md`);
    if (!ledger.includes('Лампочки E27')) throw new Error('Расход не записан в операции');
    await shot('house');
  });

  await step('Главная показывает ближайший день рождения и поездку', async () => {
    await page.goto(base);
    await expectText('Ближайшая поездка');
    await expectText('Тбилиси — декабрь 2026');
    await expectText('День рождения: Ольга Иванова');
  });

  await step('Знания: поиск и заметка для висячей ссылки', async () => {
    await page.goto(`${base}/knowledge`);
    await page.getByLabel('Поиск по знаниям').fill('резервная копия');
    await expectText('Резервная копия хранилища');
    await page.getByLabel('Поиск по знаниям').fill('');
    await page.getByRole('button', { name: 'Создать заметку: North Star Metric' }).first().click();
    await expectText('Заметка создана');
    await page.getByRole('heading', { name: 'North Star Metric' }).waitFor();
    const n = await readVault('Resources/Знания/North Star Metric.md');
    if (!n.includes('Ссылаются: [[Метрики продукта]]')) throw new Error('Заметка не создана');
    await shot('knowledge');
  });

  await step('Знания: связь между заметками пишется в секцию «Связи»', async () => {
    await page.goto(`${base}/knowledge/view?path=${encodeURIComponent('Resources/Знания/Инструкции/Резервная копия хранилища.md')}`);
    await page.getByLabel('Связать с заметкой').fill('Метрики');
    await page.getByRole('button', { name: 'Добавить ссылку: Метрики продукта' }).click();
    await expectText('Ссылка добавлена');
    const n = await readVault('Resources/Знания/Инструкции/Резервная копия хранилища.md');
    if (!/## Связи\n- \[\[Метрики продукта\]\]/.test(n)) throw new Error('Ссылка не записана');
  });

  await step('Путешествия: оплата брони и список вещей', async () => {
    await page.goto(`${base}/travel`);
    await page.getByRole('link', { name: /Тбилиси — декабрь 2026/ }).first().click();
    await page.getByRole('heading', { name: 'Тбилиси — декабрь 2026' }).waitFor();
    await page.getByRole('button', { name: 'Оплачено: Перелёт Москва — Тбилиси' }).click();
    await expectText('расход записан');
    const b = await readVault('Areas/Путешествия/Брони/Перелёт Москва — Тбилиси.md');
    if (!/paid: true/.test(b)) throw new Error('Бронь не отмечена');
    const month = (await todayDate()).slice(0, 7);
    if (!(await readVault(`Areas/Финансы/Операции/${month}.md`)).includes('Перелёт Москва — Тбилиси')) throw new Error('Расход не записан');
    await page.getByRole('button', { name: '+ Базовый' }).click();
    await expectText('Добавлено пунктов');
    if (!(await readVault('Areas/Путешествия/Тбилиси — декабрь 2026.md')).includes('- [ ] Пауэрбанк')) throw new Error('Вещи не добавлены');
    await shot('trip');
  });

  await step('Отношения: «Связались» и идея подарка', async () => {
    await page.goto(`${base}/relationships`);
    await expectText('Годовщина свадьбы');
    await page.getByRole('button', { name: 'Связались: Ольга Иванова' }).click();
    await expectText('Записано');
    const o = await readVault('Resources/Контакты/Ольга Иванова.md');
    if (!o.includes(`last_contact: ${await todayDate()}`)) throw new Error('Дата связи не записана');
    await shot('relationships');
    await page.goto(`${base}/contacts/view?path=${encodeURIComponent('Resources/Контакты/Мама.md')}`);
    await page.getByLabel('Идея подарка').fill('Тёплый плед');
    await page.getByRole('button', { name: 'Идея', exact: true }).click();
    await expectText('Идея подарка записана');
    if (!(await readVault('Resources/Контакты/Мама.md')).includes('- Тёплый плед')) throw new Error('Идея не записана');
  });

  await step('Дневник: запись сохраняется в ежедневную заметку', async () => {
    const today = await todayDate();
    await page.goto(`${base}/journal`);
    await page.getByLabel('Запись дневника').fill('E2E: день прошёл спокойно');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expectText('Запись сохранена');
    if (!(await readVault(`Daily/${today}.md`)).includes('## Дневник\nE2E: день прошёл спокойно')) throw new Error('Запись не попала в заметку');
    await page.getByRole('button', { name: 'Настроение: 4' }).click();
    await page.waitForFunction(async (d) => (await (await fetch(`/api/journal/entry?date=${d}`)).json()).mood === 4, today);
    await shot('journal');
  });

  await step('Итоги недели: цифры, выводы и сохранение в Obsidian', async () => {
    await page.goto(`${base}/journal?tab=reviews`);
    await expectText('Выполненные задачи по дням');
    await expectText('Выводы');
    await page.getByLabel('Что получилось').fill('E2E: итог недели');
    await page.getByRole('button', { name: 'Сохранить итоги в Obsidian' }).click();
    await expectText('Итоги сохранены');
    const r = await (await fetch(`${base}/api/reviews`)).json();
    if (!r.reviews.length) throw new Error('Итоги не найдены');
    const text = await readVault(r.reviews[0].path);
    if (!/type: review/.test(text) || !text.includes('## Что получилось\nE2E: итог недели')) throw new Error('Заметка итогов неверная');
    await page.getByRole('button', { name: 'Обновить итоги в Obsidian' }).waitFor();
    await shot('review');
  });

  await step('Помощник: план дня записывает приоритеты только по кнопке', async () => {
    const today = await todayDate();
    const before = await readVault(`Daily/${today}.md`);
    await page.goto(`${base}/assistant`);
    await expectText('Главное (три дела)');
    await expectText('Платный ИИ не подключён');
    if ((await readVault(`Daily/${today}.md`)) !== before) throw new Error('Помощник изменил заметку без нажатия');
    await page.getByRole('button', { name: /приоритеты дня/ }).click();
    const confirm = page.getByRole('button', { name: 'Да, заменить' });
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await expectText('Приоритеты записаны');
    if (!/## Приоритеты\n1\. /.test(await readVault(`Daily/${today}.md`))) throw new Error('Приоритеты не записаны');
    await shot('assistant-plan');
  });

  await step('Помощник: дела из заметки превращаются в задачи', async () => {
    await page.goto(`${base}/note?path=${encodeURIComponent('Inbox/Заметки с созвона с Анной.md')}`);
    await page.locator('a[href^="/assistant?tool=note"]').click();
    await expectText('Узнать вилку зарплаты в Beta Bank');
    await expectText('Связанные записи');
    await page.getByRole('button', { name: 'Создать задачу' }).first().click();
    await expectText('Задача создана');
    const today = await todayDate();
    if (!(await readVault(`Daily/${today}.md`)).includes('- [ ] Узнать вилку зарплаты в Beta Bank [[Заметки с созвона с Анной]]')) throw new Error('Задача не создана');
    await shot('assistant-note');
  });

  await step('Помощник: просрочки и поиск работы', async () => {
    await page.goto(`${base}/assistant?tool=overdue`);
    await expectText('Разбор просрочек');
    await page.goto(`${base}/assistant?tool=job`);
    await expectText('Воронка');
    await expectText('Тестовое до');
  });

  await step('Документы недоступны помощнику', async () => {
    const r = await fetch(`${base}/api/assistant/related?path=${encodeURIComponent('Areas/Документы/РВП.md')}`);
    if (r.status !== 403) throw new Error(`Ожидался отказ, получено ${r.status}`);
  });

  await step('Удаление заметки с подтверждением в корзину Obsidian', async () => {
    await page.goto(`${base}/ideas`);
    await page.getByRole('button', { name: 'Удалить: Telegram-канал о продуктовой аналитике' }).click();
    await page.getByRole('button', { name: 'Да, удалить' }).click();
    await expectText('лежит в корзине Obsidian');
    await fs.access(path.join(vault, '.trash/Telegram-канал о продуктовой аналитике.md'));
    if ((await page.getByText('Telegram-канал о продуктовой аналитике').count()) > 0) throw new Error('Идея осталась в списке');
  });

  await step('Окно программы: внешняя ссылка уходит в браузер по умолчанию, а не в новое окно', async () => {
    const opened = [];
    await page.route('**/api/open-external', async (route) => {
      opened.push(route.request().postDataJSON().url);
      await route.fulfill({ json: { ok: true } });
    });
    const popups = [];
    const onPopup = (p) => popups.push(p);
    page.on('popup', onPopup);
    await page.goto(`${base}/work/view?path=${encodeURIComponent('Areas/Работа/Вакансии/Product Manager — Acme.md')}&shell=mac`);
    if (new URL(page.url()).searchParams.has('shell')) throw new Error('Параметр shell остался в адресе');
    await page.getByRole('link', { name: 'Вакансия' }).click();
    await page.waitForTimeout(300);
    page.off('popup', onPopup);
    await page.unroute('**/api/open-external');
    if (opened[0] !== 'https://example.com/jobs/acme-pm') throw new Error(`open-external: ${JSON.stringify(opened)}`);
    if (popups.length) throw new Error('Открылось новое окно браузера');
    await page.evaluate(() => sessionStorage.removeItem('frame-shell'));
  });

  const post = (url, body, method = 'POST') =>
    fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', 'X-Frame-OS': '1' }, body: JSON.stringify(body) }).then((r) => r.json());
  const CYCLE = 'Areas/Cycles/Цикл 2026 Q4.md';

  await step('Главная: листаемые карточки «Сегодня» и «Цикл», задача в текущую фазу', async () => {
    await page.goto(base);
    await expectText('Сегодня в фокусе');
    await page.getByRole('tab', { name: 'Цикл', exact: true }).click();
    await expectText('Главная цель');
    await page.getByLabel('Новая задача текущей фазы').fill('E2E шаг фазы');
    await page.getByLabel('Новая задача текущей фазы').press('Enter');
    await page.locator('.deck-card li.task', { hasText: 'E2E шаг фазы' }).waitFor();
    if (!/## Фаза: [^\n]+\n(?:- .*\n)*- \[ \] E2E шаг фазы/.test(await readVault(CYCLE))) throw new Error('Задача не записана в секцию фазы');
    await page.getByRole('button', { name: 'Показать: Сегодня' }).click();
    await expectText('Сегодня в фокусе');
    await shot('home-deck');
  });

  await step('Цикл: гипотеза, статус, дневник цикла, рефлексия и отчёт', async () => {
    await page.goto(`${base}/cycle`);
    await expectText('Главная цель');
    await page.getByRole('tab', { name: /Гипотезы/ }).click();
    await page.getByLabel('Новая гипотеза').fill('E2E гипотеза');
    await page.getByRole('button', { name: 'Добавить гипотезу' }).click();
    const row = page.locator('li.hyp', { hasText: 'E2E гипотеза' });
    await row.waitFor();
    await row.getByRole('button', { name: 'Подтвердилась', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('li.hyp:last-child button[aria-pressed="true"]')?.textContent === 'Подтвердилась');
    await page.getByRole('tab', { name: /Дневник/ }).click();
    await page.getByLabel('Запись в дневник цикла').fill('E2E запись цикла');
    await page.getByRole('button', { name: 'Записать' }).click();
    await expectText('E2E запись цикла');
    await page.getByRole('tab', { name: 'Рефлексия' }).click();
    await page.getByLabel('Рефлексия цикла').fill('E2E рефлексия');
    await page.getByRole('button', { name: 'Сохранить' }).click();
    await expectText('Сохранено в заметку цикла');
    await page.getByRole('tab', { name: 'Отчёт' }).click();
    await expectText('Выводы');
    const raw = await readVault(CYCLE);
    for (const s of ['- ✅ E2E гипотеза', '· E2E запись цикла', '## Рефлексия\nE2E рефлексия']) if (!raw.includes(s)) throw new Error(`Нет в заметке: ${s}`);
    await shot('cycle');
  });

  await step('Календарь: задача перетаскивается на другой день, клавиши переключают вид', async () => {
    const today = await todayDate();
    await post('/api/tasks', { text: 'E2E перетащить', due: today });
    const dow = (new Date(`${today}T12:00:00`).getDay() + 6) % 7;
    const target = new Date(`${today}T12:00:00`);
    target.setDate(target.getDate() + (dow < 6 ? 1 : -1));
    const iso = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(target.getDate()).padStart(2, '0')}`;
    await page.goto(`${base}/today?view=week&date=${today}`);
    const item = page.locator('.week .item', { hasText: 'E2E перетащить' });
    await item.waitFor();
    await item.dragTo(page.locator('.week .col').nth(dow < 6 ? dow + 1 : dow - 1));
    await expectText('перенесена на');
    const raw = await readVault(`Daily/${today}.md`);
    if (!raw.includes(`- [ ] E2E перетащить 📅 ${iso}`)) throw new Error('Срок не изменился в файле');
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('m');
    await page.getByRole('tab', { name: 'Месяц', selected: true }).waitFor();
    await page.keyboard.press('w');
    await page.getByRole('tab', { name: 'Неделя', selected: true }).waitFor();
    await expectText('Тренировки и регулярное');
  });

  await step('Бэклог выезжает панелью поверх раздела и назначает срок', async () => {
    await page.goto(`${base}/finance`);
    await page.getByRole('link', { name: 'Бэклог', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Бэклог' });
    await drawer.waitFor();
    if (!page.url().endsWith('/finance')) throw new Error('Панель увела со страницы');
    await drawer.getByLabel('Новая задача в бэклог').fill('E2E из панели');
    await drawer.getByLabel('Новая задача в бэклог').press('Enter');
    const row = drawer.locator('.drawer-task', { hasText: 'E2E из панели' });
    await row.waitFor();
    await row.getByRole('button', { name: 'Назначить срок: E2E из панели' }).click();
    await row.getByRole('button', { name: 'Пн' }).click();
    await row.getByRole('button', { name: 'Назначить срок', exact: true }).click();
    await drawer.getByText('«E2E из панели» →').waitFor();
    await row.waitFor({ state: 'detached' });
    const today = await todayDate();
    if (!/- \[ \] E2E из панели 📅 \d{4}-\d{2}-\d{2}/.test(await readVault(`Daily/${today}.md`))) throw new Error('Срок не записан');
    await shot('backlog-drawer');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
  });

  await step('Тёмная тема и мобильная ширина', async () => {
    await page.goto(base);
    await page.getByRole('button', { name: 'Сменить тему' }).click();
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    if (theme !== 'dark') throw new Error(`theme=${theme}`);
    await shot('home-dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base);
    await page.getByRole('heading', { name: 'Главная' }).waitFor();
    await page.locator('li.task').first().waitFor();
    const overflow = await page.evaluate(() => {
      const w = window.innerWidth;
      if (document.documentElement.scrollWidth <= w + 1) return null;
      return [...document.querySelectorAll('body *')]
        .filter((e) => e.getBoundingClientRect().right > w + 1)
        .slice(-3)
        .map((e) => `${e.tagName.toLowerCase()}.${e.className}: ${(e.textContent ?? '').slice(0, 40)}`)
        .join('; ');
    });
    if (overflow) throw new Error(`Горизонтальная прокрутка на мобильной ширине: ${overflow}`);
    await shot('home-mobile');
  });

  await step('Ошибки показываются понятным сообщением', async () => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(`${base}/note?path=${encodeURIComponent('Нет/такой заметки.md')}`);
    await expectText('Заметка не найдена');
  });

  await step('В консоли браузера нет ошибок', async () => {
    const real = consoleErrors.filter((e) => !/404|Not Found/.test(e));
    if (real.length) throw new Error(real.join('\n'));
  });
} catch (e) {
  console.error(e);
  results.push([false, 'запуск']);
} finally {
  await browser?.close();
  server.kill();
  await fs.rm(tmp, { recursive: true, force: true });
}

const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed} из ${results.length} сценариев прошли`);
process.exit(failed ? 1 : 0);
