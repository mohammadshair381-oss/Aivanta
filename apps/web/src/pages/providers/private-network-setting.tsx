// P4-09: OpenAI-compatible connections may target private or loopback addresses (e.g. a local
// Ollama) only after an admin turns this on. Link-local and metadata addresses stay blocked.
import { useId } from 'react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { describeError } from '@/lib/api/client';
import { useUpdateWorkspaceSettings, useWorkspaceSettings } from '@/lib/api/hooks';

export function PrivateNetworkSetting() {
  const settings = useWorkspaceSettings();
  const update = useUpdateWorkspaceSettings();
  const switchId = useId();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Private network endpoints</CardTitle>
        <CardDescription>
          Allow OpenAI-compatible connections to reach localhost and private network addresses, for example a
          local Ollama or LM Studio server. Only turn this on if you trust every member who can edit
          providers: TriggerX will send requests to machines inside your network.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-3">
        <Switch
          id={switchId}
          checked={settings.data?.allowPrivateNetworkProviders ?? false}
          disabled={settings.isPending || update.isPending}
          onCheckedChange={(allowPrivateNetworkProviders) =>
            update.mutate(
              { allowPrivateNetworkProviders },
              {
                onSuccess: () =>
                  toast.success(
                    allowPrivateNetworkProviders
                      ? 'Private network endpoints allowed'
                      : 'Private network endpoints blocked',
                  ),
                onError: (error) => toast.error(describeError(error)),
              },
            )
          }
        />
        <Label htmlFor={switchId}>Allow private and loopback addresses</Label>
      </CardContent>
    </Card>
  );
}
