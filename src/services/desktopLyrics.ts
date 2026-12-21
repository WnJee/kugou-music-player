/**
 * 桌面歌词跨窗口契约 (src/services/desktopLyrics.ts)
 *
 * 桌面端歌词是一个独立透明置顶窗口（label = lyrics），与主窗口共享同一份前端代码。
 * 两个窗口之间只通过 Tauri 事件通信；本文件集中定义事件名、载荷类型、持久化键，
 * 以及主窗口侧「桌面歌词开关」的外部状态（供 PlayerBar 按钮订阅）。
 */

import { useSyncExternalStore } from 'react';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isTauriEnvironment } from './http';
import { readStoreValue, writeStoreValue } from '../utils/store';
import type { LyricLine } from '../types/music';

/** 歌词窗口 label，必须与 tauri.conf.json 里的窗口定义一致 */
export const LYRICS_WINDOW_LABEL = 'lyrics';
/** 持久化文件：enabled（主窗口写）+ layout（歌词窗口写）分键存放，互不覆盖 */
export const DESKTOP_LYRICS_STORE = 'desktop_lyrics.json';
const KEY_ENABLED = 'enabled';
const KEY_LAYOUT = 'layout';

/** 主窗口 -> 歌词窗口：完整播放状态（切歌 / 歌词 / 暂停播放 / 当前行） */
export const EVT_LYRICS_STATE = 'desktop-lyrics:state';
/** 主窗口 -> 歌词窗口：高频进度（100ms 一次，窗口内插值到 60fps） */
export const EVT_LYRICS_PROGRESS = 'desktop-lyrics:progress';
/** 歌词窗口 -> 主窗口：窗口已就绪，请求状态并可显示 */
export const EVT_LYRICS_READY = 'desktop-lyrics:ready';
/** 歌词窗口 -> 主窗口：窗口显示状态变化（关闭按钮 / Cmd+W） */
export const EVT_LYRICS_VISIBILITY = 'desktop-lyrics:visibility';

export interface DesktopLyricsState {
  songName: string;
  singerName: string;
  lyrics: LyricLine[];
  activeIndex: number;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
}

export interface DesktopLyricsProgress {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  activeIndex: number;
}

export interface DesktopLyricsLayout {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  locked?: boolean;
  /** 歌词高亮色（KTV 填充色） */
  color?: string;
  /** 字号（px） */
  fontSize?: number;
  /** 用户手动拖过右下角手柄调整大小；未设置时窗口自动贴合歌词内容 */
  manualSize?: boolean;
}

/** 桌面端 Tauri（排除 Android / iOS 打包的移动端，移动端没有多窗口） */
export function isDesktopTauri(): boolean {
  if (!isTauriEnvironment()) return false;
  return !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

// ---- 开关状态：跨组件共享的最小外部 store ----
let enabled = false;
const enabledListeners = new Set<() => void>();

function publishEnabled(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  enabledListeners.forEach((listener) => listener());
}

function subscribeEnabled(listener: () => void): () => void {
  enabledListeners.add(listener);
  return () => {
    enabledListeners.delete(listener);
  };
}

function getEnabledSnapshot(): boolean {
  return enabled;
}

export function useDesktopLyricsEnabled(): boolean {
  return useSyncExternalStore(subscribeEnabled, getEnabledSnapshot, getEnabledSnapshot);
}

/** 启动恢复：只更新内存状态，不回写 store */
export function hydrateDesktopLyricsEnabled(value: boolean): void {
  publishEnabled(value);
}

export async function loadDesktopLyricsEnabled(): Promise<boolean> {
  return readStoreValue<boolean>(DESKTOP_LYRICS_STORE, KEY_ENABLED, false);
}

/** 用户切换 / 歌词窗口关闭：更新状态并落盘 */
export async function setDesktopLyricsEnabled(value: boolean): Promise<void> {
  publishEnabled(value);
  await writeStoreValue(DESKTOP_LYRICS_STORE, KEY_ENABLED, value);
}

export async function showLyricsWindow(): Promise<void> {
  const win = await WebviewWindow.getByLabel(LYRICS_WINDOW_LABEL);
  if (!win) return;
  await win.setAlwaysOnTop(true);
  await win.show();
}

export async function hideLyricsWindow(): Promise<void> {
  const win = await WebviewWindow.getByLabel(LYRICS_WINDOW_LABEL);
  if (!win) return;
  await win.hide();
}

export async function readDesktopLyricsLayout(): Promise<DesktopLyricsLayout> {
  return readStoreValue<DesktopLyricsLayout>(DESKTOP_LYRICS_STORE, KEY_LAYOUT, {});
}

export async function writeDesktopLyricsLayout(layout: DesktopLyricsLayout): Promise<void> {
  await writeStoreValue(DESKTOP_LYRICS_STORE, KEY_LAYOUT, layout);
}
