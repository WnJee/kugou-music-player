/**
 * 桌面歌词窗口 (src/components/DesktopLyrics.tsx)
 *
 * 独立透明置顶窗口（label = lyrics），KTV 单行模式：
 * - 当前行大字号居中，高亮色随播放进度从左到右实时推进；下一行小字预告
 * - 不做滚动 / 放大动画，字号与高亮色由用户手动设置并持久化
 * - 空白处拖动窗口，右下角手柄调整大小，锁定后两者禁用
 * - 窗口默认自动贴合歌词内容（无多余空白），手动拖过大小手柄后改为固定尺寸
 * - 进度由主窗口 100ms 推送精确 audio.currentTime，这里 rAF 插值到 60fps
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { LogicalPosition, LogicalSize } from '@tauri-apps/api/dpi';
import { getCurrentWindow, primaryMonitor } from '@tauri-apps/api/window';
import { AArrowDown, AArrowUp, Lock, LockOpen, MoveDiagonal2, Palette, X } from 'lucide-react';
import {
  EVT_LYRICS_PROGRESS,
  EVT_LYRICS_READY,
  EVT_LYRICS_STATE,
  EVT_LYRICS_VISIBILITY,
  readDesktopLyricsLayout,
  writeDesktopLyricsLayout,
  type DesktopLyricsLayout,
  type DesktopLyricsProgress,
  type DesktopLyricsState,
} from '../services/desktopLyrics';

const DEFAULT_WIDTH = 420;
const DEFAULT_HEIGHT = 100;
/** 首次出现时距屏幕底部的距离（给 Dock / 任务栏留位） */
const DEFAULT_BOTTOM_GAP = 140;
const DEFAULT_FONT_SIZE = 24;
const DEFAULT_COLOR = '#8fb7ff';
const MIN_FONT_SIZE = 20;
const MAX_FONT_SIZE = 160;
const FONT_STEP = 4;

/** KTV 高亮色预设：赭橙主色 + 暖白 + 几种舞台色 */
const COLOR_PRESETS = [
  '#e08a5e',
  '#f6f2e9',
  '#f0c26a',
  '#6fd3c7',
  '#8fb7ff',
  '#f28bb0',
];

const EMPTY_STATE: DesktopLyricsState = {
  songName: '',
  singerName: '',
  lyrics: [],
  activeIndex: -1,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
};

