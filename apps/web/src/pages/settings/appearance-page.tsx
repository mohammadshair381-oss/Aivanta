import { useTheme } from 'next-themes';
import { THEME_OPTIONS } from '@/components/layout/theme-toggle';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

export function AppearancePage() {
  const { theme = 'system', setTheme } = useTheme();
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Theme</CardTitle>
        <CardDescription>
          “System” follows your operating system setting. Your choice is saved in this browser.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ToggleGroup
          type="single"
          variant="outline"
          value={theme}
          onValueChange={(value) => value && setTheme(value)}
          aria-label="Theme"
        >
          {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
            <ToggleGroupItem key={value} value={value} aria-label={`${label} theme`} className="gap-2 px-4">
              <Icon aria-hidden="true" />
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </CardContent>
    </Card>
  );
}

export { AppearancePage as Component };
