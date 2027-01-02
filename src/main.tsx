import { StrictMode } from 'react'
import { GameIntro } from './components/GameIntro'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/manrope'
import './styles.css'
import './styles-v2.css'
import './styles-v3.css'
import './styles-motion.css'
import './styles-appearance.css'
import './styles-friends.css'
import './styles-shop.css'
import './styles-admin.css'
import './styles-ux.css'
import './styles-profile.css'
import './styles-redesign.css'
import './styles-studio.css'
import './styles-310.css'
import './styles-art.css'
import './styles-landscape.css'
import App from './App.tsx'
import { GameOverlay, ChatNotice } from './components/GameOverlay'
import { api, isTauri } from './lib/ipc'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { applyAppearance, loadAppearance } from './lib/appearance'

// Сразу, до первого кадра: акцент, масштаб и анимации без «мигания» стандартной темы
applyAppearance(loadAppearance())

// Отключаем системное контекстное меню WebView в релизе
if (!import.meta.env.DEV) {
  window.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement
    if (!target.closest('input, textarea, .logs-body')) e.preventDefault()
  })
}

const params=new URLSearchParams(location.search)
const gameOverlay=params.get('gameOverlay')
const chatNotice=isTauri && getCurrentWindow().label.startsWith('game-overlay-notice-')
const intro=params.has('gameIntro')&&(!isTauri||getCurrentWindow().label.startsWith('game-overlay-loading-'))
const inGame=isTauri ? getCurrentWindow().label.startsWith('game-overlay-') : gameOverlay!==null||intro
if(inGame)document.documentElement.classList.add('overlay-window')
else void api.overlayEnabled(localStorage.getItem('hyt.overlay')!=='off').catch(console.error)
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {intro?<GameIntro params={params}/>:chatNotice?<ChatNotice nick={params.get('chatNotice')??''} count={Number(params.get('count'))}/>:inGame?<GameOverlay id={gameOverlay??''} close={()=>{if(isTauri)void api.overlayClose().catch(console.error);else location.search=''}}/>:<App />}
  </StrictMode>,
)
