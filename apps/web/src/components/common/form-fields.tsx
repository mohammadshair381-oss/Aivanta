import { type ReactNode, useId } from 'react';
import { type Control, Controller, type FieldValues, type Path } from 'react-hook-form';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

interface BaseFieldProps<T extends FieldValues> {
  control: Control<T>;
  name: Path<T>;
  label: string;
  description?: ReactNode;
}

export function TextField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  type = 'text',
  placeholder,
  autoComplete,
  multiline,
  rows = 4,
  inputMode,
  className,
}: BaseFieldProps<T> & {
  type?: 'text' | 'email' | 'password' | 'url' | 'number' | 'datetime-local';
  placeholder?: string;
  autoComplete?: string;
  multiline?: boolean;
  rows?: number;
  inputMode?: 'numeric' | 'url';
  className?: string;
}) {
  const id = useId();
  const descriptionId = `${id}-description`;
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined} className={className}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          {multiline ? (
            <Textarea
              {...field}
              value={field.value ?? ''}
              id={id}
              rows={rows}
              placeholder={placeholder}
              aria-invalid={fieldState.invalid || undefined}
              aria-describedby={description ? descriptionId : undefined}
            />
          ) : (
            <Input
              {...field}
              value={field.value ?? ''}
              onChange={(event) =>
                field.onChange(type === 'number' ? event.target.valueAsNumber : event.target.value)
              }
              id={id}
              type={type}
              inputMode={inputMode}
              placeholder={placeholder}
              autoComplete={autoComplete}
              aria-invalid={fieldState.invalid || undefined}
              aria-describedby={description ? descriptionId : undefined}
            />
          )}
          {description ? <FieldDescription id={descriptionId}>{description}</FieldDescription> : null}
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}

export function SelectField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  options,
  placeholder = 'Select…',
  className,
}: BaseFieldProps<T> & {
  options: readonly { value: string; label: string }[];
  placeholder?: string;
  className?: string;
}) {
  const id = useId();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined} className={className}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Select value={field.value ?? ''} onValueChange={field.onChange} name={field.name}>
            <SelectTrigger
              id={id}
              aria-invalid={fieldState.invalid || undefined}
              className="w-full"
              onBlur={field.onBlur}
            >
              <SelectValue placeholder={placeholder} />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {description ? <FieldDescription>{description}</FieldDescription> : null}
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}

export function SwitchField<T extends FieldValues>({ control, name, label, description }: BaseFieldProps<T>) {
  const id = useId();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Field orientation="horizontal" className="items-center justify-between rounded-lg border p-3">
          <div className="space-y-0.5">
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            {description ? <FieldDescription>{description}</FieldDescription> : null}
          </div>
          <Switch
            id={id}
            checked={Boolean(field.value)}
            onCheckedChange={field.onChange}
            onBlur={field.onBlur}
          />
        </Field>
      )}
    />
  );
}
