import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript helper shared with the command line
import { keys } from '../scripts/i18n-keys.mjs';
import { pl } from '../src/i18n/pl';
import { zh } from '../src/i18n/zh';
import { ar } from '../src/i18n/ar';

const ALL: string[] = keys();
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

describe.each([['Polish', pl], ['Chinese', zh], ['Arabic', ar]] as const)('%s translation', (_name, cat) => {
  it('has every string the app shows', () => {
    expect(ALL.length).toBeGreaterThan(300);
    expect(ALL.filter((k) => !(k in cat))).toEqual([]);
  });
  it('has nothing the app no longer shows', () => {
    const known = new Set(ALL);
    expect(Object.keys(cat).filter((k) => !known.has(k))).toEqual([]);
  });
  it('keeps every {placeholder}, and leaves nothing empty', () => {
    expect(Object.entries(cat).filter(([k, v]) => holes(k) !== holes(v)).map(([k]) => k)).toEqual([]);
    expect(Object.entries(cat).filter(([, v]) => !v.trim()).map(([k]) => k)).toEqual([]);
  });
});

describe('switching language', async () => {
  const { screen } = await import('@testing-library/react');
  const { baseRoutes, mockFetch, renderApp } = await import('./harness');
  it('changes the screen at once and is remembered', async () => {
    mockFetch(baseRoutes());
    const { user, unmount } = renderApp('/nowhere');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('This page does not exist.');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'pl');
    expect(await screen.findByRole('heading', { level: 1, name: 'Ta strona nie istnieje.' })).toBeInTheDocument();
    expect(localStorage.getItem('ace_lang')).toBe('pl');
    unmount();
    renderApp('/nowhere');
    expect(await screen.findByRole('heading', { level: 1, name: 'Ta strona nie istnieje.' })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Język' }), 'zh');
    expect(await screen.findByRole('heading', { level: 1, name: '此页面不存在。' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('zh-Hans');
    expect(document.documentElement.dir).toBe('ltr');
  });
  it('reads right to left in Arabic, and back', async () => {
    mockFetch(baseRoutes());
    localStorage.setItem('ace_lang', 'en');
    const { user } = renderApp('/nowhere');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'ar');
    expect(await screen.findByRole('heading', { level: 1, name: 'هذه الصفحة غير موجودة.' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.getElementById('font-ar')).not.toBeNull();
    await user.selectOptions(screen.getByRole('combobox', { name: 'اللغة' }), 'en');
    expect(await screen.findByRole('heading', { level: 1, name: 'This page does not exist.' })).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('ltr');
  });
});
