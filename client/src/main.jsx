import React, { Component } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

/** Last-resort guard: never leave a blank page on a render error. */
class AppErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('[whatsappweb] render error:', error, info?.componentStack)
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{
          minHeight: '100vh', display: 'flex', flexDirection: 'column', gap: 14,
          alignItems: 'center', justifyContent: 'center', background: '#111b21',
          color: '#e9edef', fontFamily: 'system-ui, sans-serif', padding: 24, textAlign: 'center',
        }}>
          <div style={{ fontSize: 42 }}>⚠️</div>
          <div>Something went wrong loading the app.</div>
          <div style={{ color: '#8696a0', fontSize: 13, maxWidth: 480 }}>
            {String(this.state.error?.message || this.state.error)}
          </div>
          <button
            type="button"
            onClick={() => location.reload()}
            style={{
              background: '#00a884', color: '#fff', border: 'none', borderRadius: 24,
              padding: '10px 22px', fontWeight: 600, cursor: 'pointer',
            }}
          >
            Reload
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>,
)
