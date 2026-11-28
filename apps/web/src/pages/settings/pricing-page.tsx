// Settings → Pricing (P4-08): the editable price table behind cost estimates. Prices are USD per
// million tokens; costs are estimates, and models without a price show an unknown cost (never $0).
import { zodResolver } from '@hookform/resolvers/zod';
import { PROVIDER_LABELS, type ProviderType, providerTypeSchema } from '@triggerx/shared';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useEffect } from 'react';
import { Controller, type UseFormReturn, useFieldArray, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { describeError } from '@/lib/api/client';
import { usePricing, useUpdatePricing } from '@/lib/api/provider-hooks';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';

const price = z
  .string()
  .trim()
  .min(1, 'Required')
  .refine((v) => Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 100_000, 'Enter 0–100000');

const rowSchema = z.object({
  provider: providerTypeSchema,
  model: z
    .string()
    .trim()
    .min(1, 'Required')
    .max(200)
    .regex(/^[^*]+\*?$/, 'Exact ID, or a prefix ending in *'),
  input: price,
  output: price,
});

const formSchema = z.object({ rows: z.array(rowSchema).max(500) }).superRefine((value, ctx) => {
  const seen = new Set<string>();
  value.rows.forEach((row, index) => {
    const key = `${row.provider}|${row.model.trim()}`;
    if (seen.has(key))
      ctx.addIssue({ code: 'custom', path: ['rows', index, 'model'], message: 'Duplicate entry' });
    seen.add(key);
  });
});
type FormValues = z.infer<typeof formSchema>;

const PROVIDER_OPTIONS = providerTypeSchema.options.map((value) => ({
  value,
  label: PROVIDER_LABELS[value],
}));

function PriceRow({
  form,
  index,
  onRemove,
  readOnly,
}: {
  form: UseFormReturn<FormValues>;
  index: number;
  onRemove: () => void;
  readOnly: boolean;
}) {
  const errors = form.formState.errors.rows?.[index];
  const n = index + 1;
  return (
    <li className="grid grid-cols-2 gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_7rem_7rem_auto] sm:items-start sm:border-0 sm:p-0">
      <Controller
        control={form.control}
        name={`rows.${index}.provider`}
        render={({ field }) => (
          <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
            <SelectTrigger aria-label={`Provider for entry ${n}`} className="col-span-2 w-full sm:col-span-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PROVIDER_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      />
      <div className="col-span-2 sm:col-span-1">
        <Input
          {...form.register(`rows.${index}.model`)}
          aria-label={`Model for entry ${n}`}
          aria-invalid={errors?.model ? true : undefined}
          placeholder="gpt-4.1 or gpt-4.1*"
          readOnly={readOnly}
          spellCheck={false}
        />
        {errors?.model ? <p className="mt-1 text-xs text-destructive">{errors.model.message}</p> : null}
      </div>
      {(['input', 'output'] as const).map((side) => (
        <div key={side}>
          {/* The column headings are hidden on narrow screens, so label each price there. */}
          <span aria-hidden="true" className="mb-1 block text-xs text-muted-foreground sm:hidden">
            {side === 'input' ? 'Input $ / 1M tokens' : 'Output $ / 1M tokens'}
          </span>
          <Input
            {...form.register(`rows.${index}.${side}`)}
            aria-label={`${side === 'input' ? 'Input' : 'Output'} price for entry ${n}, USD per million tokens`}
            aria-invalid={errors?.[side] ? true : undefined}
            inputMode="decimal"
            placeholder={side === 'input' ? 'Input $' : 'Output $'}
            readOnly={readOnly}
          />
          {errors?.[side] ? <p className="mt-1 text-xs text-destructive">{errors[side]?.message}</p> : null}
        </div>
      ))}
      {readOnly ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Remove entry ${n}`}
          onClick={onRemove}
          className="col-span-2 justify-self-end sm:col-span-1"
        >
          <Trash2Icon aria-hidden="true" />
        </Button>
      )}
    </li>
  );
}

export function PricingPage() {
  const pricing = usePricing();
  const update = useUpdatePricing();
  const { isAdmin } = usePermissions();
  const form = useForm<FormValues>({ resolver: zodResolver(formSchema), defaultValues: { rows: [] } });
  const rows = useFieldArray({ control: form.control, name: 'rows' });

  useEffect(() => {
    if (!pricing.data) return;
    form.reset({
      rows: pricing.data.entries.map((e) => ({
        provider: e.provider,
        model: e.model,
        input: String(e.inputUsdPerMTok),
        output: String(e.outputUsdPerMTok),
      })),
    });
  }, [pricing.data, form]);

  if (pricing.isPending) return <PageSkeleton />;
  if (pricing.error) return <ErrorState error={pricing.error} onRetry={() => void pricing.refetch()} />;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await update.mutateAsync({
        entries: values.rows.map((row) => ({
          provider: row.provider,
          model: row.model.trim(),
          inputUsdPerMTok: Number(row.input),
          outputUsdPerMTok: Number(row.output),
        })),
      });
      toast.success('Pricing saved');
    } catch (error) {
      toast.error(describeError(error));
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Model pricing</CardTitle>
        <CardDescription>
          Prices in USD per million tokens, used to estimate the cost of each run. Costs are always labelled
          as estimates; models without a price show an unknown cost. Use a trailing * to match every model
          that starts with a prefix. Check each provider&apos;s pricing page, as prices change.
          {pricing.data.updatedAt ? ` Last updated ${formatRelative(pricing.data.updatedAt)}.` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <div
            aria-hidden="true"
            className="hidden gap-2 text-xs font-medium text-muted-foreground sm:grid sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_7rem_7rem_2.25rem]"
          >
            <span>Provider</span>
            <span>Model</span>
            <span>Input $ / 1M</span>
            <span>Output $ / 1M</span>
          </div>
          {rows.fields.length === 0 ? (
            <p className="text-sm text-muted-foreground">No prices yet: every cost shows as unknown.</p>
          ) : (
            <ul className="space-y-2" aria-label="Price entries">
              {rows.fields.map((row, index) => (
                <PriceRow
                  key={row.id}
                  form={form}
                  index={index}
                  readOnly={!isAdmin}
                  onRemove={() => rows.remove(index)}
                />
              ))}
            </ul>
          )}
          {isAdmin ? (
            <div className="flex flex-wrap justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  rows.append({ provider: 'openai' as ProviderType, model: '', input: '', output: '' })
                }
              >
                <PlusIcon aria-hidden="true" />
                Add price
              </Button>
              <Button type="submit" disabled={update.isPending || !form.formState.isDirty}>
                {update.isPending ? 'Saving…' : 'Save pricing'}
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Only admins can change prices.</p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

export { PricingPage as Component };
