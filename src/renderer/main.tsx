import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource-variable/dm-sans'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import 'highlight.js/styles/github-dark.css'
import App from './App'
import './styles.css'

class WorkspaceRecovery extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return <main className="workspace-recovery" role="alert">
      <h1>The workspace was interrupted</h1>
      <p>Reopen it to return to your saved conversations.</p>
      <button className="button-primary" onClick={() => window.location.reload()}>Reopen workspace</button>
    </main>
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <WorkspaceRecovery><App /></WorkspaceRecovery>
  </React.StrictMode>,
)
