import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import App from './App'
import { desktopService } from './services/desktop'
import { openWorkspace } from './services/startup'

const root = createRoot(document.getElementById('root')!)
const desktop = '__TAURI_INTERNALS__' in window
const Online = lazy(() => import('./features/online/Online'))

function connect() {
  root.render(
    <StrictMode>
      <Suspense fallback={<div className="startup" role="status">正在打开学校工作区…</div>}>
        <Online onOffline={desktop ? launch : undefined} />
      </Suspense>
    </StrictMode>,
  )
}

async function launch() {
  root.render(<div className="startup" role="status"><span className="spinner" />正在读取本机课表…</div>)
  try {
    const initial = await openWorkspace(desktopService)
    root.render(<StrictMode><App service={desktopService} initial={initial} onConnect={connect} /></StrictMode>)
  } catch (error) {
    root.render(
      <div className="startup" role="alert">
        <h1>未能打开知序排课</h1>
        <p>{String(error)}</p>
        <button onClick={launch}>重试</button>
        <button id="connect" onClick={connect}>登录学校工作区</button>
      </div>,
    )
  }
}

if (desktop) void launch()
else connect()
