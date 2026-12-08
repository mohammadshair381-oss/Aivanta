// The three steps to a first automatic run, shown on the dashboard until all three are done.
import { CheckIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { usePrompts, useProviders, useTriggers } from '@/lib/api/hooks';
import { cn } from '@/lib/utils';

export function GetStarted() {
  const providers = useProviders();
  const prompts = usePrompts();
  const triggers = useTriggers();
  if (!providers.data || !prompts.data || !triggers.data) return null;

  const steps = [
    {
      title: 'Connect an AI provider',
      text: 'Add your key for OpenAI, Anthropic, Gemini or another provider',
      to: '/providers',
      done: providers.data.items.length > 0,
    },
    {
      title: 'Write a prompt',
      text: 'The instructions the AI follows each time it runs',
      to: '/prompts/new',
      done: prompts.data.items.length > 0,
    },
    {
      title: 'Choose when it runs',
      text: 'Once at a set time, every day, or when another app asks',
      to: '/triggers/new',
      done: triggers.data.items.length > 0,
    },
  ];
  if (steps.every((step) => step.done)) return null;
  const next = steps.findIndex((step) => !step.done);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Get started</CardTitle>
        <CardDescription>Three steps to your first automatic run</CardDescription>
      </CardHeader>
      <CardContent>
        <ol aria-label="Get started" className="grid gap-3 md:grid-cols-3">
          {steps.map((step, index) => (
            <li
              key={step.to}
              className={cn('flex gap-3 rounded-lg border p-3', index === next && 'border-primary')}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums',
                  step.done && 'border-primary text-primary',
                  index === next && 'border-primary bg-primary text-primary-foreground',
                )}
              >
                {step.done ? <CheckIcon className="size-3.5" /> : index + 1}
              </span>
              <div className="min-w-0 space-y-0.5">
                <Link
                  to={step.to}
                  className={cn(
                    'text-sm font-medium underline-offset-4 hover:underline',
                    step.done && 'text-muted-foreground line-through',
                  )}
                >
                  {step.title}
                  <span className="sr-only">
                    {step.done ? ' (done)' : index === next ? ' (next step)' : ''}
                  </span>
                </Link>
                <p className="text-xs text-muted-foreground">{step.text}</p>
              </div>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
