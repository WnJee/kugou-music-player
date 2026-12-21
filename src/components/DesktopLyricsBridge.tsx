/**
 * 桌面歌词主窗口桥接 (src/components/DesktopLyricsBridge.tsx)
 *
 * 只渲染在桌面端主窗口，不产生任何 UI：
 * - 监听歌词窗口的 ready / visibility 事件，负责显示隐藏与开关状态落盘
 * - 把当前播放状态（歌曲 / 歌词 / 当前行 / 播放态）广播给歌词窗口
 * - 播放中每 100ms 广播一次进度，歌词窗口本地插值做逐字填充
 */

import React, { useCallback, useEffect, useRef } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { usePlayer } from '../context/PlayerContext';
import { playbackProgress } from '../context/PlaybackProgress';
import {
  EVT_LYRICS_PROGRESS,
  EVT_LYRICS_READY,
  EVT_LYRICS_STATE,
  EVT_LYRICS_VISIBILITY,
  hydrateDesktopLyricsEnabled,
  hideLyricsWindow,
  isDesktopTauri,
  loadDesktopLyricsEnabled,
  setDesktopLyricsEnabled,
  showLyricsWindow,
  useDesktopLyricsEnabled,
  type DesktopLyricsProgress,
  type DesktopLyricsState,
} from '../services/desktopLyrics';

export const DesktopLyricsBridge: React.FC = () => {
  const { currentSong, isPlaying, lyrics, activeLyricIndex } = usePlayer();
  const enabled = useDesktopLyricsEnabled();

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const playbackRef = useRef({ currentSong, isPlaying, lyrics, activeLyricIndex });
  playbackRef.current = { currentSong, isPlaying, lyrics, activeLyricIndex };

  const pushState = useCallback(() => {
    if (!isDesktopTauri()) return;
    const { currentSong, isPlaying, lyrics, activeLyricIndex } = playbackRef.current;
    const { duration } = playbackProgress.getSnapshot();
    const currentTime = playbackProgress.getPreciseTime();
    const payload: DesktopLyricsState = {
      songName: currentSong?.songName ?? '',
      singerName: currentSong?.singerName ?? '',
      lyrics,
      activeIndex: activeLyricIndex,
      isPlaying,
      currentTime,
      duration,
    };
    void emit(EVT_LYRICS_STATE, payload).catch(() => {});
  }, []);

  const pushProgress = useCallback(() => {
    if (!isDesktopTauri()) return;
    const { isPlaying, activeLyricIndex } = playbackRef.current;
    const { duration } = playbackProgress.getSnapshot();
    const currentTime = playbackProgress.getPreciseTime();
    const payload: DesktopLyricsProgress = {
      currentTime,
      duration,
      isPlaying,
      activeIndex: activeLyricIndex,
    };
    void emit(EVT_LYRICS_PROGRESS, payload).catch(() => {});
  }, []);

  // 启动握手：恢复开关状态，监听歌词窗口事件
  useEffect(() => {
    if (!isDesktopTauri()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      });
    };

    register(
      listen(EVT_LYRICS_READY, () => {
        pushState();
        if (enabledRef.current) void showLyricsWindow();
      })
    );

    register(
      listen<boolean>(EVT_LYRICS_VISIBILITY, (event) => {
        void setDesktopLyricsEnabled(Boolean(event.payload));
      })
    );

    void loadDesktopLyricsEnabled().then((value) => {
      if (!disposed) hydrateDesktopLyricsEnabled(value);
    });

    // 歌词窗口可能晚于主窗口就绪：兜底再推一次状态并显示
    const fallback = window.setTimeout(() => {
      pushState();
      if (enabledRef.current) void showLyricsWindow();
    }, 600);

    return () => {
      disposed = true;
      window.clearTimeout(fallback);
      unlisteners.forEach((fn) => fn());
    };
  }, [pushState]);

  // 播放状态变化：同步完整状态（含歌词数组与当前行）
  useEffect(() => {
    if (!isDesktopTauri()) return;
    pushState();
  }, [currentSong, isPlaying, lyrics, activeLyricIndex, pushState]);

  // 开关变化：显示 / 隐藏歌词窗口
  useEffect(() => {
    if (!isDesktopTauri()) return;
    if (enabled) {
      pushState();
      void showLyricsWindow();
    } else {
      void hideLyricsWindow();
    }
  }, [enabled, pushState]);

  // 播放中高频进度推送（100ms 一次）
  useEffect(() => {
    if (!isDesktopTauri() || !enabled) return;
    pushProgress();
    const timer = window.setInterval(pushProgress, 100);
    return () => window.clearInterval(timer);
  }, [enabled, pushProgress]);

  return null;
};
