import { BookOpen, Globe, ImagePlus } from 'lucide-react'
import { LumasMark } from './WorkspaceRail'

export function SessionHeading({ userName }: { userName?: string }) {
  const cleanName = userName?.trim()
  return <div className="session-start-heading">
    <LumasMark className="session-start-mark"/>
    {cleanName && <p className="session-start-greeting">Hi, {cleanName}</p>}
    <h1>What should we build?</h1>
  </div>
}

export function SessionActions({ onSkills, onBrowser, onImage }: { onSkills: () => void; onBrowser: () => void; onImage: () => void }) {
  return <nav className="session-start-actions" aria-label="Workspace shortcuts">
    <button onClick={onSkills}><BookOpen size={15}/>Browse skills</button>
    <button onClick={onBrowser}><Globe size={15}/>Open browser</button>
    <button onClick={onImage}><ImagePlus size={15}/>Attach image</button>
  </nav>
}
