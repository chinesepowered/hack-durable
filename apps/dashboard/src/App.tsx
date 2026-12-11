import { Component, type ReactNode } from 'react'
import Dashboard from './Dashboard'
import BonkPage from './BonkPage'

const isBonkRoute = () =>
  location.pathname.replace(/\/+$/, '') === '/bonk' || new URLSearchParams(location.search).get('bonk') === '1'

/** Never blank the screen mid-demo: on a render error, show a note and retry shortly. */
class Guard extends Component<{ children: ReactNode }, { err: string | null }> {
  state = { err: null as string | null }
  static getDerivedStateFromError(e: unknown) {
    return { err: e instanceof Error ? e.message : String(e) }
  }
  componentDidCatch() {
    setTimeout(() => this.setState({ err: null }), 1500)
  }
  render() {
    if (this.state.err)
      return <div className="guard">Yuzu slipped on a yuzu ({this.state.err}). Recovering…</div>
    return this.props.children
  }
}

export default function App() {
  return <Guard>{isBonkRoute() ? <BonkPage /> : <Dashboard />}</Guard>
}
