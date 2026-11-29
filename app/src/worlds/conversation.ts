export interface TutorTurn { role: 'user' | 'model'; text: string }
/** Ephemeral context, scoped to one page and a source selection; never stored with credentials. */
export class TutorConversation {
  private page = ''
  private ids = new Set<string>()
  private turns: TutorTurn[] = []
  select(page: string, ids: string[]) {
    if (page !== this.page || !ids.some(id => this.ids.has(id))) this.turns = []
    this.page = page
    this.ids = new Set(ids)
  }
  remember(question: string, answer: string) {
    this.turns.push({ role: 'user', text: question.slice(0, 1000) }, { role: 'model', text: answer.slice(0, 1000) })
    this.turns = this.turns.slice(-8)
  }
  read(): TutorTurn[] { return this.turns.map(turn => ({ ...turn })) }
  clear() { this.page = ''; this.ids.clear(); this.turns = [] }
}
