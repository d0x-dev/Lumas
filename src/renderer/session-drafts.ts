const prefix = 'lumas.draft.'

function key(id?: string) { return prefix + (id || 'new') }

export function readDraft(id?: string): string {
  try { return localStorage.getItem(key(id)) || '' } catch { return '' }
}

export function saveDraft(id: string | undefined, value: string) {
  try {
    if (value) localStorage.setItem(key(id), value)
    else localStorage.removeItem(key(id))
  } catch { /* The in-memory composer still works if local storage is full. */ }
}

export function clearSessionDrafts() {
  try {
    for (const name of Object.keys(localStorage)) {
      if (name.startsWith(prefix)) localStorage.removeItem(name)
    }
  } catch { /* Storage is optional. */ }
}