export const DesktopLyrics: React.FC = () => {
  // getCurrentWindow() 每次调用都返回新对象，必须固定引用，否则恢复布局的 effect 会随重渲染重跑并把窗口拽回原位
  const appWindow = useMemo(() => getCurrentWindow(), []);
  const [state, setState] = useState<DesktopLyricsState>(EMPTY_STATE);
  const [locked, setLocked] = useState(false);
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [colorOpen, setColorOpen] = useState(false);
  const [lineIndex, setLineIndex] = useState(-1);

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const layoutRef = useRef<DesktopLyricsLayout>({});
  const lineIndexRef = useRef(-1);
  const restoredRef = useRef(false);
  /** 窗口中心点（逻辑坐标），自动贴合尺寸时保持中心不动 */
  const centerRef = useRef<{ x: number; y: number } | null>(null);
  /** 程序化 setSize / setPosition 期间忽略 onResized / onMoved 落盘 */
  const ignoreWindowEventUntilRef = useRef(0);

  /** 本地进度锚点：收到进度事件时重置，帧循环里按 performance.now() 外推 */
  const progressRef = useRef({ time: 0, at: performance.now(), playing: false, duration: 0 });

  const persistLayout = useCallback((patch: Partial<DesktopLyricsLayout>) => {
    layoutRef.current = { ...layoutRef.current, ...patch };
    void writeDesktopLyricsLayout(layoutRef.current);
  }, []);

  /** 自动贴合歌词内容：窗口尺寸 = 内容面板尺寸，中心位置不变 */
  const fitToContent = useCallback(async () => {
    if (!restoredRef.current) return;
    if (layoutRef.current.manualSize) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    let width = Math.max(160, Math.ceil(rect.width));
    let height = Math.max(50, Math.ceil(rect.height));
    let center = centerRef.current;
    try {
      const monitor = await primaryMonitor();
      if (monitor) {
        const scale = monitor.scaleFactor;
        const logicalW = monitor.size.width / scale;
        const logicalH = monitor.size.height / scale;
        width = Math.min(width, Math.floor(logicalW * 0.9));
        height = Math.min(height, Math.floor(logicalH * 0.8));
        if (!center) {
          const logicalX = monitor.position.x / scale;
          const logicalY = monitor.position.y / scale;
          center = {
            x: logicalX + logicalW / 2,
            y: logicalY + logicalH - DEFAULT_BOTTOM_GAP - height / 2,
          };
          centerRef.current = center;
        }
      }
    } catch {
      /* 读不到显示器信息时按内容尺寸即可 */
    }
    if (!center) return;
    ignoreWindowEventUntilRef.current = Date.now() + 500;
    try {
      await appWindow.setSize(new LogicalSize(width, height));
      await appWindow.setPosition(
        new LogicalPosition(Math.round(center.x - width / 2), Math.round(center.y - height / 2))
      );
      layoutRef.current = {
        ...layoutRef.current,
        width,
        height,
        x: Math.round(center.x - width / 2),
        y: Math.round(center.y - height / 2),
      };
    } catch (err) {
      console.warn('[DesktopLyrics] 自动贴合尺寸失败:', err);
    }
  }, [appWindow]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      });
    };

    register(
      listen<DesktopLyricsState>(EVT_LYRICS_STATE, (event) => {
        const payload = event.payload;
        progressRef.current = {
          time: payload.currentTime,
          at: performance.now(),
          playing: payload.isPlaying,
          duration: payload.duration,
        };
        setState(payload);
      })
    );

    register(
      listen<DesktopLyricsProgress>(EVT_LYRICS_PROGRESS, (event) => {
        const payload = event.payload;
        const prev = progressRef.current;
        const now = performance.now();
        const predicted = prev.time + (prev.playing ? (now - prev.at) / 1000 : 0);
        const drift = Math.abs(payload.currentTime - predicted);
        progressRef.current = {
          time: payload.currentTime,
          at: now,
          playing: payload.isPlaying,
          duration: payload.duration,
        };
        if (drift > 2) {
          lineIndexRef.current = -1;
        }
      })
    );

    // 恢复上次的位置 / 锁定 / 颜色 / 字号，然后通知主窗口「我准备好了」
    void (async () => {
      const saved = await readDesktopLyricsLayout();
      if (disposed) return;
      layoutRef.current = saved;
      const isLocked = Boolean(saved.locked);
      lockedRef.current = isLocked;
      setLocked(isLocked);
      if (saved.color) setColor(saved.color);
      if (typeof saved.fontSize === 'number') setFontSize(saved.fontSize);

      try {
        await appWindow.setResizable(!isLocked);
        const manualSize = Boolean(saved.manualSize);
        if (manualSize) {
          const width = saved.width ?? DEFAULT_WIDTH;
          const height = saved.height ?? DEFAULT_HEIGHT;
          ignoreWindowEventUntilRef.current = Date.now() + 500;
          await appWindow.setSize(new LogicalSize(width, height));
          if (typeof saved.x === 'number' && typeof saved.y === 'number') {
            await appWindow.setPosition(new LogicalPosition(saved.x, saved.y));
            centerRef.current = { x: saved.x + width / 2, y: saved.y + height / 2 };
          }
        } else if (typeof saved.x === 'number' && typeof saved.y === 'number') {
          // 旧版保存的宽高（未手动调过大小）不再沿用，以歌词内容为准；位置按旧框中心对齐
          const oldW = saved.width ?? DEFAULT_WIDTH;
          const oldH = saved.height ?? DEFAULT_HEIGHT;
          centerRef.current = { x: saved.x + oldW / 2, y: saved.y + oldH / 2 };
        }
      } catch (err) {
        console.warn('[DesktopLyrics] 恢复窗口布局失败:', err);
      }

      if (disposed) return;
      restoredRef.current = true;
      void fitToContent();
      void emit(EVT_LYRICS_READY).catch(() => {});
      window.setTimeout(() => {
        if (!disposed) void emit(EVT_LYRICS_READY).catch(() => {});
      }, 700);
    })();

    // 位置 / 尺寸变化后防抖落盘（程序化调整忽略）
    let saveTimer: number | null = null;
    const scheduleSave = async (manualResize: boolean) => {
      if (saveTimer !== null) window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => {
        saveTimer = null;
        void (async () => {
          try {
            const scale = await appWindow.scaleFactor();
            const pos = await appWindow.outerPosition();
            const size = await appWindow.innerSize();
            const x = pos.x / scale;
            const y = pos.y / scale;
            const width = size.width / scale;
            const height = size.height / scale;
            centerRef.current = { x: x + width / 2, y: y + height / 2 };
            persistLayout(
              manualResize ? { x, y, width, height, manualSize: true } : { x, y }
            );
          } catch {
            /* 拖动过程中的瞬时读取失败忽略 */
          }
        })();
      }, 300);
    };
    register(
      appWindow.onMoved(() => {
        if (Date.now() < ignoreWindowEventUntilRef.current) return;
        void scheduleSave(false);
      })
    );
    register(
      appWindow.onResized(() => {
        if (Date.now() < ignoreWindowEventUntilRef.current) return;
        void scheduleSave(true);
      })
    );

    return () => {
      disposed = true;
      if (saveTimer !== null) window.clearTimeout(saveTimer);
      unlisteners.forEach((fn) => fn());
    };
  }, [appWindow, persistLayout, fitToContent]);

  // 内容面板尺寸变化时自动贴合窗口（行切换、字号变化、锁定状态切换）
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    let raf = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        void fitToContent();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(surface);
    schedule();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [fitToContent]);

  // 逐帧计算当前行与填充比例：直接写 CSS 变量，行切换时才触发一次 React 渲染
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const current = stateRef.current;
      const lyrics = current.lyrics;
      const p = progressRef.current;
      const now = performance.now();
      let t = p.time + (p.playing ? (now - p.at) / 1000 : 0);
      if (p.duration > 0) t = Math.min(t, p.duration);

      let idx = -1;
      let fill = 0;
      if (lyrics.length > 0) {
        idx = 0;
        for (let i = 0; i < lyrics.length; i += 1) {
          if (lyrics[i].time <= t) idx = i;
          else break;
        }
        const start = lyrics[idx].time;
        const next = lyrics[idx + 1];
        const end = next
          ? next.time
          : p.duration > start
            ? p.duration
            : start + 8;
        const span = Math.max(0.15, end - start);
        fill = Math.max(0, Math.min(1, (t - start) / span));
      }

      if (idx !== lineIndexRef.current) {
        lineIndexRef.current = idx;
        setLineIndex(idx);
      }
      const el = fillRef.current;
      if (el) el.style.setProperty('--fill', `${(fill * 100).toFixed(2)}%`);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const lyrics = state.lyrics;
  const currentIdx =
    lyrics.length > 0 ? Math.min(Math.max(0, lineIndex), lyrics.length - 1) : -1;
  const currentLine = currentIdx >= 0 ? lyrics[currentIdx].text || '·' : '';
  const nextLine = currentIdx >= 0 && lyrics[currentIdx + 1] ? lyrics[currentIdx + 1].text || '' : '';
  const placeholder = !state.songName
    ? '未在播放'
    : lyrics.length === 0
      ? `${state.songName}${state.singerName ? ` · ${state.singerName}` : ''}`
      : '';

  const handleResizeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (lockedRef.current || e.button !== 0) return;
    e.stopPropagation();
    void appWindow.startResizeDragging('SouthEast');
  };

  const toggleLock = async () => {
    const next = !lockedRef.current;
    lockedRef.current = next;
    setLocked(next);
    if (next) setColorOpen(false);
    persistLayout({ locked: next });
    try {
      await appWindow.setResizable(!next);
    } catch (err) {
      console.warn('[DesktopLyrics] 切换窗口缩放失败:', err);
    }
  };

  const changeFontSize = (delta: number) => {
    setFontSize((prev) => {
      const next = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, prev + delta));
      persistLayout({ fontSize: next });
      return next;
    });
  };

  const pickColor = (value: string) => {
    setColor(value);
    persistLayout({ color: value });
    setColorOpen(false);
  };

  const closeWindow = async () => {
    void emit(EVT_LYRICS_VISIBILITY, false).catch(() => {});
    try {
      await appWindow.hide();
    } catch (err) {
      console.warn('[DesktopLyrics] 隐藏窗口失败:', err);
    }
  };

  return (
    <div
      className={`dl-window${locked ? ' is-locked' : ''}`}
      data-playing={state.isPlaying}
      data-locked={locked}
      data-tauri-drag-region={locked ? undefined : ''}
      style={
        {
          '--dl-font': `${fontSize}px`,
          '--dl-color': color,
        } as React.CSSProperties
      }
    >
      <div
        ref={surfaceRef}
        className="dl-surface"
        data-tauri-drag-region={locked ? undefined : ''}
      >
        <div className="dl-stage" data-tauri-drag-region={locked ? undefined : ''}>
        {placeholder ? (
          <div className="dl-empty">{placeholder}</div>
        ) : (
          <>
            <div className="dl-line-wrap">
              <span className="dl-line dl-line-base">{currentLine}</span>
              <div className="dl-line-fill" ref={fillRef} aria-hidden>
                <span className="dl-line">{currentLine}</span>
              </div>
            </div>
            {nextLine ? <div className="dl-next">{nextLine}</div> : null}
          </>
        )}
      </div>

      <div className="dl-toolbar">
        <button
          type="button"
          className="dl-tool"
          data-on={colorOpen}
          onClick={() => setColorOpen((v) => !v)}
          title="歌词颜色"
          aria-label="歌词颜色"
          aria-expanded={colorOpen}
        >
          <Palette size={13} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="dl-tool"
          onClick={() => changeFontSize(-FONT_STEP)}
          title="减小字号"
          aria-label="减小字号"
        >
          <AArrowDown size={14} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="dl-tool"
          onClick={() => changeFontSize(FONT_STEP)}
          title="增大字号"
          aria-label="增大字号"
        >
          <AArrowUp size={14} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="dl-tool"
          data-on={locked}
          onClick={() => void toggleLock()}
          title={locked ? '解锁位置与大小' : '锁定位置与大小'}
          aria-label={locked ? '解锁桌面歌词' : '锁定桌面歌词'}
          aria-pressed={locked}
        >
          {locked ? (
            <Lock size={13} strokeWidth={1.8} />
          ) : (
            <LockOpen size={13} strokeWidth={1.8} />
          )}
        </button>
        <button
          type="button"
          className="dl-tool"
          onClick={() => void closeWindow()}
          title="关闭桌面歌词"
          aria-label="关闭桌面歌词"
        >
          <X size={14} strokeWidth={1.8} />
        </button>
      </div>

      {colorOpen && (
        <div className="dl-swatches" role="listbox" aria-label="歌词颜色">
          {COLOR_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="dl-swatch"
              data-active={preset.toLowerCase() === color.toLowerCase()}
              style={{ background: preset }}
              onClick={() => pickColor(preset)}
              aria-label={`颜色 ${preset}`}
              aria-selected={preset.toLowerCase() === color.toLowerCase()}
            />
          ))}
        </div>
      )}

      {!locked && (
        <div
          className="dl-resize"
          onMouseDown={handleResizeMouseDown}
          title="拖动调整大小"
          aria-hidden
        >
          <MoveDiagonal2 size={12} strokeWidth={1.8} />
        </div>
      )}
      </div>
    </div>
  );
};
