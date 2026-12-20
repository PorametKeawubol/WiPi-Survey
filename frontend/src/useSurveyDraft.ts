import { useEffect } from 'react'

const leave = 'wipi:leave-survey'

export function useSurveyDraft(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const warn = (event: Event) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    window.addEventListener(leave, warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener(leave, warn)
    }
  }, [dirty])
}

export function mayLeaveSurvey() {
  return window.dispatchEvent(new Event(leave, { cancelable: true })) ||
    window.confirm('Discard unsaved survey edits and leave this view?')
}
