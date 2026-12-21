import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { DesktopLyrics } from './components/DesktopLyrics';
import { isDesktopTauri, LYRICS_WINDOW_LABEL } from './services/desktopLyrics';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './index.css';

/** 透明歌词窗口：去掉页面底色，按窗口 label 区分渲染内容 */
const isLyricsWindow = isDesktopTauri() && getCurrentWindow().label === LYRICS_WINDOW_LABEL;
if (isLyricsWindow) document.documentElement.classList.add('lyrics-window');

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>{isLyricsWindow ? <DesktopLyrics /> : <App />}</React.StrictMode>
);
