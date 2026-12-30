import type { Chat } from '../api';
import type { MenuEntry, MenuItem } from '../context-menu';
import { modelName } from '../format';

/** The families, by the aliases Claude Code points at a version; `/model` takes a version in full. */
const MODELS = ['opus', 'sonnet', 'haiku', 'fable'];

const EFFORTS: readonly { value: string; label: string }[] = [
  { value: 'low', label: 'Low effort' },
  { value: 'medium', label: 'Medium effort' },
  { value: 'high', label: 'High effort' },
  { value: 'xhigh', label: 'Extra high effort' },
  { value: 'max', label: 'Max effort' },
];

/**
 * What a chat can run on, to change it where it is shown: chosen by its first message (a workflow's, until there was
 * one), a model, an effort. A tick is on what is set, and `run` sends the hub's own command for the one picked.
 */
export function engineMenu(chat: Pick<Chat, 'auto' | 'model' | 'effort' | 'launched' | 'parent'>, run: (command: string) => void): MenuEntry[] {
  const auto = chat.auto === true;
  const family = chat.model === null ? null : modelName(chat.model).split(' ')[0]?.toLowerCase();
  const item = (label: string, checked: boolean, command: string): MenuItem => ({ label, checked, run: () => run(command) });
  return [
    ...(chat.launched || chat.parent ? [] : [item('Auto, by your first message', auto, '/model auto'), 'separator' as const]),
    item('Default model', !auto && chat.model === null, '/model default'),
    ...MODELS.map((model) => item(modelName(model), !auto && family === model, `/model ${model}`)),
    'separator',
    item('Default effort', !auto && chat.effort === null, '/effort default'),
    ...EFFORTS.map(({ value, label }) => item(label, !auto && chat.effort === value, `/effort ${value}`)),
  ];
}
