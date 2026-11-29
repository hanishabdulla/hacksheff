import type { CopilotEventMap } from './types'

type Listener<T> = (payload: T) => void

/**
 * Lightweight typed pub/sub event bus for Pearce Copilot hooks.
 * Consumers (e.g., overlay renderers, command captions, tour indicators)
 * subscribe without coupling directly to React state or Three.js internals.
 */
export class CopilotEventBus {
  private readonly listeners = new Map<keyof CopilotEventMap, Set<Listener<never>>>()

  on<K extends keyof CopilotEventMap>(event: K, listener: Listener<CopilotEventMap[K]>): () => void {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener as Listener<never>)
    return () => this.off(event, listener)
  }

  off<K extends keyof CopilotEventMap>(event: K, listener: Listener<CopilotEventMap[K]>): void {
    const set = this.listeners.get(event)
    if (!set) return
    set.delete(listener as Listener<never>)
    if (set.size === 0) this.listeners.delete(event)
  }

  emit<K extends keyof CopilotEventMap>(event: K, payload: CopilotEventMap[K]): void {
    const set = this.listeners.get(event)
    if (!set || set.size === 0) return
    for (const listener of set) {
      try {
        ;(listener as Listener<CopilotEventMap[K]>)(payload)
      } catch {
        /* A downstream observer must never interrupt command execution or rendering. */
      }
    }
  }

  clear(): void {
    this.listeners.clear()
  }
}
