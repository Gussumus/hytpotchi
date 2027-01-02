import { useEffect } from 'react'
import { useStore } from './store'
import { Titlebar } from './components/Titlebar'
import { Sidebar } from './components/Sidebar'
import { Toasts } from './components/Toasts'
import { CreateInstance } from './components/CreateInstance'
import { EditInstance } from './components/EditInstance'
import { CodeModal, ShareModal } from './components/SharePack'
import { LoginModal } from './components/LoginModal'
import { PackProgress } from './components/PackProgress'
import { LaunchWindow } from './components/LaunchWindow'
import { AppBackground } from './components/AppBackground'
import { Home } from './screens/Home'
import { InstanceScreen } from './screens/Instance'
import { Content } from './screens/Content'
import { Accounts } from './screens/Accounts'
import { Settings } from './screens/Settings'
import { Skins } from './screens/Skins'
import { Shop } from './screens/Shop'
import { Studio } from './screens/Studio'
import { Friends } from './screens/Friends'
import { Admin } from './screens/Admin'

import { Support } from './components/Support'
import { UpdateBar } from './components/UpdateBar'
import { WhatsNew } from './components/WhatsNew'
import { GiftNotices } from './components/GiftNotices'
import { PlusThemeGuard } from './components/PlusPanel'
import { QuickSearch } from './components/QuickSearch'
import { DropZone } from './components/DropZone'

import './styles-workspace.css'
import './styles-lobby.css'

export default function App() {
  const screen = useStore((s) => s.screen)
  const modal = useStore((s) => s.modal)
  const init = useStore((s) => s.init)

  useEffect(() => {
    init()
  }, [init])

  return (
    <div className="app" data-page={screen}>
      <AppBackground />
      <Titlebar />
      <UpdateBar />
      <div className="body">
        <Sidebar />
        <main className="main">
          {screen === 'home' && <Home />}
          {screen === 'instance' && <InstanceScreen />}
          {screen === 'content' && <Content />}
          {screen === 'studio' && <Studio />}
          {screen === 'friends' && <Friends />}
          {screen === 'skins' && <Skins />}
          {(screen === 'cosmetics'||screen==='plus') && <Shop />}
          {screen === 'accounts' && <Accounts />}
          {screen === 'settings' && <Settings />}

          {screen === 'admin' && <Admin />}
        </main>
      </div>
      {modal?.type === 'create' && <CreateInstance />}
      {modal?.type === 'edit' && <EditInstance id={modal.id} />}
      {modal?.type === 'share' && <ShareModal key={modal.id} id={modal.id} />}
      {modal?.type === 'code' && <CodeModal />}
      {modal?.type === 'login' && <LoginModal />}
      <PackProgress />
      <LaunchWindow />
      <WhatsNew />
      <GiftNotices />
      <PlusThemeGuard />
      <QuickSearch />
      <DropZone />
      <Toasts />
      <Support />
    </div>
  )
}
