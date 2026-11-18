/** Chooses the model an agent uses. Anthropic models only. */
import { modelChoices, resolveModelId } from '../../shared/models';

interface Props {
  /** The chosen model's id. Empty means the default. */
  value: string;
  onChange(modelId: string): void;
  /** Says whose model this is, for screen readers. */
  label: string;
  testId?: string;
}

const CHOICES = modelChoices(__DEFAULT_MODEL__);
export const DEFAULT_MODEL_ID = resolveModelId(undefined, __DEFAULT_MODEL__);

export function ModelPicker({ value, onChange, label, testId = 'model-picker' }: Props) {
  return (
    <select
      value={resolveModelId(value, __DEFAULT_MODEL__)}
      onChange={(event) => onChange(event.target.value)}
      aria-label={label}
      title={label}
      data-testid={testId}
      className="max-w-full rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-700 outline-none focus:border-violet-500"
    >
      {CHOICES.map((model) => (
        <option key={model.id} value={model.id}>
          {model.label} · {model.hint}
        </option>
      ))}
    </select>
  );
}
