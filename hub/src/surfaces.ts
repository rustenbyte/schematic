import { EventEmitter } from 'node:events'
import { UserError } from './chats.ts'

/**
 * One surface of the workbench as Claude meets it: the app shows it in the middle (the map, the files), Claude shows
 * the person things on it (`<name>_show`), and asks what they have in sight there (`<name>_view`).
 */
export type Surface<Sight extends object = object, Show extends object = object> = {
  /** Its name: in the hub's paths, Claude's tools and the stream's `show`. */
  readonly name: string
  /** What Claude and the person call it: "the schema". */
  readonly title: string
  /** A sight as the app sends it, checked: a UserError says what is wrong with it. */
  readSight(given: Record<string, unknown>): Sight
  /**
   * What the person has in sight, told for Claude; `asking` is the chat whose Claude asks, when one does, and
   * `projectPath` the project it is in sight on.
   */
  tell(sight: Sight, asking: string | null, projectPath: string): string
  /**
   * What Claude asks of the surface beyond the sight (`<name>_view` with input, such as the app's `mark`): told
   * whether or not the person has it open. Null where the question is none of its own: the sight is told then.
   */
  ask?(asking: string | null, asked: Record<string, string>): string | null
  /**
   * Places what Claude names, in the chat's project. `open` is whether the person has the surface open now (`sight`:
   * with what in sight there): what is said back tells Claude so. A null show is nothing shown, and the text says why.
   */
  show(projectPath: string, chatId: string, asked: Record<string, unknown>, open: boolean, sight: Sight | null): Promise<{ text: string; show: Show | null }>
}

/** What a chat's Claude showed on a surface of its project: the app puts it there, if it is open. */
export type ShowEvent = { kind: 'show'; surface: string; projectPath: string; show: object }

/**
 * The workbench's surfaces, and what the person has in sight on each, by project: the app says as it changes, and
 * leaving a surface clears it. Claude asks through the plugin; nothing is kept across a restart of the hub.
 */
export class Surfaces extends EventEmitter<{ show: [ShowEvent] }> {
  private readonly kinds = new Map<string, Surface>()
  private readonly sights = new Map<string, object>()

  register<Sight extends object, Show extends object>(surface: Surface<Sight, Show>): void {
    this.kinds.set(surface.name, surface as unknown as Surface)
  }

  get(name: string): Surface {
    const surface = this.kinds.get(name)
    if (surface === undefined) throw new UserError(`no surface ${name}`)
    return surface
  }

  /** Whether the person has the surface open on the project. */
  open(projectPath: string, name: string): boolean {
    return this.sights.has(key(projectPath, name))
  }

  /** What the person has in sight on the project's surface; null while they do not have it open. */
  seen(projectPath: string, name: string): object | null {
    return this.sights.get(key(projectPath, name)) ?? null
  }

  /** Keeps what the person has in sight on the project's surface; null when they leave it. */
  setSight(projectPath: string, name: string, given: Record<string, unknown> | null): void {
    const surface = this.get(name)
    if (given === null) this.sights.delete(key(projectPath, name))
    else this.sights.set(key(projectPath, name), surface.readSight(given))
  }

  /**
   * What the person has in sight on the project's surface, told for Claude (for the chat `asking`, when one asks), or
   * what Claude asked of the surface beyond it (`asked`).
   */
  sight(projectPath: string, name: string, asking: string | null = null, asked: Record<string, string> = {}): { text: string; sight: object | null } {
    const surface = this.get(name)
    const answer = Object.keys(asked).length === 0 ? null : (surface.ask?.(asking, asked) ?? null)
    if (answer !== null) return { text: answer, sight: null }
    const sight = this.sights.get(key(projectPath, name))
    if (sight === undefined) {
      return { text: `The person does not have ${surface.title} open. Show them something there with ${surface.name}_show.`, sight: null }
    }
    return { text: surface.tell(sight, asking, projectPath), sight }
  }

  /** Shows the person what a chat's Claude names on the surface: the stream takes it to the app. */
  async show(projectPath: string, chatId: string, name: string, asked: Record<string, unknown>): Promise<{ text: string; show: object | null }> {
    const surface = this.get(name)
    const answer = await surface.show(projectPath, chatId, asked, this.open(projectPath, name), this.seen(projectPath, name))
    if (answer.show !== null) this.emit('show', { kind: 'show', surface: name, projectPath, show: answer.show })
    return answer
  }
}

function key(projectPath: string, name: string): string {
  return `${name}\n${projectPath}`
}
